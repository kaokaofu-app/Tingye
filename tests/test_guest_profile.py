"""默认运行离线结构测试。使用 --runtime <仅装访客依赖的目录> 加跑真实双访客流程。"""

from importlib.util import module_from_spec, spec_from_file_location
import hashlib
import json
import logging
import os
from pathlib import Path
import subprocess
import sys
from tempfile import TemporaryDirectory
import unittest
from unittest.mock import patch

HERE = Path(__file__).resolve()
SPEC = spec_from_file_location("notes_profile", HERE.parents[1] / "deploy/study-room/guest-profile/notes_profile.py")
profile = module_from_spec(SPEC)
SPEC.loader.exec_module(profile)
NOTICE_SPEC = spec_from_file_location("backend_notices", Path(SPEC.origin).with_name("collect_notices.py"))
notices = module_from_spec(NOTICE_SPEC)
NOTICE_SPEC.loader.exec_module(notices)
ORIGIN = "https://notes-qa.kaokaofu.top"
RUNTIME = None
WHEELS = None


class ProfileTest(unittest.TestCase):
    def setUp(self):
        self.tmp = TemporaryDirectory()
        self.addCleanup(self.tmp.cleanup)
        self.home = Path(self.tmp.name).resolve() / "private"
        self.packages = [(name, "1.7.5") for name in profile.PACKAGES]

    def test_supported(self):
        profile.verify_packages(self.packages + [("fastapi", "0.168.0")], lambda name: None)
        profile.prepare(self.home, ORIGIN)
        self.assertEqual(profile.verify_home(self.home), ORIGIN)
        self.assertFalse((self.home / "owner-login.json").exists())

    def test_missing_duplicate_or_forbidden_package(self):
        cases = [self.packages[:-1], self.packages + self.packages,
                 [(k, "1.7.6") for k, _ in self.packages]]
        for name in ("deeptutor-parsing", "DeepTutor_Web", "PyMuPDF", "PyMuPDFb", "fitz", "mupdf"):
            cases.append(self.packages + [(name, "1.7.5")])
        for items in cases:
            with self.subTest(items=items), self.assertRaises(ValueError):
                profile.verify_packages(items, lambda name: None)
        for module in ("fitz", "pymupdf", "pymupdf4llm", "mupdf"):
            with self.subTest(module=module), self.assertRaises(ValueError):
                profile.verify_packages(self.packages, lambda name: name == module)

    def test_no_existing_home_or_credential(self):
        self.home.mkdir(mode=0o700)
        marker = self.home / "owner-login.json"
        marker.write_text("preserve", encoding="utf8")
        with self.assertRaises(FileExistsError):
            profile.prepare(self.home, ORIGIN)
        with self.assertRaises(ValueError):
            profile.bootstrap(self.home)
        with self.assertRaises(ValueError):
            profile.verify_home(self.home)
        self.assertEqual(marker.read_text(encoding="utf8"), "preserve")
        self.assertEqual(list(self.home.iterdir()), [marker])

    def test_rejects_invalid_and_shared_hosts_before_writing(self):
        for host in ("http://notes.kaokaofu.top", "https://name@notes.kaokaofu.top",
                     "https://notes.example.test", "https://sub.notes.kaokaofu.top",
                     "https://www.kaokaofu.top", "https://xn--code.kaokaofu.top",
                     "https://-name.kaokaofu.top", "https://notes-.kaokaofu.top",
                     "https://" + "x" * 64 + ".kaokaofu.top",
                     "https://study.kaokaofu.top", "https://listen.kaokaofu.top",
                     "https://words.kaokaofu.top", ORIGIN + ":8443", ORIGIN + "/v2"):
            with self.subTest(host=host), self.assertRaises(ValueError):
                profile.prepare(self.home, host)
            self.assertFalse(self.home.exists())

    def test_wrong_cookie_subprocess_and_cors(self):
        profile.prepare(self.home, ORIGIN)
        for kind, key, value in (("auth", "enabled", False), ("auth", "cookie_secure", False),
                                 ("system", "sandbox_allow_subprocess", True), ("system", "cors_origins", ["*"])):
            path = self.home / "runtime/data/user/settings" / (kind + ".json")
            text = path.read_text(encoding="utf8")
            path.write_text(json.dumps({**json.loads(text), key: value}), encoding="utf8")
            with self.subTest(key=key), self.assertRaises(ValueError):
                profile.verify_home(self.home)
            path.write_text(text, encoding="utf8")

    def test_rejects_linked_marker(self):
        profile.prepare(self.home, ORIGIN)
        try:
            os.link(self.home / profile.MARKER, self.home.parent / "linked")
        except OSError:
            self.skipTest("此文件系统不支持硬链接")
        with self.assertRaises(ValueError):
            profile.verify_home(self.home)

    def test_license_sources_and_pin_count(self):
        expected = notices.locked()
        self.assertEqual(len(expected), 97)
        profile.verify_packages(expected.values(), lambda name: None)
        for path, digest in notices.SOURCES.values():
            data = path.read_bytes().replace(b"\r\n", b"\n")
            self.assertEqual(hashlib.sha256(data).hexdigest(), digest)

    def test_incomplete_or_untrusted_wheels_fail(self):
        self.home.mkdir()
        with self.assertRaises(ValueError):
            notices.materials(self.home)
        (self.home / "unrelated.txt").write_text("private", encoding="utf8")
        with self.assertRaises(ValueError):
            notices.materials(self.home)
        with self.assertRaisesRegex(ValueError, "未锁定"):
            notices.sections(b"not a pinned wheel", notices.locked())

    def test_verified_wheels(self):
        if WHEELS is None:
            self.skipTest("需指定 --wheels 单独存放 97 个 Windows 轮包的目录")
        data = notices.materials(WHEELS)
        self.assertEqual(data.count("\nSHA-256 "), 97)
        self.assertIn("Copyright (c) 2023 vaphes", data)
        self.assertIn("Copyright (c) 2024 deedy5", data)
        self.assertIn("GNU LESSER GENERAL PUBLIC LICENSE", data)
        self.assertIn("Mozilla Public License Version 2.0", data)
        self.assertIn("DeepTutor 1.7.5 notices", data)
        for marker in ("C:\\Users\\", "D:\\Projects\\", "/Users/", "/home/", "PRIVATE KEY-----"):
            self.assertFalse(marker in data, "清单不应包含个人路径或私钥")

    def test_installed_runtime(self):
        if RUNTIME is None:
            self.skipTest("需指定 --runtime 单独安装的轮包目录")
        # 环境、身份与磁盘全部隔离。子进程使用 -S，禁止意外借用全局包或自动执行 .pth。
        env = {k: v for k, v in os.environ.items() if k.upper() in {
            "PATH", "PATHEXT", "SYSTEMROOT", "WINDIR", "COMSPEC", "PROCESSOR_ARCHITECTURE", "LANG"}}
        env.update({k: str(self.home.parent) for k in (
            "HOME", "USERPROFILE", "APPDATA", "LOCALAPPDATA", "TMP", "TEMP", "TMPDIR")})
        for step in ("init", "check"):
            subprocess.run([sys.executable, "-I", "-B", "-S", "-X", "utf8", str(HERE),
                            "--offline", step, str(RUNTIME)], cwd=self.home.parent,
                           check=True, env=env, timeout=90)


def offline(step, runtime):
    """单独进程内嵌真实 ASGI 入口，生命周期、身份存储、笔记、日历与任务板均用官方实现。"""
    attempted = []

    def block_external(name, args):
        # Windows 的 asyncio 用回环套接字对唤醒自身。只给标准库的这一次内部连接放行。
        if (os.name == "nt" and name == "socket.connect" and args[1][0] in ("127.0.0.1", "::1")
                and sys._getframe(1).f_code.co_name == "_fallback_socketpair"):
            return
        if name in {"socket.connect", "socket.getaddrinfo", "subprocess.Popen", "os.system", "os.spawn"}:
            attempted.append(name)
            raise RuntimeError("仅限本地进程内测试")

    sys.addaudithook(block_external)
    logging.disable(logging.WARNING)
    sys.path.insert(0, str(runtime))
    home = Path.cwd() / "private"
    case = unittest.TestCase()
    if step == "init":
        profile.prepare(home, ORIGIN)
        profile.bootstrap(home)
        case.assertTrue((home / "owner-login.json").is_file())
    elif step == "check":
        app = profile.create_app(home)
        from fastapi.testclient import TestClient
        from deeptutor.api.routers import notebook
        import guest_policy as policy

        case.assertTrue(policy.CLOSED.resolve().is_relative_to(home))

        def client():
            return TestClient(app, base_url=ORIGIN, headers={"origin": ORIGIN, "sec-fetch-site": "same-origin"})

        with patch.object(notebook, "NotebookSummarizeAgent", side_effect=AssertionError("禁止推理")), client() as a:
            b = client()
            try:
                exercise(case, a, b, policy)
            finally:
                b.close()
    else:
        raise ValueError("无效阶段")
    case.assertEqual(attempted, [])


def exercise(case, a, b, policy):
    case.assertEqual(a.get("/health/ready").json()["status"], "ready")
    case.assertEqual(a.post("/api/auth/register", json={}).status_code, 403)
    case.assertEqual(a.post(policy.PATH + "?resume=1").status_code, 409)
    for path in profile.INDEXES:
        case.assertEqual(a.get(path).status_code, 401)
    for client in (a, b):
        case.assertEqual(client.post(policy.PATH).status_code, 204)
        session = client.get(policy.STATUS).json()
        case.assertTrue(session["authenticated"] and not session["is_admin"])
        client.headers["X-Tingye-Principal"] = session["user_id"]
    for path in profile.INDEXES:
        response = a.get(path)
        case.assertEqual(response.status_code, 204)
        case.assertEqual(response.content, b"")
        case.assertEqual(response.headers["x-tingye-feature"], "not-installed")
        case.assertIn("no-store", response.headers["cache-control"])
        case.assertIn(a.post(path, json={}).status_code, {404, 405})

    book = a.post(policy.NOTES, json={"name": "听力复盘", "icon": "book", "color": "#34786e"})
    book_id = book.json()["notebook"]["id"]
    note = dict(notebook_ids=[book_id], record_type="question", title="第 1 题", summary="连读",
                user_query="Where?", output="重听句首", metadata={"origin": "tingye-review"})
    case.assertTrue(a.post(policy.NOTE_ADD, json=note).json()["success"])
    # 短会话过期时仍能恢复原空间。退出后，同一个旧页签的续期不得另建空间。
    a.cookies.delete(policy.AUTH_COOKIE_NAME)
    a.headers.pop("X-Tingye-Principal")
    case.assertEqual(a.post(policy.PATH + "?resume=1").status_code, 204)
    a.headers["X-Tingye-Principal"] = a.get(policy.STATUS).json()["user_id"]
    case.assertEqual(a.get(policy.NOTES + "/" + book_id).json()["records"][0]["output"], note["output"])
    case.assertEqual(b.get(policy.NOTES + "/" + book_id).status_code, 404)
    case.assertEqual(b.post(policy.NOTE_ADD, json=note).status_code, 409)

    board, events, blocks = "/api/task-board", "/api/calendar/events", "/api/calendar/task-blocks"
    dates = {"start": "2030-01-01T00:00:00Z", "end": "2030-01-02T00:00:00Z", "tz": "UTC"}
    task = a.post(board + "/cards", json={"title": "精听第 1 题", "due_date": "2030-01-01"})
    case.assertEqual(task.status_code, 201)
    card = next(x for x in task.json()["cards"] if x["title"] == "精听第 1 题")
    case.assertIn(card, a.get(board).json()["cards"])
    case.assertNotIn(card["id"], [x["id"] for x in b.get(board).json()["cards"]])
    event = dict(title="错题复盘", start="2030-01-01T08:00:00Z", end="2030-01-01T08:20:00Z",
                 task_id=card["id"], task_workspace_id="")
    case.assertEqual(a.post(events, json=event).status_code, 201)
    case.assertIn(event["title"], a.get(events, params=dates).text)
    case.assertNotIn(event["title"], b.get(events, params=dates).text)
    case.assertEqual(b.post(events, json=event).status_code, 404)
    case.assertEqual(a.get(blocks).json()[card["id"]], 1)
    case.assertNotIn(card["id"], b.get(blocks).json())
    case.assertIn(a.post(policy.LOGOUT).status_code, {200, 204})
    a.headers.pop("X-Tingye-Principal")
    case.assertEqual(a.post(policy.PATH + "?resume=1").status_code, 409)
    for path in (policy.NOTES, board, blocks, *profile.INDEXES):
        case.assertEqual(a.get(path).status_code, 401)


if __name__ == "__main__":
    if len(sys.argv) == 4 and sys.argv[1] == "--offline":
        offline(sys.argv[2], Path(sys.argv[3]))
    else:
        if "--wheels" in sys.argv:
            i = sys.argv.index("--wheels")
            WHEELS = Path(sys.argv[i + 1]).resolve(strict=True)
            del sys.argv[i:i + 2]
        if "--runtime" in sys.argv:
            i = sys.argv.index("--runtime")
            RUNTIME = Path(sys.argv[i + 1]).resolve(strict=True)
            del sys.argv[i:i + 2]
        unittest.main()
