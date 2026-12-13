"""只读核对本次 Windows QA 的 97 个 PyPI 轮包，保留随包许可和缺失的上游原文。"""

import argparse
from email import message_from_bytes
import hashlib
from io import BytesIO
from pathlib import Path, PurePosixPath
import re
from zipfile import ZipFile

HERE = Path(__file__).resolve().parent
UPSTREAM = HERE.parents[2] / "upstream/study-room"
LOCK = HERE / "windows-py312.txt"
SOURCES = {
    "DeepTutor 1.7.5": (UPSTREAM / "LICENSE", "cd2f54e1e5066644023203dcbd956776a9f4ef6eb8b6225afe1ffa2d380fede4"),
    "DeepTutor 1.7.5 notices": (UPSTREAM / "THIRD_PARTY_NOTICES.md", "d59dc01b43d1916db9418bc1ebcc213a4859047dc07e2766c4234391f9db033c"),
    "pocketbase 0.17.3": (HERE / "licenses/pocketbase-0.17.3-MIT.txt", "6c3e43bc191a20bd0c947e202f1c776963ae92ab8749dc3c7967041060ea8ecb"),
    "primp 2.0.2": (HERE / "licenses/primp-2.0.2-MIT.txt", "64f0fdb426abd21f75b48e2ff93b9976b8c374bab3538af33d3c6d3f7c7efae7"),
    "pyte 0.8.2 (GPL text incorporated by LGPLv3)": (HERE / "licenses/GPL-3.0.txt", "fb981668c18a279e285fc4d83fba1e836cc84dd4daa73c9697d3cfd2d8aca6e0"),
    "certifi 2026.11.20 (MPL)": (HERE / "licenses/MPL-2.0.txt", "66a3107d5ad6a058aab753eaac2047ccb2ed0e39465dd0fe5844da3e300d5172"),
}
SUPPLEMENTED = {"deeptutor", "deeptutor-calendar", "deeptutor-notebook", "deeptutor-server", "pocketbase", "primp"}
NOTICE = re.compile(r"(licen[cs]e|copyright|copying|notice|authors|third.party|attributions)", re.I)


def _file(path):
    if (path.absolute() != path.resolve() or not path.is_file() or path.stat().st_nlink != 1
            or path.stat().st_size > 64 * 1024 * 1024):
        raise ValueError("未接受链接、非常规文件或超限文件。")
    return path.read_bytes()


def locked():
    expected = {}
    for row in _file(LOCK).decode("utf8").splitlines():
        if row.startswith("#"):
            continue
        match = re.fullmatch(r"([\w.-]+)==([\w.+-]+) --hash=sha256:([a-f0-9]{64})", row, re.ASCII)
        if not match or match[3] in expected:
            raise ValueError("QA 锁格式错误或包含重复摘要。")
        expected[match[3]] = (match[1], match[2])
    if len(expected) != 97 or len({v[0].lower() for v in expected.values()}) != 97:
        raise ValueError("QA 依赖数量与版本基线不一致。")
    return expected


def sections(data, expected):
    # 先验摘要再打开压缩包。绝不解压到磁盘、执行轮包代码或收集安装目录里的配置文件。
    digest = hashlib.sha256(data).hexdigest()
    if digest not in expected:
        raise ValueError("轮包未锁定、已损坏或重复。")
    name, version = expected.pop(digest)
    text = [f"## {name} {version}\nhttps://pypi.org/project/{name}/{version}/\nSHA-256 {digest}\n"]
    with ZipFile(BytesIO(data)) as archive:
        names = sorted(archive.namelist())
        metadata, = [n for n in names if n.endswith(".dist-info/METADATA")]
        info = message_from_bytes(archive.read(metadata))
        if (info["Name"], info["Version"]) != (name, version):
            raise ValueError("轮包名称或版本不一致。")
        seen = set()
        for member in names:
            path = PurePosixPath(member)
            if member.endswith("/") or not (NOTICE.match(path.name) or ".dist-info/licenses/" in member):
                continue
            value = archive.read(member).decode("utf8").replace("\r\n", "\n")
            if value not in seen:
                text.append(f"--- {member} ---\n{value}")
                seen.add(value)
    if not seen:
        if name not in SUPPLEMENTED:
            raise ValueError(f"{name} 没有可核对的随包声明。")
        text.append("See the supplementary upstream notices below.")
    return "\n".join(text)


def materials(wheelhouse):
    text = ["Listening Desk / guest backend / Python 3.12 Windows x64 QA\n"
            "97 pinned wheels. Other platforms, frontend assets and deployment tools are outside this inventory."]
    expected = locked()
    if wheelhouse.absolute() != wheelhouse.resolve() or not wheelhouse.is_dir():
        raise ValueError("请使用专用的轮包目录。")
    for path in sorted(wheelhouse.iterdir(), key=lambda p: p.name.lower()):
        if path.suffix != ".whl":
            raise ValueError("目录中只允许锁定的轮包。")
        text.append(sections(_file(path), expected))
    if expected:
        raise ValueError(f"缺少 {len(expected)} 个轮包，未生成不完整清单。")
    text.append("# Supplementary upstream notices")
    for title, (path, digest) in SOURCES.items():
        data = _file(path).replace(b"\r\n", b"\n")
        if hashlib.sha256(data).hexdigest() != digest:
            raise ValueError("上游声明与已复核内容不一致。")
        text.append(f"## {title}\n\n" + data.decode("utf8"))
    return "\n\n".join(text)


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("wheels", type=Path)
    parser.add_argument("output", type=Path)
    args = parser.parse_args()
    notices = materials(args.wheels).encode("utf8")
    with args.output.open("xb") as out:
        out.write(notices)
    print("97 个轮包已核对。SHA-256", hashlib.sha256(notices).hexdigest())
