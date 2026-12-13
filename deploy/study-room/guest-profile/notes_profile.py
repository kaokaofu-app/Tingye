"""可选的独立访客后端。仅适用于新建实例，不能用于升级或切换已有工作区。"""

import argparse
from importlib import metadata, util
import json
import os
from pathlib import Path
import re
import runpy
import sys

ADAPTER = Path(__file__).resolve().parents[1]
PACKAGES = {"deeptutor", "deeptutor-server", "deeptutor-notebook", "deeptutor-calendar"}
MODULES = {"core", "server", "notebook", "calendar"}
VERSION = "1.7.5"
MARKER = ".tingye-notes-v1"
API_PORT = 18847
WEB_PORT = 18846
INDEXES = ("/api/mastery-paths/topics/index", "/api/reading/workspaces/index")


def verify_packages(installed, find_spec=util.find_spec):
    """按发行物和可导入模块双重核对，避免把装了完整版的环境误作精简包。"""
    found = set()
    for name, version in installed:
        name = re.sub(r"[-_.]+", "-", name).lower()
        if name.startswith("deeptutor"):
            if name not in PACKAGES or version != VERSION or name in found:
                raise ValueError("DeepTutor 版本、模块或安装位置冲突，请使用专用环境。")
            found.add(name)
        if name.startswith(("pymupdf", "mupdf")) or name == "fitz":
            raise ValueError("检测到访客包范围外的 PDF 引擎。")
    if found != PACKAGES or any(find_spec(n) for n in ("pymupdf", "fitz", "pymupdf4llm", "mupdf")):
        raise ValueError("请核对访客模块清单及导入路径。")


def _origin(value):
    # Cookie 按主机隔离。再开一个路径或端口不能隔离原有同学的身份。
    match = re.fullmatch(r"https://([a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?)\.kaokaofu\.top", value)
    if not match:
        raise ValueError("请提供独立的 HTTPS 同站子域，不带路径、凭据或端口。")
    if match[1] in {"study", "listen", "words", "www"} or match[1].startswith("xn--"):
        raise ValueError("新实例不能使用现有站点的域名或国际化域名。")
    return value


def _private(root):
    if not root.is_absolute() or root != root.resolve():
        raise ValueError("请指定直接指向独立存储的绝对路径。")
    if os.name == "posix" and root.exists():
        info = root.stat()
        if info.st_uid != os.getuid() or info.st_mode & 0o077:
            raise ValueError("存储目录必须由运行账号独占，权限为 0700。")


def prepare(root, origin):
    """先写入全新的配置，最后写标记。绝不接管旧环境或恢复目录。"""
    origin = _origin(origin)
    _private(root)
    root.mkdir(mode=0o700, exist_ok=False)
    settings = root / "runtime/data/user/settings"
    settings.mkdir(parents=True)
    values = {
        "auth": {"enabled": True, "cookie_secure": True},
        "system": {"backend_port": API_PORT, "frontend_port": WEB_PORT,
                   "cors_origins": [origin], "sandbox_allow_subprocess": False},
        "interface": {"language": "zh", "response_language": "zh"},
    }
    for name, obj in values.items():
        (settings / f"{name}.json").write_text(json.dumps(obj), encoding="utf8")
    (root / MARKER).write_text(origin, encoding="utf8")


def _read(path):
    if path != path.resolve() or not path.is_file() or path.stat().st_nlink != 1:
        raise ValueError("访客配置缺失或不是独立文件。")
    return path.read_text(encoding="utf8")


def verify_home(root):
    _private(root)
    origin = _origin(_read(root / MARKER))
    settings = root / "runtime/data/user/settings"
    auth = json.loads(_read(settings / "auth.json"))
    system = json.loads(_read(settings / "system.json"))
    if (auth.get("enabled") is not True or auth.get("cookie_secure") is not True or
            system.get("sandbox_allow_subprocess") is not False or system.get("cors_origins") != [origin]):
        raise ValueError("请检查登录、Cookie、子进程和跨域配置。")
    return origin


def verify_runtime(root):
    if not sys.flags.isolated:
        raise RuntimeError("请用专用解释器和 -I 启动。")
    if "deeptutor" in sys.modules:
        raise RuntimeError("请在全新进程中启动，不能热切换工作区。")
    verify_packages((d.name, d.version) for d in metadata.distributions())
    if os.getenv("DEEPTUTOR_HOME") and Path(os.environ["DEEPTUTOR_HOME"]) != root / "runtime":
        raise ValueError("检测到其他工作区，已中止启动。")


def configure(root):
    verify_runtime(root)
    origin = verify_home(root)
    runtime = root / "runtime"
    os.chdir(runtime)
    os.environ.update(DEEPTUTOR_HOME=str(runtime), TINGYE_STUDY_ORIGIN=origin, CORS_ORIGINS=origin,
                      DISABLE_TELEMETRY="1", PYTHON_DOTENV_DISABLED="1")
    sys.path.insert(0, str(ADAPTER))
    from deeptutor.modules.catalog import manifests, module_enabled, source_checkout

    if source_checkout() or {name for name in manifests() if module_enabled(name)} != MODULES:
        raise RuntimeError("必须从指定的四个官方轮包启动，不能使用源码检出或扩展模块。")
    from deeptutor.multi_user.identity import USERS_FILE

    if not USERS_FILE.resolve().is_relative_to(runtime):
        raise RuntimeError("身份存储不在独立访客目录。")
    return origin


def bootstrap(root):
    """复用现有首位管理员校验。仅在本机进程内直接连接应用，不开放注册端口。"""
    if os.path.lexists(root / "owner-login.json"):
        raise ValueError("禁止复用旧管理员凭据。")
    origin = configure(root)
    from deeptutor.api.main import app
    from fastapi.testclient import TestClient

    provision = runpy.run_path(str(ADAPTER / "provision-owner.py"))["provision"]
    with TestClient(app, base_url=origin + "/api/auth") as local:
        provision(root, local)


def create_app(root):
    configure(root)
    from fastapi import Depends, Response
    from deeptutor.api.routers.auth import require_learning_surface
    from guest_access import app
    import guest_policy as policy

    accounts = policy._accounts(policy._version(policy.USERS_FILE))
    if not any(r.role == "admin" and not r.guest and not r.disabled for r in accounts.values()):
        raise RuntimeError("独立管理员未就绪，禁止开放访客访问。")

    # 同一个 Next 导航会预取这两个扩展索引。保留访问权限检查，并明确表示扩展未安装。
    def unavailable():
        return Response(status_code=204, headers={"Cache-Control": "private, no-store",
                                                 "X-Tingye-Feature": "not-installed"})

    for path in INDEXES:
        if any(getattr(route, "path", None) == path for route in app.routes):
            raise RuntimeError("索引已有正式处理器，禁止覆盖。")
        app.add_api_route(path, unavailable, methods=["GET"], status_code=204, include_in_schema=False,
                          dependencies=[Depends(require_learning_surface)])
    return app


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("command", choices=("init", "serve"))
    parser.add_argument("directory", type=Path)
    parser.add_argument("--origin", help="新建实例独占的 HTTPS 来源")
    args = parser.parse_args()
    if args.command == "init":
        if not args.origin:
            parser.error("新建实例时必须传入 --origin")
        verify_runtime(args.directory)
        prepare(args.directory, args.origin)
        bootstrap(args.directory)
        print("管理员已预置。请在私有目录单独保管 owner-login.json。")
        return
    if args.origin:
        parser.error("已初始化实例不能更改来源")
    app = create_app(args.directory)
    import uvicorn

    uvicorn.run(app, host="127.0.0.1", port=API_PORT, workers=1, access_log=False,
                proxy_headers=False, ws_max_size=41943040, timeout_keep_alive=65)


if __name__ == "__main__":
    main()
