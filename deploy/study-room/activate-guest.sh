#!/usr/bin/env bash
# 复用已有工作区和固定版本依赖，发布前端和访客适配器。健康检查失败时恢复上一版。
set -euo pipefail
umask 077
base="$HOME/tingye-study"
cd "$base"
exec 9>activate.lock
flock -x 9
# 保留单文件调用。校验、首次启用、常规升级和回滚共用同一把部署锁。
exec "$base/venv/bin/python" -I - "$base" "$@" <<'PY'
from contextlib import closing
from hashlib import file_digest, sha256
from http.client import HTTPConnection, HTTPException
from importlib.metadata import version
from pathlib import Path, PurePosixPath
from tempfile import TemporaryDirectory, NamedTemporaryFile
from urllib.parse import urlsplit
import argparse, json, os, re, secrets, shutil, stat, subprocess, sys, tarfile, time

ADAPTER = {"guest_access.py", "guest_policy.py", "guest_limits.py", "guest-entry.html"}
LEGAL = {"LICENSE","THIRD_PARTY_NOTICES.md","tingye.txt","DEPENDENCIES.txt"}
API,WEB = "tingye-study-api.service","tingye-study-web.service"
ORIGIN = "study.kaokaofu.top"


def require(ok,message):
    if not ok:
        raise RuntimeError(message)


def preflight(base):
    # 仅核对部署版本和身份库是否已初始化。绝不把凭证写到标准输出或发布目录。
    for name in ("deeptutor","deeptutor-server","deeptutor-web","deeptutor-notebook"):
        require(version(name)=="1.7.5", "研习室版本不一致，请先核对服务环境。")
    check_workspace(base)
    import deeptutor_web
    return Path(deeptutor_web.__file__).resolve().parent/"node_modules"


def check_workspace(base):
    data=base/"runtime/data"
    settings=json.loads((data/"user/settings/auth.json").read_text("utf8"))
    require(settings.get("enabled") is True and settings.get("cookie_secure") is True,
            "必须启用登录与安全 Cookie。")
    users=json.loads((data/"system/auth/users.json").read_text("utf8"))
    require(any(u.get("role")=="admin" and not u.get("disabled") and u.get("hash") not in (None,"","!tingye-guest")
                for u in users.values()),"首次启用前需要预置管理员。")
    require((data/"system/auth/auth_secret").stat().st_size>0,"缺少身份签名文件。")


def unpack(archive,digest,target,modules):
    # set -e 对 && 串首项失败不保证退出，逐项校验之后再切换服务。
    # 只解普通文件到全新的目录，不允许包内路径写到工作区、服务配置或之前的版本。
    require(re.fullmatch("[0-9a-f]{64}",digest),"摘要格式有误。")
    require(stat.S_ISREG(archive.lstat().st_mode),"发布包必须是普通文件。")
    target.mkdir(mode=0o700)
    seen=set()
    size=0
    with archive.open("rb") as stream:
        require(file_digest(stream,"sha256").hexdigest()==digest,"发布包 SHA-256 不匹配。")
        stream.seek(0)
        with tarfile.open(fileobj=stream,mode="r|gz",bufsize=256*1024) as tape:
            for item in tape:
                name=item.name
                parts=PurePosixPath(name).parts
                size+=item.size
                require(item.isreg() and not item.sparse and 0<=item.size<=128*1024**2 and
                        size<=1024**3 and len(seen)<30000,"发布包有特殊文件或超出允许的规模。")
                require(parts and str(PurePosixPath(name))==name and "\\" not in name and ":" not in name
                        and ".." not in parts and name not in seen and (
                            name in {"server.js","package.json"} or parts[0] in {".next","public"} or
                            (len(parts)==2 and parts[0]=="adapter" and parts[1] in ADAPTER)
                        ),"发布包路径不合法或有重复项。")
                seen.add(name)
                path=target.joinpath(*parts)
                path.parent.mkdir(parents=True,exist_ok=True)
                with tape.extractfile(item) as incoming, path.open("xb") as output:
                    shutil.copyfileobj(incoming,output,256*1024)
                    require(output.tell()==item.size,"发布包不完整。")
    required={"server.js","package.json",".next/BUILD_ID",".next/required-server-files.json"}
    required.update("public/legal/"+n for n in LEGAL)
    required.update("adapter/"+n for n in ADAPTER)
    require(all(n in seen and (target/n).stat().st_size for n in required)
            and (target/".next/static").is_dir() and (target/".next/server").is_dir(),
            "发布包缺少前端、适配器或许可证。")
    for name in ADAPTER:
        path=target/"adapter"/name
        if name.endswith(".py"):
            compile(path.read_text(encoding="utf8"),str(path),"exec")
    # 官方 Linux wheel 提供运行依赖，不要在这里悄悄混用其他 Next 版本。
    notice=(target/"public/legal/DEPENDENCIES.txt").read_text(encoding="utf8")
    installed=json.loads((modules/"next/package.json").read_text(encoding="utf8"))["version"]
    require(re.findall(r"^next@([0-9]+\.[0-9]+\.[0-9]+)  \|",notice,re.M)==[installed],
            "Next.js 构建版本与 Linux Web 运行依赖不一致，请重新核对安装包。")


def atomic(path,data):
    with NamedTemporaryFile(dir=path.parent,delete=False) as temp:
        temp.write(data)
        temp.flush()
        os.fsync(temp.fileno())
    os.replace(temp.name,path)


def link_modules(target,modules):
    (target/"node_modules").symlink_to(modules,target_is_directory=True)


def request(port,path):
    with closing(HTTPConnection("127.0.0.1",port,timeout=5)) as client:
        client.request("GET",path,headers={"Host":ORIGIN,"X-Forwarded-Proto":"https"})
        response=client.getresponse()
        # 许可文本本身就有数百 KiB。读取完整响应，避免只看状态码就接受被前端替换的 200 错误页。
        return response.status,response.getheader("location",""),response.read(8*1024**2)


def check(port,guest):
    status,_,body=request(port,"/api/auth/status")
    data=json.loads(body)
    if status!=200 or data.get("enabled") is not True or data.get("authenticated") is not False:
        return False
    if not guest:
        return True
    status,_,body=request(port,"/api/auth/guest-access")
    if status!=200 or "正在打开研习室".encode() not in body:
        return False
    if port==18781:
        status,location,_=request(port,"/chat")
        url=urlsplit(location)
        if status not in (302,303,307,308) or url.netloc not in ("",ORIGIN) or url.path!="/api/auth/guest-access" or "next=" not in url.query:
            return False
        if request(port,"/login")[0]!=200:
            return False
        status,_,body=request(port,"/legal/DEPENDENCIES.txt")
        if status!=200 or not re.search(rb"^next@[0-9]+\.[0-9]+\.[0-9]+  \|",body,re.M):
            return False
    return True


def ready(port,guest=True):
    for _ in range(25):
        try:
            if check(port,guest):
                return
        except (HTTPException,OSError,ValueError,AttributeError):
            pass
        time.sleep(1)
    raise RuntimeError(f"本机服务 {port} 未通过验收。")


def ctl(*args,required=True):
    cmd=["systemctl","--user",*args]
    return subprocess.run(cmd,check=required,timeout=120,stdout=subprocess.DEVNULL).returncode==0


class Release:
    def __init__(self,base,digest,home=None):
        require(re.fullmatch("[0-9a-f]{64}",digest),"摘要格式有误。")
        self.base,self.digest=base,digest
        self.target=base/("web-guest-"+digest[:16])
        self.current=base/"web"
        self.backup=self.target/"previous"
        self.pending=base/".guest-activation"
        # 有的主机把 ~/tingye-study 链接到数据盘，systemd 仍使用服务账号原本的 HOME。
        units=(home or base.parent)/".config/systemd/user"
        self.configs={key:units/(unit+".d")/"30-tingye-guest.conf" for key,unit in (("api",API),("web",WEB))}

    def previous(self):
        if not os.path.lexists(self.current):
            return None
        require(self.current.is_symlink(),"现有 web 路径不是版本链接，已停止切换。")
        previous=self.current.resolve(strict=True)
        self.validate(previous)
        return previous

    def validate(self,path):
        require(path.parent==self.base and path.name.startswith("web-") and not path.is_symlink()
                and (path/"server.js").is_file(),"找不到可信的上一版，已停止切换。")

    def switch(self,release):
        if release is None:
            if os.path.lexists(self.current):
                require(self.current.is_symlink() and self.current.resolve()==self.target,"当前版本已变化。")
                self.current.unlink()
            return
        link=self.base/(".web-"+secrets.token_hex(8))
        link.symlink_to(release,target_is_directory=True)
        link.replace(self.current)

    def activate(self,modules):
        require(not os.path.lexists(self.pending),"上次切换尚未完成，请核对 .guest-activation 并先回退原操作。")
        prior=self.previous()
        require(not os.path.lexists(self.target),"同一版本已存在，请先核对当前启用版本。")
        packet=self.base/("guest-"+self.digest[:16]+".tgz")
        with TemporaryDirectory(dir=self.base,prefix=".stage-") as stage:
            target=Path(stage)/"release"
            unpack(packet,self.digest,target,modules)
            link_modules(target,modules)
            backup=target/"previous"
            backup.mkdir(mode=0o700)
            saved={}
            for key,path in self.configs.items():
                path.parent.mkdir(mode=0o700,parents=True,exist_ok=True)
                if os.path.lexists(path):
                    require(stat.S_ISREG(path.lstat().st_mode),"现有服务配置不是普通文件。")
                    data=path.read_bytes()
                    atomic(backup/key,data)
                    saved[key]=sha256(data).hexdigest()
                else:
                    saved[key]=None
            state={"sha":self.digest,"previous":prior.name if prior else None,
                   "enabled":ctl("is-enabled",WEB,required=False),"configs":saved}
            atomic(backup/"state.json",json.dumps(state).encode())
            target.rename(self.target)
        # 在首次改动服务前落下摘要。即使断电导致来不及触发 except，也能识别尚未切换链接的操作。
        atomic(self.pending,self.digest.encode())
        try:
            # 同一进程负责新访客计数和磁盘预留。WS 上限与应用层默认的 40 MiB 一致。
            api=f"""[Service]
Environment=PYTHONPATH={self.target}/adapter
Environment=TINGYE_STUDY_ORIGIN=https://{ORIGIN}
ExecStart=
ExecStart={self.base}/venv/bin/python -m uvicorn guest_access:app --host 127.0.0.1 --port 18782 --workers 1 --no-access-log --no-proxy-headers --ws-max-size 41943040 --timeout-keep-alive 65
"""
            atomic(self.configs["api"],api.encode())
            atomic(self.configs["web"],b"[Service]\nEnvironment=TINGYE_GUEST_ENABLED=true\n")
            ctl("daemon-reload")
            ctl("restart",API)
            ready(18782)
            self.switch(self.target)
            ctl("restart",WEB)
            ready(18781)
            if not state["enabled"]:
                ctl("enable",WEB)
            self.pending.unlink()
        except BaseException:
            self.rollback()
            raise
        print("研习室访客入口已启用",self.target.name)

    def rollback(self):
        self.validate(self.target)
        state=json.loads((self.backup/"state.json").read_text(encoding="utf8"))
        require(state["sha"]==self.digest and isinstance(state["enabled"],bool) and
                set(state["configs"])==set(self.configs),"发布状态与摘要不符。")
        # 区分「从未有过配置」与「备份后来丢失」。先验证两份备份，再改动任何一项服务。
        restored={}
        for key,digest in state["configs"].items():
            if digest is None:
                continue
            saved=self.backup/key
            require(saved.is_file() and not saved.is_symlink(),"服务配置备份缺失，请先核对。")
            restored[key]=saved.read_bytes()
            require(sha256(restored[key]).hexdigest()==digest,"服务配置备份已变化，请先核对。")
        previous=self.base/state["previous"] if state["previous"] else None
        if previous is not None:
            self.validate(previous)
        active=self.previous()
        pending=os.path.lexists(self.pending)
        if pending:
            require(stat.S_ISREG(self.pending.lstat().st_mode) and self.pending.read_bytes()==self.digest.encode(),
                    "待恢复操作与本次摘要不符，拒绝切换。")
        require(active==self.target or (pending and active==previous),"活动版本有变化，拒绝覆盖。")
        if not pending:
            # 人工回退也可能被中断，重复运行同一回退命令可以从配置与服务验证继续。
            atomic(self.pending,self.digest.encode())
        if not previous:
            ctl("stop",WEB)
        for key,path in self.configs.items():
            if key in restored:
                atomic(path,restored[key])
            else:
                path.unlink(missing_ok=True)
        if active!=previous:
            self.switch(previous)
        ctl("daemon-reload")
        ctl("restart",API)
        ready(18782,guest=False)
        if previous:
            ctl("restart",WEB)
            ready(18781,guest=False)
        if not state["enabled"] and ctl("is-enabled",WEB,required=False):
            ctl("disable",WEB)
        self.pending.unlink()
        # 保留失败现场，允许同一摘要在问题处理后重试。工作区和账户从不随代码版本移动。
        self.target.rename(self.base/(".rolled-back-"+self.digest[:16]+"-"+secrets.token_hex(4)))
        print("已恢复原服务状态",previous.name if previous else "首次启用前",file=sys.stderr)


if __name__=="__main__":
    args=argparse.ArgumentParser()
    args.add_argument("base",type=Path)
    args.add_argument("--rollback",action="store_true")
    args.add_argument("digest")
    options=args.parse_args()
    job=Release(options.base.resolve(strict=True),options.digest,Path.home())
    if options.rollback:
        job.rollback()
    else:
        job.activate(preflight(job.base))
PY
