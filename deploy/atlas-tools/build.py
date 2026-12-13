"""从固定的词光提交构建同源、按词读取的插画包。只读词表和 Git 对象，不执行上游脚本。"""
import argparse
import hashlib
import json
from pathlib import Path
import re
import subprocess

PIN = "2aac45ea5de6252554d28e40085a88bd5c24c462"
DATA = "080a07202e35f054d34489c4d197974eee97241e"
ROOT = Path(__file__).resolve().parents[2]
ATLAS = ROOT / "public" / "atlas"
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
    # 直接沿用随仓库发布的分级标记，不读取或改动其他应用。
    catalogue=json.loads((ATLAS/"catalog.json").read_text("utf8"))
    levels={row[1].lower():row[5] for row in catalogue["rows"] if row[5]}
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


if __name__ == "__main__":
    parser = argparse.ArgumentParser()
    parser.add_argument("repo", type=Path, nargs="?")
    parser.add_argument("--data", type=Path)
    parser.add_argument("--objects", type=Path)
    parser.add_argument("--preview", type=Path, help="只在临时目录验证数据")
    args = parser.parse_args()
    if not args.repo:
        parser.error("需要提供词光仓库路径")
    build(args.repo, args.data or args.repo/"data/word-atlas.json", args.objects or args.repo, args.preview)
