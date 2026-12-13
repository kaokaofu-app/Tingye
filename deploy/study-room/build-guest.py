"""打包本地化的研习室 Web 与访客入口，Linux 端使用发行版自带的依赖。"""

import argparse
import hashlib
from io import BytesIO
import os
from pathlib import Path
import stat
import sys
import tarfile
from tempfile import TemporaryDirectory

sys.path.insert(0,str(Path(__file__).resolve().parent))
import collect_licenses

# 锁定当前上游版本的构建产物。工作区、运维工具、签名文件和加密备份都不属于商品包。
ADAPTER = ("guest_access.py", "guest_policy.py", "guest_limits.py", "guest-entry.html")
DEPENDENCIES = "public/legal/DEPENDENCIES.txt"
MEDIA = {
    ".woff", ".woff2", ".ttf",
    ".jpg", ".jpeg", ".webp", ".png", ".ico", ".svg", ".gif", ".avif",
}
EXTRA_FILES = {
    ".next/BUILD_ID", "public/legal/THIRD_PARTY_NOTICES.md", "public/legal/tingye.txt", DEPENDENCIES,
    "public/provider-icons/sources.json", "public/provider-icons/llama-BRAND-USAGE.txt",
    "public/knowledge-engine-icons/README.md", "public/agent-icons/README.md",
    "public/tingye-embedded.js", "public/legal/LICENSE", "public/pdfjs/cmaps/LICENSE",
    "public/provider-icons/LICENSE.llama-brand", "public/provider-icons/LICENSE.lobehub",
}


def _release_asset(path: Path) -> bool:
    if any(part.lower() in {"runtime","data","system","backups","uploads"} or part.startswith(".")
           for part in path.parts[1:]):
        return False
    if path.as_posix() in EXTRA_FILES:
        return True
    if path.parts[0] == "public":
        if path.parts[1] == "pdfjs":
            return path.suffix in {".bcmap",".js",".wasm"} or (
                path.name.startswith("LICENSE_") and not path.suffix
            )
        return path.suffix.lower() in MEDIA and (len(path.parts) == 2 or path.parts[1] in {
            "agent-icons","brand","knowledge-engine-icons","partners","provider-icons",
        })
    if path.parts[1] in {"server","static"} and path.suffix.lower() in (
        MEDIA | {".js", ".mjs", ".rsc", ".meta", ".wasm", ".html", ".css"}
    ):
        return True
    # 服务端生成的 JSON 只收框架清单，不接收其他用户设置文件。
    return path.name.endswith(("-manifest.json",".nft.json")) or path.name in {
        "package.json", "required-server-files.json", "functions-config-manifest.json",
        "prefetch-hints.json", "preview-props.json",
    }


def _asset(path: Path) -> bool:
    # 仅允许构建生成的常规文件。不能把环境配置、链接指向的其他目录或非静态设备打进发布包。
    info = path.lstat()
    if getattr(path,"is_junction",lambda: False)() or getattr(info,"st_file_attributes",0) & stat.FILE_ATTRIBUTE_REPARSE_POINT:
        raise ValueError("研习室发布目录包含链接，请先核对构建产物。")
    if stat.S_ISDIR(info.st_mode):
        return False
    if not stat.S_ISREG(info.st_mode) or info.st_nlink != 1:
        raise ValueError("研习室发布目录包含链接或特殊文件。")
    name = path.name.lower()
    if name.startswith(".env") or name.endswith((".pem",".key",".p12",".pfx",".sqlite",".sqlite3")):
        raise ValueError("研习室发布目录存在不应出现在构建物中的配置或凭据。")
    return True


def _assets(source: Path, path: Path):
    if _asset(path):
        raise ValueError("缺少研习室构建目录。")
    for item in sorted(path.iterdir()):
        # 本地试运行后 Next 会在服务端额外写出路由缓存，里面可能包含特定请求的预渲染结果。
        # 在遍历前整目录跳过，既不读缓存也不依赖其生命周期。
        if item.name in {"node_modules","cache","route-cache","fetch-cache","incremental-cache"}:
            continue
        if _asset(item):
            relative = item.relative_to(source)
            if not _release_asset(relative):
                raise ValueError("存在未确认的静态资源。请检查是否混入工作区、备份、日志或密钥。")
            yield item, relative.as_posix()
        else:
            yield from _assets(source,item)


def build(web: Path, output: Path):
    source = web / ".next" / "standalone"
    adapter = Path(__file__).resolve().parent
    if _asset(web/".next") or _asset(source) or output.resolve().is_relative_to(source.resolve()):
        raise ValueError("请选择正确的研习室构建目录，输出须保存在构建目录之外。")
    if os.path.lexists(output):
        raise FileExistsError("发布包已存在，请指定新的名称。")
    items = [(source / name, name) for name in ("server.js","package.json")]
    for directory in (".next","public"):
        items.extend(_assets(source,source/directory))
    for name in ADAPTER:
        items.append((adapter / name, "adapter/" + name))
    for name in ("server.js", "package.json", ".next/BUILD_ID", ".next/required-server-files.json",
                 "public/legal/LICENSE", "public/legal/THIRD_PARTY_NOTICES.md", "public/legal/tingye.txt", DEPENDENCIES):
        if not any(key == name and path.stat().st_size for path,key in items):
            raise ValueError(f"请先构建研习室前端，缺少 {name}")
    for name in (".next/static/",".next/server/"):
        if not any(key.startswith(name) for _,key in items):
            raise ValueError(f"缺少 {name} 下的前端资源，请在上游 web 目录执行 npm run build。")
    # 运行依赖或素材发生变化后，旧声明即使非空也不能继续用于交付。
    notice = collect_licenses.materials(web).encode("utf-8")
    bundled = source/DEPENDENCIES
    if not notice or bundled.stat().st_size != len(notice) or bundled.read_bytes() != notice:
        raise ValueError("依赖声明与本次安装不一致，请重新执行 collect_licenses.py 并重新构建。")
    # 写满磁盘、构建被打断或缺文件时，不留下可被误认成完整发布包的最终文件。
    with TemporaryDirectory(dir=output.parent) as stage:
        packet = Path(stage) / "guest.tgz"
        with tarfile.open(packet,mode="x:gz",compresslevel=6) as archive:
            for item,name in items:
                if not _asset(item):
                    raise ValueError("发布产物发生变化，请重新构建。")
                if name == DEPENDENCIES:
                    info = tarfile.TarInfo(name)
                    info.size = len(notice)
                    archive.addfile(info,BytesIO(notice))
                else:
                    archive.add(item,name,recursive=False)
        with packet.open("rb") as file:
            digest = hashlib.file_digest(file,"sha256").hexdigest()
        # Windows 的 rename 原生拒绝覆盖已有路径，受限账户也无需创建硬链接的权限。
        if os.name == "nt":
            packet.rename(output)
        else:
            os.link(packet,output)
        print(digest)


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("web", type=Path)
    parser.add_argument("output", type=Path)
    args = parser.parse_args()
    build(args.web.resolve(), args.output.absolute())
