"""从固定的词光提交构建同源、按词读取的插画包。只读词表和 Git 对象，不执行上游脚本。"""
import argparse
import hashlib
import json
from pathlib import Path
import re
import shutil
import subprocess

PIN = "2aac45ea5de6252554d28e40085a88bd5c24c462"
DATA = "080a07202e35f054d34489c4d197974eee97241e"
ROOT = Path(__file__).resolve().parents[2]
ATLAS = ROOT / "public" / "atlas"
FOLIO = ROOT.parents[1] / "ciye-folio" / "cards"
# 保留词义和语法信息，把四处特定考试的提示改成日常用法。
GENERAL_TIPS = {
    "band": "a score band 指分数段。谈到音乐时，band 也可以指乐队。",
    "trophy": "名词，复数形式为 trophies。常见搭配有 win a trophy（赢得奖杯）。",
    "esthetic": "esthetic 是美式拼写，也常写作 aesthetic。",
    "needful": "这个词偏正式，日常表达更常用 necessary。",
}


def blob_id(data):
    return hashlib.sha1(b"blob %d\0" % len(data) + data).hexdigest()


def encode(value):
    return json.dumps(value, ensure_ascii=False, separators=(",", ":")).encode()


def build(repo, data_path, objects, preview):
    def git(*args):
        return subprocess.check_output(["git", "-C", str(repo), *args])

    data = data_path.read_bytes()
    if blob_id(data) != DATA or git("rev-parse", "HEAD").strip().decode() != PIN:
        raise ValueError("词光版本与校验值不符")
    entries = json.loads(data)
    images = {Path(name.decode()).stem: oid.decode() for _, _, oid, name in (
        line.split() for line in git("ls-tree", "-r", PIN, "public/atlas/img/").splitlines())}
    if len(entries) != 7298 or len(images) != len(entries) or len({e["id"] for e in entries}) != len(entries):
        raise ValueError("条目数量不符")
    # 复用词页已有的核心范围，重合标签只用于筛选，不改变原有推荐顺序。
    vocab = (FOLIO / "vocab.js").read_text(encoding="utf-8").split("=", 1)[1].strip().rstrip(";")
    levels = {x["w"].lower(): (1 if x["g"] == "core" else 2) for x in json.loads(vocab)["words"]
              if x["g"] in ("core", "bridge", "extra")}
    index = []
    output = preview or ATLAS
    output.mkdir(exist_ok=True, parents=True)
    count = 0
    with subprocess.Popen(["git", "-C", str(objects), "cat-file", "--batch"], stdin=subprocess.PIPE,
                          stdout=subprocess.PIPE) as pipe:
        try:
            for offset in range(0, len(entries), 100):
                pack = bytearray()
                for row in entries[offset:offset+100]:
                    key = row["id"]
                    if key in GENERAL_TIPS:
                        row["tip"] = GENERAL_TIPS[key]
                    if not re.fullmatch("[a-z0-9-]{1,32}", key) or not row["ex"] or not row["senses"]:
                        raise ValueError("词条字段不全")
                    digest = images[key]
                    pipe.stdin.write(digest.encode() + b"\n")
                    pipe.stdin.flush()
                    header = pipe.stdout.readline().split()
                    if preview and header[-1] == b"missing":
                        sample = preview / (key+".webp")
                        art = sample.read_bytes() if sample.exists() else b""
                    else:
                        if len(header) != 3 or header[1] != b"blob" or not 0 < int(header[2]) < 500000:
                            raise ValueError("插画缺失或大小异常 " + key)
                        art = pipe.stdout.read(int(header[2]))
                        if pipe.stdout.read(1) != b"\n":
                            raise ValueError("Git 对象读取失败")
                    if art:
                        if blob_id(art) != digest or art[:4] != b"RIFF" or art[8:12] != b"WEBP":
                            raise ValueError("插画校验失败 " + key)
                        count += 1
                        if key == "library":
                            (output / "library.webp").write_bytes(art)
                    # 单次 Range 获得当前词的正文、原始 WebP，避免拉整组图片，也无需 base64 落盘。
                    record = encode(row) + b"\0" + art
                    gloss = " · ".join(s["pos"]+" "+s["zh"] for s in row["senses"])
                    index.append([key, row["w"], gloss, row["cefr"], row["topic"],
                                  levels.get(row["w"].lower(), 0), len(pack), len(record)])
                    pack.extend(record)
                if len(pack) > 8*1024*1024:
                    raise ValueError("图册分片超出上限")
                (output / f"{offset//100}.atlas").write_bytes(pack)
        finally:
            pipe.stdin.close()
    (output / "catalog.json").write_bytes(encode({"version": PIN, "illustrations":count, "rows": index}))
    print(len(index), "词条", count, "插图", sum(x[5]==1 for x in index), "四级核心重合",
          sum(x[5]==2 for x in index), "高中词表重合")
    if preview:
        return
    sync()


def sync():
    # 词页独立发布，复制白名单，避免把 Git 目录、本机临时文件打包进去。
    target = FOLIO / "atlas"
    target.mkdir(exist_ok=True)
    index = json.loads((ATLAS / "catalog.json").read_bytes())
    if index["version"] != PIN or index["illustrations"] != 7298:
        raise ValueError("仅能同步完整图册")
    # 登录页和卡片使用同一份颜色令牌，词页的外观偏好还允许由系统自动选择。
    palette = (ROOT / "public/notebook-palette.css").read_text(encoding="utf-8")
    selector = ":root:is([data-theme=dark], .dark)"
    dark = palette.split(selector + " {", 1)[1].split("}", 1)[0]
    warm_selector = ":root:is([data-look=warm][data-theme=dark], .tingye-workspace.theme-glass.dark)"
    warm_dark = palette.split(warm_selector + " {", 1)[1].split("}", 1)[0]
    palette = palette.replace(selector, ':root[data-appearance="dark"]')
    palette = palette.replace(warm_selector, ':root[data-look="warm"][data-appearance="dark"]')
    palette += ('\n@media(prefers-color-scheme:dark){:root[data-appearance="system"]{' + dark +
                '}:root[data-look="warm"][data-appearance="system"]{' + warm_dark + '}}\n')
    (FOLIO.parent / "templates/notebook-palette.css").write_text(
        "/* 从听页的 notebook-palette.css 同步，修改源文件后运行 build.py --sync。 */\n" + palette, encoding="utf-8")
    for name in ["reader.js", "reader.css", "NOTICE.txt", *(f"{i}.atlas" for i in range(73)), "catalog.json"]:
        shutil.copyfile(ATLAS / name, target / name)


if __name__ == "__main__":
    parser = argparse.ArgumentParser()
    parser.add_argument("repo", type=Path, nargs="?")
    parser.add_argument("--data", type=Path)
    parser.add_argument("--objects", type=Path)
    parser.add_argument("--preview", type=Path, help="只在临时目录验证数据")
    parser.add_argument("--sync", action="store_true")
    args = parser.parse_args()
    if args.sync:
        sync()
    else:
        if not args.repo:
            parser.error("需要提供词光仓库路径")
        build(args.repo, args.data or args.repo/"data/word-atlas.json", args.objects or args.repo, args.preview)
