"""只在同盘临时目录校验并还原听页公开包。既不执行包内代码，也不启动服务。"""
from __future__ import annotations

import argparse
import base64
import ctypes
import gzip
import hashlib
import json
import os
from pathlib import Path
import re
import stat
import sys
import tarfile
from tempfile import TemporaryDirectory
import zlib


MIB = 1024 * 1024
MAX_TOTAL = 2048 * MIB
MAX_COUNT = 512  # 含图册分片在内，当前完整包仍处于原有上限内。
INDEX = "service/release-index.json"
REUSE = ".listen-reuse.json"
STUDY = ".study-room-enabled"
CATALOG = "published-papers/catalog.json"
SHA = re.compile(r"[a-f0-9]{64}")
LABEL = re.compile(r"[A-Za-z0-9_-]{1,100}")
DEVICE = re.compile(r"CON|PRN|AUX|NUL|(?:COM|LPT)[0-9]", re.I)
# 旧版 esbuild 用 8 位大写指纹，当前 Rollup 用 16 位小写十六进制。入包和引用检查使用同一规则。
CHUNK_NAME = r"ty-[a-z][a-z0-9-]{0,45}-(?:[A-Z0-9]{8}|[a-f0-9]{16})\.js"
CHUNK = re.compile("public/"+CHUNK_NAME)
PAPER_FILE = r"[a-f0-9]{40,64}\.(?:pdf|mp3|md)"
ASSET = re.compile(
    rf"published-papers/assets/{PAPER_FILE}|"
    r"public/content/(?:cet/(?:full|2020-12-news-[123])|"
    r"five([46])/cet\1-\d{4}-\d{2}-[123](?:-full(?:-oyama|-archive)?)?)\.mp3", re.ASCII)
STUDY_HOST = re.compile(r"https://([a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?)\.kaokaofu\.top")
OPEN = {"ubc-bank-email", "ubc-study-abroad", "ubc-working-holiday"}
DEMO = {"2020-12-full", "2020-12-news-1", "2020-12-news-2", "2020-12-news-3"}
PERIODS = ("2021-12 2022-06 2022-09 2022-12 2023-03 2023-06 2023-12 2024-06 "
           "2024-12 2025-06 2025-12 2026-06").split()
PAPERS = {f"cet{level}-{period}-{n}" for level in (4, 6) for period in PERIODS for n in (1, 2, 3)}
PAPER_JSON = {f"published-papers/{p}.json" for p in PAPERS}
OPEN_FILES = {f"public/content/open/{p}.{ext}" for p in OPEN for ext in ("json", "mp3")}
DEMO_JSON = {f"public/content/cet/{p}.json" for p in DEMO}
FULL_JSON = {f"public/content/five{p[3]}/{p}-full.json" for p in PAPERS}

# 还原器可单独复制到服务器，不导入构建环境，更不能把包自身声明的文件当作允许清单。
SERVICES = """json-content.mjs library.mjs listening-review.mjs pairing.mjs papers.mjs previous-ui.mjs
              prompt-cues.mjs question-layout.mjs tutor.mjs pair-browser.js pair.html""".split()
PUBLIC = """index.html legal.html app.js embedded-room.js icon.svg theme.js workspace.css
            listening-session.css listening-drills.css exam-sections.mjs dictation-alignment.mjs paper-tutor.mjs
            art/controls.svg art/phosphor-LICENSE.txt art/reading.woff
            practice/index.html practice/desk.js practice/CET-LICENSE.txt practice/THIRD-PARTY.txt
            vendor/fsrs-6.0.1.mjs vendor/fsrs-LICENSE.txt vendor/NotoSerifSC-OFL.txt
            vendor/ECDICT-LICENSE.txt vendor/exam-glosses-v1.json
            vendor/qr-encoder.js vendor/qr-encoder.LICENSE.txt vendor/pdfjs/LICENSE
            vendor/pdfjs/pdf.min.mjs vendor/pdfjs/pdf.worker.min.mjs""".split()
BUILT = "art/headphones.svg ty-practice-base.css ty-practice-theme.css ty-public-base.css ty-public-theme.css".split()
CORE = {"server.mjs"} | {"service/"+x for x in SERVICES} | {"public/"+x for x in PUBLIC+BUILT}
EXTRA_VENDORS = ("minisearch","diff","marked","wavesurfer","anki-worker")
PEAKS = "service/shadow-peaks.json"
PITCH = "service/shadow-pitch.json"
EXTRA_FILES = ["vendor/"+name+".mjs" for name in EXTRA_VENDORS] + [
    "vendor/"+name.removesuffix("-worker")+"-LICENSE.txt" for name in EXTRA_VENDORS]
PRACTICE_TOOLS = ('writing-check.css','word-import.css','vendor/papaparse.mjs','vendor/papaparse-LICENSE.txt',
                  'vendor/harper-worker.mjs','vendor/harper.wasm.gz','vendor/harper-LICENSE.txt')
CAPTION_TOOLS = ('local-listening.css','vendor/captions.mjs','vendor/captions-LICENSE.txt')
PRONUNCIATION = ('vendor/pronunciation-v1.json','vendor/pronunciation-LICENSE.txt')
NEW_AUDIO = ('local-reader.css','vendor/pitchy.mjs','vendor/pitchy-LICENSE.txt')
ALL_TOOLS = PRACTICE_TOOLS + CAPTION_TOOLS + PRONUNCIATION + NEW_AUDIO
ATLAS = ['atlas/reader.js', 'atlas/NOTICE.txt', 'atlas/library.webp', 'atlas/catalog.json', *(f'atlas/{i}.atlas' for i in range(73))]
PUBLIC = PUBLIC + EXTRA_FILES + list(ALL_TOOLS) + ATLAS
STUDY_TOOLS = {"public/"+name for name in EXTRA_FILES} | {PEAKS}
ALLOWED = CORE | PAPER_JSON | OPEN_FILES | DEMO_JSON | FULL_JSON | {CATALOG, STUDY, "service/answer-pages.mjs"} | STUDY_TOOLS | {'public/'+p for p in PRACTICE_TOOLS}
PREVIOUS_UI = "service/previous-ui/"
ALLOWED.update('public/'+p for p in ALL_TOOLS)
ALLOWED.update('public/'+p for p in ATLAS)
ALLOWED.update({PITCH,'service/skill-index.mjs'})
UI_LIMIT = 24 * MIB
UI_INDEX_LIMIT = 128 * 1024
UI_FILES = {"public/"+name for name in (
    "app.js", "embedded-room.js", "theme.js", "practice/desk.js", "workspace.css", "listening-session.css",
    "listening-drills.css", "icon.svg", "art/controls.svg", "art/reading.woff", "vendor/pdfjs/pdf.min.mjs",
    "vendor/pdfjs/pdf.worker.min.mjs", "vendor/exam-glosses-v1.json", "vendor/fsrs-6.0.1.mjs",
    *("vendor/"+name+".mjs" for name in EXTRA_VENDORS),
    *(name for name in ALL_TOOLS if not name.endswith('.txt')),
    *(name for name in BUILT if name.startswith("ty-") and name.endswith(".css")),
)}


class Oversize(ValueError):
    """对应过大的归档、正文或声明长度。无需写入整个文件即可拒绝。"""


def require(condition, message):
    if not condition:
        raise ValueError(message)


def limit(size, maximum):
    require(type(size) is int and size > 0, "发布长度必须是正整数")
    if size > maximum:
        raise Oversize(f"超过发布上限 {maximum}")


def member_limit(name):
    if name in {INDEX, REUSE}:
        return MIB
    if name == STUDY:
        return 2
    if ASSET.fullmatch(name):
        # 已核对的最大原声为 70,863,497 字节，不能套用旧增量脚本的 64 MiB 上限。
        return 96 * MIB
    require(name in ALLOWED or CHUNK.fullmatch(name), "包中存在未经核准的路径")
    if name == "public/vendor/harper.wasm.gz":
        return 10 * MIB
    return 8 * MIB


def checked_path(value, *, directory=True):
    """逐层拒绝符号链接、Windows 联接及其他重解析点。旧的素材硬链接另按内容核验。"""
    path = Path(os.path.abspath(value))
    require(path.resolve(strict=True) == path, "路径含间接引用")
    for part in (*reversed(path.parents), path):
        info = part.lstat()
        require(not stat.S_ISLNK(info.st_mode) and
                not getattr(info, "st_file_attributes", 0) & stat.FILE_ATTRIBUTE_REPARSE_POINT, "路径包含链接")
        if part != path or directory:
            require(stat.S_ISDIR(info.st_mode), "需要独立的普通目录")
        else:
            require(stat.S_ISREG(info.st_mode), "需要普通文件")
    return path


def regular(value, maximum, *, shared=False):
    path = checked_path(value, directory=False)
    info = path.lstat()
    require(shared or info.st_nlink == 1, "不能使用共享的发布控制文件")
    limit(info.st_size, maximum)
    return info


def stamp(info):
    # Windows 3.12 的 lstat 和 fstat 对 ctime 的定义不同。使用卷、文件号、长度和写入时间比对。
    return info.st_dev, info.st_ino, info.st_size, info.st_mtime_ns


class DigestReader:
    """预核对之后，第二遍再对解包器实际读到的压缩字节做同一校验。"""

    def __init__(self, stream):
        self.stream = stream
        self.sha = hashlib.sha256()

    def read(self, size):
        piece = self.stream.read(size)
        self.sha.update(piece)
        return piece


def copy_checked(src, size, dest=None):
    """流式读，按实际写入的同一批字节计算摘要。支持从连续 tar 流精确读取一个成员。"""
    sha = hashlib.sha256()
    remaining = size
    while remaining:
        chunk = src.read(min(remaining, MIB))
        require(chunk, "归档或来源文件被截断")
        remaining -= len(chunk)
        sha.update(chunk)
        if dest is not None:
            if dest.write(chunk) != len(chunk):
                raise OSError("发布目录写入不完整")
    return [size, sha.hexdigest()]


def fingerprint(path, maximum, *, dest=None, shared=False):
    info = regular(path, maximum, shared=shared)
    with path.open("rb") as stream:
        require(stamp(info) == stamp(os.fstat(stream.fileno())), "读取前文件已改变")
        result = copy_checked(stream, info.st_size, dest)
        require(not stream.read(1) and stamp(info) == stamp(os.fstat(stream.fileno())), "读取时文件已改变")
    require(stamp(info) == stamp(path.lstat()), "读取后文件已改变")
    return result


def unique(items):
    result = {}
    for name, value in items:
        require(name not in result, "JSON 中存在重复字段")
        result[name] = value
    return result


def parse(data):
    def invalid(_):
        raise ValueError("JSON 中存在非有限数值")
    try:
        return json.loads(data.decode("utf8"), object_pairs_hook=unique, parse_constant=invalid)
    except (RecursionError, UnicodeError, json.JSONDecodeError) as exc:
        raise ValueError("发布数据格式异常") from exc


def pairs(data, *, assets_only=False):
    require(isinstance(data, dict), "文件清单应为对象")
    limit(len(data), MAX_COUNT)
    total = 0
    for name, row in data.items():
        require(name not in {INDEX, REUSE} and (not assets_only or ASSET.fullmatch(name)), "无效的清单路径")
        require(type(row) is list and len(row) == 2 and type(row[1]) is str and SHA.fullmatch(row[1]),
                "文件校验值格式有误")
        limit(row[0], member_limit(name))
        total += row[0]
        limit(total, MAX_TOTAL)
    return data


def manifest(data):
    obj = parse(data)
    require(isinstance(obj, dict) and set(obj) == {
        "format", "edition", "studyOrigin", "studyRoom", "openLessons", "files"
    } and obj["format"] == "tingye-release-v1", "发布清单版本或字段异常")
    require(obj["edition"] in ("cet", "open") and type(obj["studyRoom"]) is bool and
            type(obj["openLessons"]) is bool and (obj["edition"] == "cet" or obj["openLessons"]),
            "版本和练习范围不一致")
    origin = obj["studyOrigin"]
    require(isinstance(origin, str), "研习室域名格式有误")
    if obj["studyRoom"]:
        host = STUDY_HOST.fullmatch(origin)
        require(host and host[1] not in ("listen", "words", "www") and not host[1].startswith("xn--"),
                "研习室必须使用已核准的独立 HTTPS 子域")
    else:
        require(not origin, "研习室未启用，不能指定域名")
    pairs(obj["files"])
    return obj


def expected_content(site, obj):
    """从本版目录、题目和题组反推所需原卷与原声，拒绝缺件和夹带。"""
    files = set(obj["files"])

    def read(name):
        # 本函数也核对旧站目录。必须先检查清单和路径，才读取实际文件，不能跟随不受信任的引用。
        require(name in files, "发布清单缺少必要内容")
        path = site/name
        regular(path, member_limit(name))
        data = path.read_bytes()
        require([len(data),hashlib.sha256(data).hexdigest()] == obj["files"][name], "内容与版本清单不符")
        return data

    expected = CORE.copy()
    if b'/atlas/NOTICE.txt' in read('public/legal.html'):
        expected.update('public/'+p for p in ATLAS)
        catalog_data = parse(read('public/atlas/catalog.json'))
        require(catalog_data.get('illustrations') == len(catalog_data.get('rows', [])) == 7298,
                '词光图册不完整')
    # 仍能从旧版本恢复大文件。只有带跟读路由的新站必须同时提供全部开源声明和配套波形。
    if b"/api/shadow/" in read("server.mjs"):
        expected.update(STUDY_TOOLS)
    if b"/vendor/harper-worker.mjs" in read("server.mjs"):
        expected.update("public/"+p for p in PRACTICE_TOOLS)
    # 保持旧版回滚兼容。新版本必须同时提供字幕模块、样式和对应授权。
    if b'/vendor/captions-LICENSE.txt' in read('public/legal.html'):
        expected.update("public/"+p for p in CAPTION_TOOLS)
    if b'/vendor/pronunciation-LICENSE.txt' in read('public/legal.html'):
        expected.update("public/"+p for p in PRONUNCIATION)
    if b'/api/pitch/' in read('server.mjs'):
        expected.update("public/"+p for p in NEW_AUDIO)
        expected.add(PITCH)
    if b'./skill-index.mjs' in read('service/papers.mjs'):
        expected.add('service/skill-index.mjs')
    if b"./answer-pages.mjs" in read("service/question-layout.mjs"):
        expected.add("service/answer-pages.mjs")
    # 部分已验收的 v1 历史制品早于界面兼容模块。只允许未导入该模块的老服务省略这个文件。
    if "service/previous-ui.mjs" not in files:
        require(b"service/previous-ui.mjs" not in read("server.mjs"), "缺少界面兼容模块")
        expected.remove("service/previous-ui.mjs")
    if obj["studyRoom"]:
        require(read(STUDY) == b"1\n", "研习室标记无效")
        expected.add(STUDY)
        for name in ("server.mjs", "public/embedded-room.js", "public/legal.html"):
            origins = re.findall(rb"https://[a-z0-9-]+\.kaokaofu\.top(?=$|[\"'/;,\s)])", read(name))
            require(obj["studyOrigin"].encode() in origins, "研习室域名与实际入口不一致")
    for name in ("public/index.html", "public/practice/index.html"):
        html = read(name).decode("utf8")
        gate = "" if obj["studyRoom"] else ' data-study-room="pending"'
        edition = f' data-public-edition="{obj["edition"]}"' if name == "public/index.html" else ""
        require(html.count(f'<html lang="zh-CN"{edition}{gate}>') == 1, "页面入口与版本声明不一致")
    # 只接受两条前端入口实际引用的代码块，防止同名格式的独立脚本混入。
    pending = ["public/app.js", "public/embedded-room.js"]
    while pending:
        code = read(pending.pop()).decode("utf8")
        for part in re.findall(CHUNK_NAME, code):
            name = "public/"+part
            if name not in expected:
                require(name in files, "前端分包不完整")
                expected.add(name)
                pending.append(name)
    lessons = set()
    if obj["openLessons"]:
        expected.update(OPEN_FILES)
        lessons.update(x for x in OPEN_FILES if x.endswith(".json"))
    if obj["edition"] == "cet":
        expected.update(PAPER_JSON | {CATALOG})
        catalog = parse(read(CATALOG))
        require(isinstance(catalog, list) and len(catalog) == len(PAPERS) and
                all(isinstance(r, dict) and type(r.get("id")) is str for r in catalog)
                and {r["id"] for r in catalog} == PAPERS, "72 份真题目录不完整")
        lessons.update(DEMO_JSON)
        for row in catalog:
            pid = row["id"]
            raw = read(f"published-papers/{pid}.json")
            paper = parse(raw)
            require(isinstance(paper, dict) and paper.get("id") == pid and
                    isinstance(paper.get("listening"), dict), "卷号或听力信息不一致")
            listening = paper["listening"]
            keys = listening.get("keys")
            require(keys is None or isinstance(keys, dict), "听力答案格式异常")
            count = len(keys or {})
            reading = paper.get("reading")
            require(isinstance(reading, dict) and isinstance(reading.get("keys"), dict)
                    and len(reading["keys"]) == 30, "阅读答案数量异常")
            require(count in (0, 25) and row.get("hasListening") is (count == 25), "听力数量与目录不一致")
            if count:
                mid = listening.get("materialPaper") or pid
                require(type(mid) is str and mid in PAPERS and mid[:-1] == pid[:-1] and row.get("material") == mid
                        and paper.get("lessonId") == mid+"-full", "材料与卷号不一致")
                lessons.add(f"public/content/five{mid[3]}/{mid}-full.json")
            expected.update("published-papers/assets/"+asset
                            for asset in re.findall(r"/paper-files/("+PAPER_FILE+r")", raw.decode("utf8")))
        require(all(len(lessons & {x for x in FULL_JSON if f"/five{level}/" in x}) == 21
                    for level in (4, 6)), "听力题组数量异常")
    durations={}
    for name in lessons:
        lesson = parse(read(name))
        require(isinstance(lesson, dict) and isinstance(lesson.get("source"), dict)
                and lesson["source"].get("public") is True and isinstance(lesson.get("audio"), dict),
                "题组未核准公开")
        src = lesson["audio"].get("src")
        require(type(src) is str and ("public"+src) in files and src.endswith(".mp3") and
                ("public"+src).rsplit("/", 1)[0] == name.rsplit("/", 1)[0], "题组音频路径不一致")
        if name in OPEN_FILES:
            require(lesson["source"].get("license") == "CC BY-NC-SA 4.0"
                    and "public"+src == name[:-5]+".mp3", "开放练习授权或原声异常")
        if name in FULL_JSON:
            stem = Path(name).stem
            require(lesson.get("id") == stem and Path(src).stem.startswith(stem.removesuffix("-full")),
                    "听力录音与材料编号不一致")
        if name in DEMO_JSON:
            source = "full" if name.endswith("-full.json") else Path(name).stem
            require(src == "/content/cet/"+source+".mp3", "示范卷录音与材料编号不一致")
        lid,seconds=lesson.get("id"),lesson["audio"].get("duration")
        if PEAKS in expected:
            require(type(lid) is str and lid not in durations and type(seconds) in (float,int) and 0<seconds<21600,
                    "题组编号或时长无效")
            durations[lid]=seconds
        expected.update((name, "public"+src))
    for filename,hz,tolerance in ((PEAKS,50,35),(PITCH,16,12)):
        if filename not in expected:
            continue
        peaks=parse(read(filename))
        require(isinstance(peaks,dict) and peaks.keys()==durations.keys(),"波形未匹配本版题库")
        for key,seconds in durations.items():
            require(type(peaks[key]) is str and abs(len(base64.b64decode(peaks[key],validate=True))-seconds*hz)<tolerance,
                    "跟读波形时长不符")
    if obj["edition"] == "cet":
        require(sum(bool(ASSET.fullmatch(x)) for x in expected) == 180, "原卷和原声文件数量异常")
    require(expected == files, "版本包含未引用文件或缺少必需文件")
    return len(lessons)


def unpack(bundle, sha, stage):
    """仅接受构建器生成的普通 tar 文件。逐个读取固定头，不让 PAX 或 GNU 扩展先行分配内存。"""
    actual, reuse, index = {}, None, None
    seen = set()
    total = 0
    info = regular(bundle, MAX_TOTAL)
    require(SHA.fullmatch(sha) and fingerprint(bundle, MAX_TOTAL)[1] == sha, "发布包 SHA-256 核对失败")
    with bundle.open("rb") as src, gzip.GzipFile(fileobj=(reader := DigestReader(src)), mode="rb") as archive:
        require(stamp(info) == stamp(os.fstat(src.fileno())), "发布包已改变")
        while True:
            head = archive.read(512)
            require(len(head) == 512, "归档结束标记不完整")
            if head == bytes(512):
                # 必须有第二块结束标记，并读到 gzip 校验尾，拒绝截断、拼接第二个 tar 或隐藏尾部内容。
                tail = archive.read(tarfile.RECORDSIZE + 1)
                require(512 <= len(tail) <= tarfile.RECORDSIZE and len(tail) % 512 == 0
                        and not any(tail), "归档尾部异常")
                break
            item = tarfile.TarInfo.frombuf(head, "ascii", "strict")
            name = item.name
            limit(len(seen)+1, MAX_COUNT)
            require(item.type in (tarfile.REGTYPE, tarfile.AREGTYPE) and not item.linkname and
                    head[:100] == name.encode("ascii").ljust(100, b"\0") and name.casefold() not in seen,
                    "归档成员类型、名称或重复项异常")
            limit(item.size, member_limit(name))
            total += item.size
            limit(total, MAX_TOTAL)
            seen.add(name.casefold())
            if name in (INDEX, REUSE):
                data = archive.read(item.size)
                require(len(data) == item.size, "发布清单不完整")
                if name == INDEX:
                    index = manifest(data)
                    (stage/INDEX).parent.mkdir(exist_ok=True)
                    with (stage/INDEX).open("xb") as out:
                        out.write(data)
                else:
                    reuse = pairs(parse(data), assets_only=True)
            else:
                path = stage/name
                path.parent.mkdir(parents=True, exist_ok=True)
                with path.open("xb") as out:
                    actual[name] = copy_checked(archive, item.size, out)
            pad = -item.size % 512
            require(archive.read(pad) == bytes(pad), "归档成员填充异常")
        require(reader.sha.hexdigest() == sha and stamp(info) == stamp(os.fstat(src.fileno())), "解包时归档已改变")
    require(index is not None, "缺少发布清单")
    if reuse is not None:
        require(index["edition"] == "cet" and len(reuse) == 180 and
                not any(ASSET.fullmatch(name) for name in actual), "增量包原卷原声范围异常")
    require((actual | (reuse or {})) == index["files"], "文件长度、摘要或成员与发布清单不一致")
    return index, reuse or {}


def prior_manifest(prior):
    if prior is None or not os.path.lexists(prior/INDEX):
        return None
    regular(prior/INDEX, MIB)
    return manifest((prior/INDEX).read_bytes())


def restore_assets(prior, stage, reuse, previous):
    if not reuse:
        return
    require(prior is not None, "增量发布必须提供 --previous 指向上一版真实目录")
    # 1209 等早期版本没有发布索引，只凭新包可信摘要逐个核对旧原声和原卷。
    if previous is not None:
        require(all(previous["files"].get(name) == meta for name, meta in reuse.items()), "旧清单与复用资源不符")
    for name, meta in reuse.items():
        old, out = prior/name, stage/name
        out.parent.mkdir(parents=True, exist_ok=True)
        # 允许旧素材曾被硬链接复用，但只复制已验证的字节，绝不截断或新建指向旧版的硬链接。
        with out.open("xb") as dest:
            require(fingerprint(old, member_limit(name), dest=dest, shared=True) == meta,
                    f"旧版资源长度或摘要不符 {name}")


def same_scope(current, previous):
    return all(current[k] == previous[k] for k in ("edition", "openLessons", "studyRoom", "studyOrigin"))


def fallback_files(current, previous):
    # 只解决上一版长驻页面的延迟加载，公开范围一旦改变，不能再把旧代码交给浏览器。
    if previous is None or "service/previous-ui.mjs" not in current["files"] or not same_scope(current, previous):
        return {}
    selected = {}
    total = 0
    for name, meta in previous["files"].items():
        if name not in UI_FILES and not CHUNK.fullmatch(name):
            continue
        new = current["files"].get(name)
        if new == meta:
            continue
        # 老分包只按文件名定位，普通文件按摘要前 16 位定位。有歧义时不能把两版混在一起。
        require(new is None or (not CHUNK.fullmatch(name) and meta[1][:16] != new[1][:16]),
                "同一前端指纹对应不同字节，请重新构建")
        total += meta[0]
        limit(total, UI_LIMIT)
        selected[name] = meta
        limit(len(selected), 256)
    return selected


def preserve_ui(prior, stage, current, previous):
    # 只读旧主清单和旧 public，不遍历旧 previous-ui。外来发布包不能提供此目录，也不能指定前一版。
    selected = fallback_files(current, previous)
    if not selected:
        return 0
    expected_content(prior, previous)
    folder = stage/PREVIOUS_UI
    folder.mkdir(mode=0o700)
    for name, meta in selected.items():
        out = folder/name
        out.parent.mkdir(parents=True, exist_ok=True)
        with out.open("xb") as stream:
            require(fingerprint(prior/name, member_limit(name), dest=stream) == meta,
                    "旧版界面文件与摘要不符 "+name)
    data = json.dumps({**previous,"files":selected}, sort_keys=True, separators=(",", ":")).encode()
    limit(len(data), UI_INDEX_LIMIT)
    with (folder/"index.json").open("xb") as stream:
        stream.write(data)
    return len(selected)


def publish(stage, target):
    # 普通 POSIX rename 能覆盖抢先出现的空目录。Linux 必须显式使用 NOREPLACE，Windows rename 已排他。
    if os.name == "nt":
        stage.rename(target)
    elif sys.platform.startswith("linux"):
        libc = ctypes.CDLL(None, use_errno=True)
        require(hasattr(libc, "renameat2"), "系统不支持排他原子改名，已停止发布")
        rename = libc.renameat2
        rename.argtypes = (ctypes.c_int, ctypes.c_char_p, ctypes.c_int, ctypes.c_char_p, ctypes.c_uint)
        rename.restype = ctypes.c_int
        if rename(-100, os.fsencode(stage), -100, os.fsencode(target), 1) != 0:
            code = ctypes.get_errno()
            raise OSError(code, os.strerror(code), str(target))
    else:
        raise ValueError("请在 Windows 或具备 renameat2 的 Linux 主机准备版本")


def prepare(bundle, sha, target, previous=None):
    require(isinstance(sha, str) and SHA.fullmatch(sha.lower()), "必须提供外部生成的完整 SHA-256")
    sha = sha.lower()
    target = Path(os.path.abspath(target))
    parent = checked_path(target.parent)
    bundle = Path(os.path.abspath(bundle))
    require(LABEL.fullmatch(target.name) and not DEVICE.fullmatch(target.name), "目标版本名无效")
    require(not os.path.lexists(target), "拒绝覆盖已有版本")
    prior = checked_path(previous) if previous is not None else None
    require(prior is None or (LABEL.fullmatch(prior.name) and not target.is_relative_to(prior)),
            "不得在旧版本内创建新目录")
    # 解包半途失败也清理本次专属临时目录，不触碰旧版和原始归档。
    with TemporaryDirectory(prefix=".stage-", dir=parent) as folder:
        stage = Path(folder)/"site"
        stage.mkdir(mode=0o700)
        obj, reuse = unpack(bundle, sha, stage)
        previous_index = prior_manifest(prior)
        restore_assets(prior, stage, reuse, previous_index)
        lessons = expected_content(stage, obj)
        retained = preserve_ui(prior, stage, obj, previous_index)
        (stage/".release-sha256").write_bytes((sha+"\n").encode("ascii"))
        if prior is not None:
            (stage/".previous-release").write_bytes((prior.name+"\n").encode("ascii"))
        report = {"target": str(target), "sha256": sha, "format": obj["format"], "edition": obj["edition"],
                  "studyOrigin": obj["studyOrigin"], "lessons": lessons, "files": len(obj["files"]),
                  "reused": len(reuse), "previousUI": retained, "bytes": sum(row[0] for row in obj["files"].values())}
        publish(stage, target)
    return report


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("archive", type=Path)
    parser.add_argument("sha256", help="从可信构建记录独立取得的完整 SHA-256")
    parser.add_argument("target", type=Path, help="已存在的父目录下，一个尚不存在的新版本目录")
    parser.add_argument("--previous", type=Path, help="旧版真实目录，不能使用 current 软链接")
    args = parser.parse_args()
    try:
        print(json.dumps(prepare(args.archive, args.sha256, args.target, args.previous), ensure_ascii=False))
    except (OSError, EOFError, ValueError, tarfile.TarError, zlib.error) as exc:
        parser.exit(1, f"准备版本失败，原版和归档均保留。{exc}\n")
