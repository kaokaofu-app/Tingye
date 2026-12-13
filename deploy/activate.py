"""受授权的 Linux 主站切换入口。准备器与单元测试不需要 systemd。"""
from __future__ import annotations

import argparse
from contextlib import closing
import hashlib
from http.client import HTTPConnection, HTTPException
import json
import os
from pathlib import Path
import runpy
import signal
import stat
import subprocess
from tempfile import TemporaryDirectory
import time
from types import SimpleNamespace


release = SimpleNamespace(**runpy.run_path(str(Path(__file__).with_name("prepare-release.py"))))
require = release.require
UNIT = "tingye.service"
UNIT_TEXT = """[Unit]
Description=Tingye CET listening and exam practice
[Service]
WorkingDirectory=%h/tingye/current
ExecStart=/opt/kaokaofu/runtime/node/bin/node server.mjs
Environment=LISTEN_MODE=public
Environment=SITE_ORIGIN=https://listen.kaokaofu.top
Environment=HOST=127.0.0.1
Environment=PORT=18778
Restart=on-failure
RestartSec=3
NoNewPrivileges=true
UMask=0077
[Install]
WantedBy=default.target
"""


def service(*args):
    return subprocess.check_output(["systemctl", "--user", *args], text=True, timeout=90).strip()


def label(name):
    require(type(name) is str and release.LABEL.fullmatch(name) and not release.DEVICE.fullmatch(name),
            "听页版本名无效")
    return name


def ensure_directory(parent, name):
    child = parent/name
    child.mkdir(mode=0o700, exist_ok=True)
    return release.checked_path(child)


def write_once(path, value):
    # 先保存完整文件，再排他改名。已有单元、历史记录或中断标记绝不能被覆盖。
    with TemporaryDirectory(prefix=".writing-", dir=path.parent) as directory:
        temp = Path(directory)/"new"
        with temp.open("xb") as stream:
            stream.write(value.encode("utf8"))
            stream.flush()
            os.fsync(stream.fileno())
        release.publish(temp, path)


def setup(base):
    # 准备单元失败时，旧服务继续使用原来的代码目录。用户已有的单元只做校验，不覆盖定制内容。
    directory = base.parent
    for name in (".config", "systemd", "user"):
        directory = ensure_directory(directory, name)
    unit = directory/UNIT
    if os.path.lexists(unit):
        release.regular(unit, 64*1024)
        require("WorkingDirectory=%h/tingye/current" in unit.read_text("utf8").splitlines(), "服务目录配置不符")
    else:
        write_once(unit, UNIT_TEXT)
    service("daemon-reload")
    require(service("show", UNIT, "-p", "WorkingDirectory", "--value") == str(base/"current"),
            "服务未使用听页的版本链接")
    service("enable", UNIT)


def current(base):
    link = base/"current"
    if not os.path.lexists(link):
        return None
    require(link.is_symlink(), "current 必须是指向本机版本的链接")
    path = release.checked_path(base/os.readlink(link))
    require(path.parent == base/"releases" and label(path.name), "current 指向不受管理的目录")
    return path


def switch(base, expected, target):
    # 专属临时目录中的链接只指向本机已校验版本。切换前再检查一次现场，拒绝覆盖别人换上的版本。
    with TemporaryDirectory(prefix=".switch-", dir=base) as directory:
        link = Path(directory)/"current"
        link.symlink_to(target, target_is_directory=True)
        require(current(base) == expected, "当前版本已变化，取消切换")
        os.replace(link, base/"current")


def snapshot(root):
    """记录原版本真实字节，允许 1209 无索引旧版。回退时逐项复核，拒绝仅凭可编辑的版本名重启。"""
    rows = {}
    pending = [root]
    total = 0
    while pending:
        for path in pending.pop().iterdir():
            if stat.S_ISDIR(path.lstat().st_mode):
                pending.append(release.checked_path(path))
                continue
            name = path.relative_to(root).as_posix()
            release.limit(len(rows)+1, release.MAX_COUNT*2+4)
            rows[name] = release.fingerprint(path, 96*release.MIB, shared=bool(release.ASSET.fullmatch(name)))
            total += rows[name][0]
            release.limit(total, release.MAX_TOTAL + release.UI_LIMIT + 3*release.MIB)
    require("server.mjs" in rows and "public/index.html" in rows, "缺少听页入口")
    if release.INDEX in rows:
        obj = release.manifest((root/release.INDEX).read_bytes())
        controls = {release.INDEX, ".release-sha256", ".previous-release"}
        # 上一代代码独立校验，不改本次制品索引，也不允许夹带题面、接口或更早的代码。
        retained = {k.removeprefix(release.PREVIOUS_UI):v for k,v in rows.items()
                    if k.startswith(release.PREVIOUS_UI)}
        if retained:
            old = root/release.PREVIOUS_UI/"index.json"
            release.regular(old, release.UI_INDEX_LIMIT)
            previous = release.manifest(old.read_bytes())
            require("index.json" in retained and release.same_scope(obj, previous), "历史前端范围异常")
            retained.pop("index.json")
            require(retained == previous["files"] == release.fallback_files(obj, previous), "历史前端文件异常")
            controls.add(release.PREVIOUS_UI+"index.json")
            controls.update(release.PREVIOUS_UI+file for file in retained)
        require({k: v for k, v in rows.items() if k not in controls} == obj["files"], "版本目录内容已改变")
        release.expected_content(root, obj)
    return hashlib.sha256(json.dumps(rows, sort_keys=True).encode()).hexdigest()


def request(path, status=200, *, method="GET", headers=None, maximum=4*1024*1024):
    # 只访问主站回环端口，不跟随重定向、不读取代理设置、不带任何用户 Cookie。
    with closing(HTTPConnection("127.0.0.1", 18778, timeout=5)) as client:
        client.request(method, path, headers={"Host":"listen.kaokaofu.top", **(headers or {})})
        response = client.getresponse()
        require(response.status == status, f"主站检查返回 HTTP {response.status}")
        body = response.read(maximum+1)
        require(len(body) <= maximum, "主站检查响应过大")
        return body, response.headers


def probe(target):
    pid = int(service("show", UNIT, "-p", "MainPID", "--value"))
    require(pid > 1 and Path(f"/proc/{pid}/cwd").resolve(strict=True) == target, "服务仍在旧版本目录")
    index = target/release.INDEX
    obj = None
    if index.exists():
        obj = release.manifest(index.read_bytes())
        cet, opened = obj["edition"] == "cet", obj["openLessons"]
    else:
        # 旧公测版为 72 份真题、46 组配套听力和 3 组开放练习。
        cet, opened = True, True
    context = json.loads(request("/api/context")[0])
    require(context.get("access") == "public" and context.get("canPair") is False, "公开身份异常")
    papers = json.loads(request("/api/papers")[0])
    require(type(papers) is list and len(papers) == (72 if cet else 0), "真题数异常")
    lessons = json.loads(request("/api/library?view=summary")[0])
    require(type(lessons) is list and len(lessons) == 46*cet+3*opened, "题组数异常")
    path = lessons[0]["audio"]["src"]
    require(type(path) is str and ("public"+path in release.OPEN_FILES or release.ASSET.fullmatch("public"+path))
            and path.endswith(".mp3"), "听力原声位置异常")
    data, headers = request(path, 206, headers={"Range":"bytes=0-31"}, maximum=32)
    local = target/("public"+path)
    with local.open("rb") as stream:
        require(len(data) == 32 and data == stream.read(32) and
                headers.get("Content-Range") == f"bytes 0-31/{local.stat().st_size}", "原声定位异常")
    if obj:
        require(headers.get("ETag") == '"'+obj["files"]["public"+path][1]+'"', "原声版本标记不一致")
    require(request("/")[0] == (target/"public/index.html").read_bytes(), "首页未切换到预期版本")
    enabled = (target/release.STUDY).exists()
    _, headers = request("/study-room/", 302 if enabled else 404, method="HEAD")
    if enabled:
        require(headers.get("Location") == "/?view=study-room", "研习室站内入口异常")


def restart(target):
    service("restart", UNIT)
    for attempt in range(20):
        try:
            probe(target)
            return
        except (ValueError, KeyError, TypeError, AttributeError, OSError, HTTPException, subprocess.SubprocessError):
            if attempt == 19:
                raise
            time.sleep(1)


def read_record(path):
    release.regular(path, 2048)
    value = release.parse(path.read_bytes())
    require(isinstance(value, dict) and set(value) == {"before", "beforeHash", "afterHash", "archive"},
            "版本历史记录异常")
    return value


def rollback(base, name):
    pending = base/".activating"
    target = base/"releases"/label(name)
    record = read_record(base/"history"/(name+".json"))
    old = record["before"]
    previous = release.checked_path(base/"releases"/label(old)) if old is not None else None
    active = current(base)
    interrupted = os.path.lexists(pending)
    if interrupted:
        release.regular(pending, 128)
        require(pending.read_text("ascii").strip() == name, "中断记录属于其他版本")
    require(active == target or (interrupted and active == previous), "当前版本不匹配，取消回退")
    if previous is not None:
        require(previous != target and snapshot(previous) == record["beforeHash"], "原版本内容已变化，拒绝回退")
    if not interrupted:
        write_once(pending, name+"\n")
    if previous is None:
        # 首次发布没有可以恢复的版本，只移除本次创建的候选链接。
        service("disable", "--now", UNIT)
        if active is not None:
            require(current(base) == target, "当前版本已变更")
            (base/"current").unlink()
    else:
        if active == target:
            switch(base, target, previous)
        restart(previous)
    pending.unlink()
    return previous


def activate(base, name, sha):
    """调用者持有听页专属锁。成功或失败都保留原始制品、版本目录及历史记录。"""
    target = base/"releases"/label(name)
    pending = base/".activating"
    require(not os.path.lexists(pending), "上一次切换中断，请先按中断记录回退")
    previous = current(base)
    archive = base/"incoming"/f"tingye-{name}.tar.gz"
    history = base/"history"/(name+".json")
    require(type(sha) is str and release.SHA.fullmatch(sha.lower()), "必须提供外部 SHA-256")
    sha = sha.lower()
    if previous == target:
        record = read_record(history)
        require(record["archive"] == sha and snapshot(target) == record["afterHash"], "同名版本摘要不符")
        probe(target)
        return target
    require(not os.path.lexists(history), "版本名已使用，请选新版本名")
    before = snapshot(previous) if previous else None
    if previous is not None:
        receipt = base/"history"/(previous.name+".json")
        if os.path.lexists(receipt):
            require(read_record(receipt)["afterHash"] == before, "现有版本与上一次发布记录不符")
    release.prepare(archive, sha, target, previous)
    after = snapshot(target)
    setup(base)
    write_once(history, json.dumps({"before": previous.name if previous else None, "beforeHash": before,
                                    "afterHash": after, "archive": sha}))
    write_once(pending, name+"\n")
    try:
        switch(base, previous, target)
        restart(target)
    except BaseException:
        # 进程遭遇网络、启动或信号中断时恢复旧链接，并再次验证旧服务。恢复异常时保留现场标记。
        rollback(base, name)
        raise
    pending.unlink()
    return target


def run():
    import fcntl
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--rollback", action="store_true", help="回退当前所列版本")
    parser.add_argument("name")
    parser.add_argument("sha", nargs="?")
    args = parser.parse_args()
    if args.rollback == (args.sha is not None):
        parser.error("正常发布须传入版本名和完整摘要，--rollback 仅接受本次版本名")
    require(os.geteuid() != 0, "请使用听页专属普通用户")
    os.umask(0o077)
    base = release.checked_path(Path.home()/"tingye")
    lock = base/"activate.lock"
    with os.fdopen(os.open(lock, os.O_WRONLY | os.O_CREAT | os.O_NOFOLLOW, 0o600), "wb") as stream:
        fcntl.flock(stream, fcntl.LOCK_EX)
        for directory in ("releases", "history"):
            ensure_directory(base, directory)
        if args.rollback:
            restored = rollback(base, args.name)
            print("已恢复", restored.name if restored else "首次启用前的停用状态")
        else:
            print("已通过主站健康检查", activate(base, args.name, args.sha).name)


if __name__ == "__main__":
    def interrupt(*_):
        raise InterruptedError("发布被中断")
    for signum in (signal.SIGTERM, signal.SIGHUP):
        signal.signal(signum, interrupt)
    run()
