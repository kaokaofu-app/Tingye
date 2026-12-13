"""听页主站第三方清单。仅离线读取固定清单、许可和公开产物，不执行 Node、安装脚本或上游代码。"""
import argparse
import base64
import gzip
import hashlib
import io
import json
import re
import tarfile
from pathlib import Path

ROOT = Path(__file__).resolve().parents[1]
V, P, A = "public/vendor/", "public/practice/", "public/art/"
DESK, REACT = P+"desk.js", P+"THIRD-PARTY.txt"
ANKI, ANKI_LICENSE = V+"anki-worker.mjs", V+"anki-LICENSE.txt"
ROOM = "upstream/study-room/web/"
ROOM_LEGAL = ROOM+"public/legal/"
PRACTICE = "practice-ui/"
TOOLS = "deploy/learning-tools/"
SHADOW = "deploy/shadow-tools/"
ANKI_LOCK = "deploy/anki-tools/sources-lock.json"
PAPA_LOCK = "deploy/word-import-tools/sources-lock.json"
CAPTIONS = "deploy/caption-tools/"
CMU_REV = "74790861f652b15e4ac49015a90074ad62a27690"
CMU_LOCK = "deploy/pronunciation-tools/sources-lock.json"
HARPER = "deploy/harper-tools/"
WORKER, WASM, HARPER_LICENSE = V+"harper-worker.mjs", V+"harper.wasm.gz", V+"harper-LICENSE.txt"
# 这些工具内嵌于上游 JS，许可与版本出自经复核的 Harper 发行文件，非独立的 npm 下载。
HELPERS = (("p-lazy","5.0.0","p-lazy"),("p-memoize","7.1.1","p-memoize"),("mimic-fn","4.0.0","mimic-function"))
# 项目只打包明确使用的入口。新增依赖必须决定它在哪儿运行、哪份声明随包发出。
BUNDLES = {
    **{name:(PRACTICE,DESK,REACT) for name in ("react","react-dom","scheduler","clsx","lucide-react")},
    **{name:(TOOLS,V+name+".mjs",V+name+"-LICENSE.txt") for name in ("diff","marked","minisearch")},
    **{name:(TOOLS,V+"fsrs-6.0.1.mjs",V+"fsrs-LICENSE.txt")
       for name in ("ts-fsrs","@open-spaced-repetition/srs-kit")},
    "wavesurfer.js":(SHADOW,V+"wavesurfer.mjs",V+"wavesurfer-LICENSE.txt"),
    "pitchy":(SHADOW,V+"pitchy.mjs",V+"pitchy-LICENSE.txt"),
    "fft.js":(SHADOW,V+"pitchy.mjs",V+"pitchy-LICENSE.txt"),
}
BUILD = {"esbuild","@rollup/wasm-node","@types/react","@types/react-dom","typescript","@types/estree","csstype"}
CET = "80d0bcd82bb0abcf4523447d94eb07d6f9522555"
STATIC = {
    "CMUdict":(CMU_REV,"BSD-2-Clause","https://github.com/cmusphinx/cmudict/tree/"+CMU_REV,
               V+"pronunciation-LICENSE.txt",[V+"pronunciation-v1.json"]),
    "cet-website":(CET,"MIT","https://github.com/Couldyyy9/cet-website/tree/"+CET,P+"CET-LICENSE.txt",[DESK]),
    "Noto Serif SC / Tingye Reading":(None,"OFL-1.1","https://github.com/google/fonts/tree/main/ofl/notoserifsc",
                                      V+"NotoSerifSC-OFL.txt",[A+"reading.woff"]),
    "Phosphor Icons":(None,"MIT","https://github.com/phosphor-icons/core",A+"phosphor-LICENSE.txt",[A+"controls.svg"]),
    "ECDICT":(None,"MIT","https://github.com/skywind3000/ECDICT",V+"ECDICT-LICENSE.txt",[V+"exam-glosses-v1.json"]),
    "QRCode / qrcode-terminal":("0.12.0","MIT","https://github.com/gtanner/qrcode-terminal/tree/master/vendor/QRCode",
                                V+"qr-encoder.LICENSE.txt",[V+"qr-encoder.js"]),
    "PDF.js":("5.4.624","Apache-2.0","https://github.com/mozilla/pdf.js/releases/tag/v5.4.624",
              V+"pdfjs/LICENSE",[V+"pdfjs/pdf.min.mjs",V+"pdfjs/pdf.worker.min.mjs"]),
}
ADDITIONAL = {
    "CMUdict":"美式音素及重音序列，仅筛选题库词形。展示所用宽式符号由听页转换。",
    "marked":"Markdown 第三方声明一并保留",
    "lucide-react":"另含 Feather 图标的 MIT 条款",
    "QRCode / qrcode-terminal":"原始发行声明附有 Apache-2.0 文本，一并保留",
    "Noto Serif SC / Tingye Reading":"本地字形子集。Google 与 Adobe 声明同时见 public/legal.html",
    "ECDICT":"仅考试词条子集，另核实际数据来源与商业转授",
    "cet-website":"仅代码。试题及录音等内容另审合同",
    "sql.js":"含 SQLite 公有领域代码，见 https://www.sqlite.org/copyright.html",
    "genanki":"仅参考表结构，完整性值对应许可原件，未包含 Python 实现",
    "papaparse":"MIT，仅提取本地 Parser，保留原始许可及模块头",
    "media-captions":"只包含 SRT 和 WebVTT 解析，字幕不外发",
    "harper.js":"本地校对 Worker，使用 slim 版 Wasm。嵌入工具的 MIT 声明附在同一许可文件",
}
LIMIT = 12 * 1024 * 1024


def check(ok, label):
    if not ok:
        raise ValueError("核对未通过，检查 " + label)


def read(root, name):
    # 所有相对文件名均来自本脚本固定表，或严格限定的平台子包名。输出仅有散列及筛选过的元数据。
    path = root
    for part in name.split("/"):
        check(part not in ("",".","..") and "\\" not in part and ":" not in part,"相对路径")
        path = path / part
        check(not path.is_symlink() and not getattr(path,"is_junction",lambda:False)(),name)
    check(path.is_file() and 0 < path.stat().st_size <= LIMIT, name)
    return path.read_bytes()


def digest(data):
    return {"bytes":len(data),"sha256":hashlib.sha256(data).hexdigest()}


def harper_components(root,raw,notice,evidence):
    # 文字声明与实际二进制交叉验证。只计能够核对的内嵌标识，单列上游直接声明。
    path = HARPER+"harper-rust-NOTICES.txt"
    content = read(root,path)
    evidence[path] = digest(content)
    text = content.replace(b"\r\n",b"\n")
    check(digest(text)["sha256"]=="ed8976a3bacb3856189feea13b97f090f914dd4788a9fa0c76b383f5c8afc159"
          and notice.replace(b"\r\n",b"\n").endswith(text),"Harper Rust 声明与对应源码")
    seen = set(re.findall(rb"/([a-zA-Z_][a-zA-Z0-9-]{1,44}-\d+\.\d+\.\d+)/src/",raw))
    result = []
    pattern = (r"^([a-z][a-z0-9_-]+) (\d+\.\d+\.\d+) \| (.+?) \| (observed|declared)\n"
               r"(https://static\.crates\.io/crates/[a-z0-9_./-]+)\nSHA-256 ([a-f0-9]{64})$")
    for name,version,license_id,basis,url,checksum in re.findall(pattern,text.decode("utf8"),re.M):
        tag = name+"-"+version
        check(url==f"https://static.crates.io/crates/{name}/{tag}.crate" and
              (basis=="observed")== (tag.encode() in seen),"Harper Rust 版本与来源")
        result.append(dict(name=name,version=version,license=license_id,basis=basis,source=url,
                           sourceSha256=checksum))
    check(len(result)==75 and len(seen)==54 and sum(row["basis"]=="observed" for row in result)==54,
          "Harper Rust 覆盖范围")
    return result


def archive(path, expected):
    # 流式读取成品，绝不解包。只检验已登记的第三方资产，音频和用户授权由发布检查器负责。
    files = {}
    index = "service/release-index.json"
    with tarfile.open(path,mode="r|gz") as tar:
        for part in tar:
            if part.name.startswith(V):
                check(part.name in expected,"未登记的 vendor 资产")
            if part.name not in expected and part.name != index:
                continue
            check(part.isfile() and not part.issparse() and part.name not in files and 0 < part.size <= LIMIT,"归档条目")
            files[part.name] = tar.extractfile(part).read()
    check(files.keys() == expected | {index},"发布文件缺失")
    raw = files.pop(index)
    meta = json.loads(raw)
    check(meta["format"] == "tingye-release-v1" and meta["edition"] in ("open","cet") and
          all(type(meta[k]) is bool for k in ("studyRoom","openLessons")),"发布清单版本")
    for name,data in files.items():
        check(meta["files"].get(name) == [len(data),hashlib.sha256(data).hexdigest()],name)
    return files, {**{k:meta[k] for k in ("edition","studyRoom","openLessons")},"indexSha256":digest(raw)["sha256"]}


def npm(name, spec, lock, scope, license_path=None, assets=()):
    version, license_id, sri = spec["version"],spec["license"],spec["integrity"]
    check(re.fullmatch(r"(?:@[a-z0-9-]+/)?[a-z0-9_.-]+",name) and
          re.fullmatch(r"\d+\.\d+\.\d+(?:-[\w.-]+)?",version),"npm 包名与版本")
    # 考场的五份运行包原本由 npmmirror 锁定。明确列出实际来源，不公开其他仓库或凭据。
    suffix = f"/{name}/-/{name.split('/')[-1]}-{version}.tgz"
    check(spec["resolved"] in ("https://registry.npmjs.org"+suffix,"https://registry.npmmirror.com"+suffix) and
          re.fullmatch(r"sha512-[A-Za-z0-9+/]{86}==",sri) and
          len(base64.b64decode(sri[7:],validate=True)) == 64,"npm 公共来源与 SHA-512")
    check(license_id in {"MIT","ISC","BSD-3-Clause","BSD-2-Clause","Apache-2.0","MPL-2.0"},"npm 许可")
    return dict(name=name,version=version,license=license_id,scope=scope,source=spec["resolved"],
                integrity=sri,lock=lock,notice=license_path,assets=list(assets))


def inventory(root=ROOT, release=None, study_room=False):
    evidence, records = {}, []
    def source_json(path):
        raw = read(root,path)
        evidence[path] = digest(raw)
        return json.loads(raw)
    def packages(prefix):
        name = prefix+"package-lock.json"
        lock = source_json(name)
        pkg = source_json(prefix+"package.json")
        rows = lock["packages"]
        check(lock["lockfileVersion"] == 3 and all(rows[""].get(k) == pkg.get(k)
              for k in ("dependencies","devDependencies")),name)
        return rows

    for prefix in (PRACTICE,TOOLS,SHADOW):
        lock = prefix+"package-lock.json"
        rows = packages(prefix)
        expected = {name for name,triple in BUNDLES.items() if triple[0] == prefix}
        check({"node_modules/"+k for k in expected} ==
              {k for k,r in rows.items() if k and not r.get("dev")},lock)
        for name in sorted(expected):
            _,asset,notice = BUNDLES[name]
            records.append(npm(name,rows["node_modules/"+name],lock,"browser",notice,[asset]))
        if prefix == PRACTICE:
            check(set(rows[""].get("devDependencies",{})) <= BUILD,"考场新构建工具")
            # 仅包括本机存在的可选编译器，不把所有操作系统版本算成已使用。
            native = {k[13:] for k in rows if re.fullmatch(r"node_modules/@esbuild/[a-z0-9-]+",k)
                      and (root/prefix/k).is_dir()}
            for name in sorted(BUILD | native):
                records.append(npm(name,rows["node_modules/"+name],lock,"build"))

    refs = source_json(ANKI_LOCK)
    check(len(refs)==3 and {r["name"] for r in refs.values()}=={"genanki","sql.js","fflate"},ANKI_LOCK)
    papa = source_json(PAPA_LOCK)
    check(len(papa)==1 and next(iter(papa.values()))["name"]=="papaparse",PAPA_LOCK)
    records.append(npm("papaparse",next(iter(papa.values())),PAPA_LOCK,"browser",
                       V+"papaparse-LICENSE.txt",[V+"papaparse.mjs"]))
    captions = packages(CAPTIONS)
    check(set(captions)=={"","node_modules/media-captions"},CAPTIONS)
    records.append(npm("media-captions",captions["node_modules/media-captions"],CAPTIONS+"package-lock.json",
                       "browser",V+"captions-LICENSE.txt",[V+"captions.mjs"]))
    # Harper 的打包入口只取 LocalLinter。fflate 与 Anki 锁相同，实际用于卡组导出，避免重复计数。
    rows = packages(HARPER)
    check(set(rows)=={"","node_modules/harper.js","node_modules/fflate"},HARPER)
    dep = next(r for r in refs.values() if r["name"]=="fflate")
    check(all(rows["node_modules/fflate"][key]==dep[key] for key in ("version","resolved","license","integrity")),HARPER)
    harper = npm("harper.js",rows["node_modules/harper.js"],HARPER+"package-lock.json","browser",
                 HARPER_LICENSE,[WORKER,WASM])
    harper["embedded"] = [dict(name=name,version=ver,license="MIT",
                          source=f"https://github.com/sindresorhus/{repo}/blob/v{ver}/license")
                          for name,ver,repo in HELPERS]
    records.append(harper)
    for r in refs.values():
        if r["name"] != "genanki":
            records.append(npm(r["name"],r,ANKI_LOCK,"browser",ANKI_LICENSE,[ANKI]))
            continue
        check(r["license"] == "MIT" and r["resolved"]=="https://raw.githubusercontent.com/kerrickstaley/genanki/main/LICENSE.txt"
              and re.fullmatch(r"sha256-[A-Za-z0-9+/]{43}=",r["integrity"]),ANKI_LOCK)
        records.append(dict(name="genanki",version=None,license="MIT",scope="schema-reference",lock=ANKI_LOCK,
                            source=r["resolved"],integrity=r["integrity"],notice=ANKI_LICENSE,assets=[]))
    for name,(version,license_id,url,notice,assets) in STATIC.items():
        records.append(dict(name=name,version=version,license=license_id,scope="browser",
                            source=url,notice=notice,assets=assets))

    expected = {"public/legal.html"}
    for row in records:
        if row["notice"]:
            expected.add(row["notice"])
        expected.update(row["assets"])
        if row["name"] in ADDITIONAL:
            row["note"] = ADDITIONAL[row["name"]]
    # 目录只用于检测漏项。额外文件不会写入清单，也不会被当作许可原文打开。
    actual = {p.relative_to(root).as_posix() for p in (root/V).rglob("*") if p.is_file()}
    check(actual == {name for name in expected if name.startswith(V)},"vendor 目录中存在未登记或缺失文件")
    files = {name:read(root,name) for name in expected}
    context = {"source":"workspace"}
    if release:
        packed,meta = archive(release,expected)
        # 正式包会重新生成考场 JS 和过滤声明页。其余发行物应与生成清单时的源版本一致。
        for name in expected - {DESK,"public/legal.html"}:
            check(packed[name] == files[name],name)
        context = {"source":"release",**meta}
        files = packed
    for row in records:
        if row["scope"] == "build":
            continue
        notice = files[row["notice"]]
        name,version = row["name"],row["version"]
        check(('href="/'+row["notice"][7:]+'"').encode() in files["public/legal.html"],"许可入口 "+row["notice"])
        if name == "papaparse":
            # 原 MIT 正文没有版本号，需与解析器开头的上游声明配对校验。
            header = files[row["assets"][0]].replace(b"\r\n",b"\n")
            check(header.startswith(("/* @license\nPapa Parse\nv"+version+"\nhttps://github.com/mholt/PapaParse\nLicense: MIT\n*/").encode())
                  and row["license"]=="MIT" and b"Copyright (c) 2015 Matthew Holt" in notice,row["notice"])
        elif "lock" in row:
            marker = name if row["notice"] == REACT or not version else name+" "+version
            check(marker.encode() in notice,row["notice"])
            if name == "media-captions":
                check(files[V+"captions.mjs"].startswith(("/*! "+marker+" | MIT |").encode()) and
                      row["license"]=="MIT" and b"Copyright (c) 2023 Rahim Alwer" in notice,row["notice"])
            if name == "harper.js":
                check(files[WORKER].startswith(("/*! "+marker+" | Apache-2.0 |").encode())
                      and row["license"]=="Apache-2.0" and (marker+" (Apache-2.0)").encode() in notice
                      and b"Copyright (c) Sindre Sorhus" in notice
                      and all((s+" "+v).encode() in notice for s,v,_ in HELPERS),HARPER_LICENSE)
                # 只解压字节计算散列，限制上限并禁止执行。升级时与构建脚本同步复核。
                with gzip.GzipFile(fileobj=io.BytesIO(files[WASM])) as stream:
                    raw = stream.read(20317998 + 1)
                check(len(raw)==20317998 and hashlib.sha256(raw).hexdigest()==
                      "af3652cd616d5c1b7833c3cafb4879b613474f8efc0f4b548296e5b1bdd77ece",WASM)
                row["uncompressedWasm"] = digest(raw)
                row["rust"] = harper_components(root,raw,notice,evidence)
            if name in BUNDLES and row["notice"] != REACT:
                # 压缩产物保留构建时的准确版本。防止只换锁文件、仍带旧版浏览器模块交付。
                heading = files[row["assets"][0]].split(b"\n",1)[0]
                check(marker.split("/")[-1].encode() in heading,row["assets"][0])
                check((marker+" ("+row["license"]+")").encode() in notice,row["notice"])
        if name == "genanki":
            key = b"The MIT License\n\nCopyright (c) 2017 Kerrick Staley"
            text = notice.replace(b"\r\n",b"\n")
            check(key in text and hashlib.sha256(text[text.index(key):].strip()).digest() ==
                  base64.b64decode(row["integrity"][7:]),"genanki 原始声明")
        if name == "QRCode / qrcode-terminal":
            check(("qrcode-terminal "+version).encode() in files[V+"qr-encoder.js"][:600],"二维码版本")
        if name == "PDF.js":
            check(all(("pdfjsVersion = "+version).encode() in files[p] for p in row["assets"]),"PDF.js 配对")
        if name == "CMUdict":
            cmu = source_json(CMU_LOCK)
            check(set(cmu)=={"cmudict.dict","cmudict.phones","cmudict.symbols","LICENSE"},CMU_LOCK)
            for path,spec in cmu.items():
                check(spec["version"]==CMU_REV and spec["license"]=="BSD-2-Clause" and
                      spec["resolved"]=="https://raw.githubusercontent.com/cmusphinx/cmudict/"+CMU_REV+"/"+path and
                      re.fullmatch(r"sha256-[A-Za-z0-9+/]{43}=",spec["integrity"]),CMU_LOCK)
            check(CMU_REV.encode() in notice and b"1993-2015 Carnegie Mellon University" in notice and
                  digest(files[V+"pronunciation-v1.json"])["sha256"]==
                  "5f08fa658c383a73d9f67ff09ec7c73029e58d7daff8c8fcfbf56a31cd80b8d3",row["notice"])
            row["upstream"] = {k:v["integrity"] for k,v in cmu.items()}
        if name == "ECDICT":
            found = re.search(rb"ecdict\.csv SHA-256 ([0-9a-f]{64})",notice)
            check(found is not None,"ECDICT 来源")
            row["sourceSha256"] = found[1].decode("ascii")
    evidence.update({name:digest(value) for name,value in files.items()})
    if study_room:
        # 研习室独立交付。这里只列直接运行依赖，嵌套包与附加许可由专用生成器核对。
        lock = ROOM+"package-lock.json"
        rows = packages(ROOM)
        materials = {}
        for key in ("tingye.txt","LICENSE","THIRD_PARTY_NOTICES.md","DEPENDENCIES.txt"):
            materials[key] = read(root,ROOM_LEGAL+key)
            evidence[ROOM_LEGAL+key] = digest(materials[key])
        match = re.search(rb"HKUDS/DeepTutor v(\d+\.\d+\.\d+)",materials["tingye.txt"])
        check(match is not None and b"Apache License" in materials["LICENSE"],"研习室声明")
        version = match[1].decode("ascii")
        records.append(dict(name="DeepTutor",scope="room-web",version=version,license="Apache-2.0",
                            source="https://github.com/HKUDS/DeepTutor/tree/v"+version,notice=ROOM_LEGAL+"LICENSE",
                            assets=[ROOM_LEGAL+"tingye.txt",ROOM_LEGAL+"THIRD_PARTY_NOTICES.md"]))
        declared = {tuple(s.strip() for s in line.split(b" | ",1))
                    for line in materials["DEPENDENCIES.txt"].splitlines() if b" | " in line}
        for name in sorted(rows[""]["dependencies"]):
            spec = rows["node_modules/"+name]
            pkg = npm(name,spec,lock,"room-web-direct",ROOM_LEGAL+"DEPENDENCIES.txt")
            check(((name+"@"+pkg["version"]).encode(),pkg["license"].encode()) in declared,"研习室锁与实际声明版本")
            records.append(pkg)
    return {"format":"tingye-third-party-v1","target":context,"studyRoomSourceIncluded":bool(study_room),
            "scopeNotes":["主站浏览器组件及直接构建工具。测试依赖、Node 运行时、试题与授权合同另核。",
                          "研习室为独立源码快照，嵌套依赖见 DEPENDENCIES.txt。服务器及 Python 单独核对。",
                          "integrity 对应锁定下载物，evidence 对应本地文件。无可靠上游版本时 version 为 null。"],
            "components":sorted(records,key=lambda row:(row["scope"],row["name"])),"evidence":evidence}


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--output",type=Path,required=True,help="在非公开目录新建 JSON，拒绝覆盖已有文件")
    parser.add_argument("--release",type=Path,help="可选，本次 build-public.py 生成的主站 tar.gz 包")
    parser.add_argument("--study-room",action="store_true",help="另附当前本地研习室 Web 直接依赖及声明证据")
    args = parser.parse_args()
    reviewed = inventory(release=args.release,study_room=args.study_room)
    # 结果稳定可比。不带机器路径、用户名、当前时间、私有配置或安装脚本。
    content = (json.dumps(reviewed,ensure_ascii=False,sort_keys=True,indent=2)+"\n").encode()
    check(not args.output.resolve().is_relative_to(ROOT/"public"),"输出不得进入 public")
    with args.output.open("xb") as stream:
        stream.write(content)
    print(len(reviewed["components"]),"项 /",len(reviewed["evidence"]),"份文件 / SHA-256",digest(content)["sha256"])
