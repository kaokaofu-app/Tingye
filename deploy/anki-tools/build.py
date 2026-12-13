"""生成独立、无网络依赖的 Anki 导出 Worker。也可传入已下载的三个归档离线复建。"""
import argparse
import base64
import hashlib
import io
import json
from pathlib import Path
import subprocess
import tarfile
import urllib.request


HERE = Path(__file__).resolve().parent
VENDOR = HERE.parents[1] / "public" / "vendor"
SOURCES = json.loads((HERE / "sources-lock.json").read_text(encoding="utf-8"))


def source(directory, name):
    url, signature = SOURCES[name]["resolved"], SOURCES[name]["integrity"]
    if directory:
        content = (directory / name).read_bytes()
    else:
        with urllib.request.urlopen(url, timeout=90) as response:
            content = response.read(16 * 1024 * 1024)
    digest, expected = signature.split("-", 1)
    if hashlib.new(digest, content).digest() != base64.b64decode(expected, validate=True):
        raise ValueError(f"{name} 校验失败。请核对上游版本和完整性。")
    return content


def selected(directory, name, *files):
    # 不解包到磁盘，也不安装或执行第三方安装脚本。
    with tarfile.open(fileobj=io.BytesIO(source(directory, name)), mode="r:gz") as archive:
        result = []
        for filename in files:
            member = archive.getmember("package/" + filename)
            if not member.isfile() or member.size > 2 * 1024 * 1024:
                raise ValueError(filename)
            result.append(archive.extractfile(member).read().decode("utf-8"))
        return result


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--archives", type=Path, help="只读取本目录的已校验归档，不访问网络")
    parser.add_argument("--check", action="store_true", help="只比对结果，不改动现有文件")
    args = parser.parse_args()
    sql, sql_license, authors = selected(args.archives, "sql.js-1.17.0.tgz", "dist/sql-asm.js", "LICENSE", "AUTHORS")
    fflate, fflate_license = selected(args.archives, "fflate-0.8.4.tgz", "esm/browser.js", "LICENSE")
    genanki = source(args.archives, "genanki.txt").decode("utf-8")
    licenses = "\n\n".join((
        "sql.js 1.17.0 (sql-asm.js) · https://github.com/sql-js/sql.js",
        sql_license.rstrip(), authors.rstrip(),
        "fflate 0.8.4 (zipSync) · https://github.com/101arrowz/fflate",
        fflate_license.rstrip(),
        "genanki (legacy collection schema reference) · https://github.com/kerrickstaley/genanki",
        genanki.rstrip(),
    )) + "\n"
    worker = subprocess.run(
        ["node", "build.mjs"], cwd=HERE, check=True, stdout=subprocess.PIPE,
        input=json.dumps({"sql.js": sql, "fflate": fflate}).encode("utf-8"),
    ).stdout
    for name, data in (("anki-worker.mjs", worker), ("anki-LICENSE.txt", licenses.encode("utf-8"))):
        target = VENDOR / name
        if args.check:
            if data != target.read_bytes():
                raise ValueError(f"{name} 与可复建版本不同")
        else:
            target.write_bytes(data)
        print(name, len(data), hashlib.sha256(data).hexdigest())


if __name__ == "__main__":
    main()
