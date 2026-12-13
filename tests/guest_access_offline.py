"""真实 DeepTutor 登录路由、工作区与访客适配器的隔离回归，不启动模型服务。"""
from concurrent.futures import ThreadPoolExecutor
from contextlib import closing
from pathlib import Path
from tempfile import TemporaryDirectory
from unittest.mock import patch
import argparse
import logging
import os
import secrets
import sqlite3
import sys
import time
import unittest


SITE = Path(__file__).resolve().parents[1]


def _offline(event, args):
    # Windows 的 asyncio 需要回环 socketpair。HTTP 与 WS 测试请求在进程内直接进入 ASGI。
    if event == "socket.connect" and args[1][0] not in ("127.0.0.1", "::1"):
        raise RuntimeError("离线测试禁止外部连接")
    if event == "socket.getaddrinfo" and args[0] not in ("127.0.0.1", "::1", None):
        raise RuntimeError("离线测试禁止 DNS 请求")


def configure_environment(temp: Path, deps: Path | None):
    """先隔离所有读写及外联，再决定测试上游路由还是打包后的真实入口。"""
    os.chdir(temp)
    for k in list(os.environ):
        if k.upper() not in {"PATH","SYSTEMROOT","WINDIR","PROCESSOR_ARCHITECTURE","COMSPEC","PATHEXT","TMP","TEMP"}:
            del os.environ[k]
    os.environ.update(HOME=str(temp), USERPROFILE=str(temp), LOCALAPPDATA=str(temp),
                      APPDATA=str(temp), DEEPTUTOR_HOME=str(temp))
    sys.addaudithook(_offline)
    logging.disable(logging.WARNING)
    sys.path[:0] = [str(SITE/"deploy/study-room"), str(SITE/"upstream/study-room")]
    if deps is not None:
        sys.path.insert(0, str(deps))
    config = temp / "data/user/settings"
    config.mkdir(parents=True)
    (config / "auth.json").write_text('{"enabled":true,"cookie_secure":true}', encoding="utf-8")


def configure(temp: Path, deps: Path | None):
    global policy, auth, app, TestClient, WSDisconnect, owner_password, root
    root = temp
    configure_environment(temp,deps)
    # 工作目录和 HOME 全部隔离之后才允许导入上游代码，避免使用本地凭据或运行时配置。
    from fastapi import FastAPI, Depends, WebSocket
    from fastapi.testclient import TestClient
    from starlette.websockets import WebSocketDisconnect as WSDisconnect
    from deeptutor.api.routers import auth
    from deeptutor.services.workspace.activity import WorkspaceActivityMiddleware
    from deeptutor.services.auth import hash_password
    from deeptutor.multi_user.identity import USERS_FILE, save_user
    from deeptutor.multi_user.context import get_current_user, reset_current_user
    import guest_policy as policy

    if not USERS_FILE.is_relative_to(temp) or not policy.CLOSED.is_relative_to(temp):
        raise RuntimeError("测试库未隔离，停止")
    owner_password = secrets.token_urlsafe(24)
    save_user("test-owner", hash_password(owner_password), role="admin")
    app = FastAPI()
    app.add_middleware(WorkspaceActivityMiddleware)
    app.include_router(auth.router, prefix="/api/auth")

    @app.api_route("/my-data",methods=["GET","POST"])
    async def my_data(token=Depends(auth.require_auth)):
        # 由上游上下文真正决定读写目录，验证同一进程的不同请求不会串用身份。
        user = get_current_user()
        if not user.scope.root.is_relative_to(temp/"data/users") or user.id != token.user_id:
            raise RuntimeError("访客没有进入自己的工作区")
        with closing(sqlite3.connect(user.scope.root / "isolation.sqlite3")) as db, db:
            db.execute("CREATE TABLE IF NOT EXISTS data(owner TEXT PRIMARY KEY)")
            db.execute("INSERT OR IGNORE INTO data VALUES (?)", (user.id,))
            return [row[0] for row in db.execute("SELECT owner FROM data")]

    @app.websocket("/ws/user")
    async def user_socket(socket: WebSocket):
        scope = await auth.ws_require_auth(socket)
        if scope is auth.ws_auth_failed:
            return
        try:
            await socket.accept()
            while True:
                await socket.receive_text()
                await socket.send_text(get_current_user().id)
        except WSDisconnect:
            pass
        finally:
            reset_current_user(scope)

    policy.install_guest(app)


def client():
    return TestClient(app, base_url=policy.ORIGIN,
                      headers={"origin":policy.ORIGIN, "sec-fetch-site":"same-origin"})


class GuestTest(unittest.TestCase):
    def obtain(self, browser):
        self.assertEqual(browser.post(policy.PATH).status_code,204)
        status = browser.get(policy.STATUS)
        self.assertEqual(status.status_code,200)
        self.assertEqual(status.headers["cache-control"],"private, no-store")
        user = status.json()
        self.assertTrue(user["authenticated"])
        self.assertFalse(user["is_admin"])
        self.assertEqual(user["role"],"user")
        return user["user_id"]

    def test_wrong_startup_mode_is_closed(self):
        for key, value in (("AUTH_ENABLED",False), ("AUTH_COOKIE_SECURE",False),
                           ("AUTH_SECRET",""), ("POCKETBASE_ENABLED",True)):
            with patch.object(policy,key,value), self.assertRaises(policy.HTTPException):
                policy.install_guest(app)

    def test_entry_headers_and_no_remote_bootstrap(self):
        with client() as c:
            first, second = c.get(policy.PATH), c.get(policy.PATH)
            self.assertIn("正在打开研习室",first.text)
            self.assertIn("暂时没有足够空间创建访客工作区",first.text)
            self.assertIn('aria-describedby="status"',first.text)
            self.assertNotEqual(first.headers["content-security-policy"],second.headers["content-security-policy"])
            self.assertIn("no-store",first.headers["cache-control"])
            self.assertFalse(c.get(policy.STATUS).json()["authenticated"])
            self.assertEqual(c.post("/api/auth/register",json={}).status_code,403)
            self.assertEqual(c.post(policy.PATH,headers={"origin":"https://other.invalid"}).status_code,403)
            self.assertEqual(c.post(policy.PATH,headers={"sec-fetch-site":"cross-site"}).status_code,403)
            self.assertFalse(c.cookies)
            initial = c.post(policy.PATH)
            headers = initial.headers.get_list("set-cookie")
            self.assertEqual(len(headers),2)
            for item in headers:
                self.assertTrue(all(field in item for field in ("Secure","HttpOnly","Path=/","SameSite=lax")))
                self.assertNotIn("Domain=",item)

    def test_separate_workspaces_and_resume_without_login(self):
        with client() as a, client() as b:
            x, y = self.obtain(a), self.obtain(b)
            self.assertNotEqual(x,y)
            for c, owner in [(a,x),(b,y),(a,x)]:
                self.assertEqual(c.get("/my-data").json(),[owner])
                self.assertEqual(c.get("/api/auth/users").status_code,403)
                self.assertTrue((root/"data/users"/owner/"isolation.sqlite3").is_file())
            a.cookies.delete(policy.AUTH_COOKIE_NAME)
            self.assertEqual(self.obtain(a),x)
            self.assertEqual(self.obtain(a),x)

    def test_cookie_pair_and_expiration(self):
        with client() as c:
            owner = self.obtain(c)
            old = c.cookies.get(policy.VISITOR_COOKIE)
            c.cookies.delete(policy.VISITOR_COOKIE)
            self.assertEqual(c.get("/my-data").status_code,401)
            self.assertFalse(c.get(policy.STATUS).json()["authenticated"])
            with patch.object(policy.time,"time",return_value=time.time() + policy.VISITOR_AGE + 1):
                self.assertIsNone(policy._restore_visitor(old))
            self.assertNotEqual(self.obtain(c),owner)

    def test_resume_never_provisions_after_logout_or_expiry(self):
        # 模拟 A 页签还在等待认证，B 已退出，旧请求迟到时不能建立另一身份。
        with client() as c:
            resume=policy.PATH+"?resume=1"
            with patch.object(policy,"_new_visitor",side_effect=AssertionError):
                self.assertEqual(c.post(resume).status_code,409)
            first=self.obtain(c)
            c.cookies.delete(policy.AUTH_COOKIE_NAME)
            self.assertEqual(c.post(resume).status_code,204)
            self.assertEqual(c.get(policy.STATUS).json()["user_id"],first)
            old=c.cookies.get(policy.VISITOR_COOKIE)
            self.assertEqual(c.post(policy.LOGOUT).status_code,200)
            with patch.object(policy,"_new_visitor",side_effect=AssertionError):
                self.assertEqual(c.post(resume).status_code,409)
                r=c.post(resume,headers={"cookie":policy.VISITOR_COOKIE+"="+old})
                self.assertEqual(r.status_code,409)
                self.assertFalse(r.headers.get_list("set-cookie"))
            self.assertNotEqual(self.obtain(c),first)
            with patch.object(policy.time,"time",return_value=time.time()+policy.VISITOR_AGE+1):
                self.assertEqual(c.post(resume).status_code,409)

    def test_sign_out_invalidation_survives_cache_reset(self):
        with client() as c:
            user = self.obtain(c)
            saved = c.cookies.get(policy.VISITOR_COOKIE)
            self.assertEqual(c.post(policy.LOGOUT,headers={"origin":"https://other.invalid"}).status_code,403)
            self.assertEqual(self.obtain(c),user)
            self.assertEqual(c.post(policy.LOGOUT).status_code,200)
            self.assertFalse(c.cookies)
            policy._closed.cache_clear()
            self.assertIsNone(policy._restore_visitor(saved))
            self.assertNotEqual(self.obtain(c),user)
            with closing(sqlite3.connect(policy.CLOSED)) as db:
                self.assertEqual(db.execute("PRAGMA quick_check").fetchone()[0],"ok")
                self.assertTrue(db.execute("SELECT count(*) FROM closed").fetchone()[0])

    def test_cannot_serve_or_create_when_revocation_check_fails(self):
        with client() as c:
            user = self.obtain(c)
            with patch.object(policy,"_closed",side_effect=sqlite3.OperationalError("testonly")):
                for response in (c.get("/my-data"),c.post(policy.PATH)):
                    self.assertEqual(response.status_code,503)
                    self.assertNotIn("testonly",response.text)
                    self.assertFalse(response.headers.get_list("set-cookie"))
            self.assertEqual(self.obtain(c),user)

    def test_restored_workspace_contains_only_its_own_rows_and_revocations(self):
        import workspace_backup as recovery
        with client() as first, client() as second:
            users = [self.obtain(first),self.obtain(second)]
            for c in (first,second):
                self.assertEqual(c.get("/my-data").status_code,200)
            _, _, tag = policy._visitor_claim(first.cookies.get(policy.VISITOR_COOKIE))
            self.assertEqual(first.post(policy.LOGOUT).status_code,200)
        key, archive, restored = root/"test.key",root/"test.archive",root/"restored"
        recovery.create_key(key)
        summary = recovery.backup(root/"data",archive,key)
        self.assertEqual(recovery.verify(archive,key,restored),summary)
        for user in users:
            with closing(sqlite3.connect(restored/"data/users"/user/"isolation.sqlite3")) as db:
                self.assertEqual(db.execute("SELECT owner FROM data").fetchall(), [(user,)])
        with closing(sqlite3.connect(restored/policy.CLOSED.relative_to(root))) as db:
            self.assertEqual(db.execute("SELECT count(*) FROM closed WHERE tag=?", (tag,)).fetchone(),(1,))

    def test_standard_login_and_permissions_are_preserved(self):
        with client() as c:
            self.obtain(c)
            login = c.post("/api/auth/login",json={"username":"test-owner","password":owner_password})
            self.assertEqual(login.status_code,200)
            self.assertNotIn(policy.VISITOR_COOKIE,c.cookies)
            self.assertEqual(c.post(policy.PATH).status_code,204)
            self.assertEqual(c.get("/api/auth/users").status_code,200)
            self.assertTrue(c.get(policy.STATUS).json()["is_admin"])
            self.assertEqual(c.post(policy.LOGOUT).status_code,200)
            self.assertFalse(c.cookies)

    def test_guest_cannot_issue_credentials_but_can_receive_member_login(self):
        from deeptutor.services.auth import hash_password
        password=secrets.token_urlsafe(20)
        record=policy.save_user("handoff-member",hash_password(password),role="user",preset="standard")
        self.assertTrue(auth.get_session_handoff_store().db_path.is_relative_to(root))
        route="/api/auth/session-handoff"
        target={"public_origin":"https://classroom.invalid"}
        with client() as guest,client() as account,client() as admin:
            visitor=self.obtain(guest)
            identity={"username":"handoff-member","password":password}
            self.assertEqual(account.post("/api/auth/login",json=identity).status_code,200)
            self.assertEqual(admin.post("/api/auth/login",json={"username":"test-owner","password":owner_password}).status_code,200)
            change={"current_password":password,"new_password":secrets.token_urlsafe(20)}
            self.assertEqual(guest.put("/api/auth/profile/password",json=change).status_code,403)
            self.assertEqual(account.put("/api/auth/profile/password",json=change).status_code,200)
            device={"user_id":record["id"],"device_name":"Classroom","expires_in_days":1,"daily_limit_minutes":15}
            with patch.object(auth,"issue_device_credential") as issue:
                self.assertEqual(guest.post("/api/auth/devices",json={**device,"user_id":visitor}).status_code,403)
                self.assertEqual(account.post("/api/auth/devices",json=device).status_code,403)
                issue.assert_not_called()
                issue.return_value=({**device,"id":"unit-device","expires_at":"tomorrow"},"temporary","temporary")
                self.assertEqual(admin.post("/api/auth/devices",json=device).status_code,201)
                issue.assert_called_once()
            # 仅在临时账户库中模拟已配置私有登录入口。交接码和接收端票据均由上游真实实现产生。
            with patch.object(auth,"PRIVATE_LOGIN_HOSTS",frozenset({"private.invalid"})),\
                 patch.object(auth,"_request_frontend_host",return_value="private.invalid") as host:
                with patch.object(auth,"get_session_handoff_store") as store:
                    self.assertEqual(guest.post(route,json=target).status_code,403)
                    store.assert_not_called()
                created=account.post(route,json=target)
                self.assertEqual(created.status_code,200)
                host.return_value="classroom.invalid"
                exchanged=guest.post(route+"/exchange",json={"code":created.json()["code"]})
                self.assertEqual(exchanged.status_code,200)
                token={"ticket":exchanged.json()["ticket"]}
                self.assertEqual(guest.post(route+"/complete",json=token).status_code,200)
                self.assertEqual(guest.get(policy.STATUS).json()["user_id"],record["id"])
                self.assertNotIn(policy.VISITOR_COOKIE,guest.cookies)
                self.assertEqual(guest.post(route+"/complete",json=token).status_code,400)

    def test_guests_have_independent_operation_budgets(self):
        with client() as a, client() as b, patch.object(policy,"MAX_WRITES_PER_MINUTE",1):
            self.obtain(a)
            self.obtain(b)
            self.assertEqual(a.post("/my-data").status_code,200)
            self.assertEqual(a.post("/my-data").status_code,429)
            self.assertEqual(a.get("/my-data").status_code,200)
            self.assertEqual(b.post("/my-data").status_code,200)
            self.assertEqual(a.post(policy.LOGOUT).status_code,200)

    def test_write_budget_releases_unused_entries(self):
        self.assertTrue(policy._budget("offline-expired"))
        with patch.object(policy.time,"monotonic",return_value=time.monotonic()+61):
            self.assertTrue(policy._budget("offline-active"))
            self.assertNotIn("offline-expired",policy._writes)

    def test_capacity_protects_existing_visitors(self):
        with client() as existing, client() as new:
            user = self.obtain(existing)
            for name, expected in (("MAX_NEW_SESSIONS_PER_MINUTE",429), ("MAX_NEW_SESSIONS_PER_DAY",429),
                                   ("MAX_STORED_GUESTS",503)):
                with patch.object(policy,name,1):
                    self.assertEqual(new.post(policy.PATH).status_code,expected)
                    self.assertFalse(new.cookies)
                    existing.cookies.delete(policy.AUTH_COOKIE_NAME)
                    self.assertEqual(self.obtain(existing),user)

    def test_websocket_is_bound_to_the_session(self):
        with client() as c:
            user = self.obtain(c)
            with c.websocket_connect(policy.ORIGIN.replace("https://","wss://")+"/ws/user") as ws:
                ws.send_text("check")
                self.assertEqual(ws.receive_text(),user)
                c.post(policy.LOGOUT)
                ws.send_text("check")
                with self.assertRaises(WSDisconnect) as closed:
                    ws.receive_text()
                self.assertEqual(closed.exception.code,4001)

    def test_account_switch_revokes_only_the_previous_successful_session(self):
        with client() as c:
            user=self.obtain(c)
            visitor=c.cookies.get(policy.VISITOR_COOKIE)
            login={"username":"test-owner","password":owner_password}
            with c.websocket_connect(policy.ORIGIN.replace("https://","wss://")+"/ws/user") as ws:
                self.assertEqual(c.post("/api/auth/login",json={**login,"password":"not-valid"}).status_code,401)
                with patch.object(policy,"_close_visitor",side_effect=sqlite3.OperationalError):
                    self.assertEqual(c.post("/api/auth/login",json=login).status_code,503)
                self.assertEqual(c.get(policy.STATUS).json()["user_id"],user)
                ws.send_text("verify")
                self.assertEqual(ws.receive_text(),user)
                self.assertEqual(c.post("/api/auth/login",json=login).status_code,200)
                self.assertIsNone(policy._restore_visitor(visitor))
                ws.send_text("verify")
                with self.assertRaises(WSDisconnect) as closed:
                    ws.receive_text()
                self.assertEqual(closed.exception.code,4001)
                self.assertTrue(c.get(policy.STATUS).json()["is_admin"])

    def test_expired_short_token_closes_guest_websocket(self):
        with client() as c:
            user=self.obtain(c)
            with c.websocket_connect(policy.ORIGIN.replace("https://","wss://")+"/ws/user") as ws:
                ws.send_text("verify")
                self.assertEqual(ws.receive_text(),user)
                with patch.object(policy,"decode_token",return_value=None):
                    ws.send_text("verify")
                    with self.assertRaises(WSDisconnect) as closed:
                        ws.receive_text()
                    self.assertEqual(closed.exception.code,4001)

    def test_parallel_first_visits_keep_distinct_owners(self):
        def visit(_):
            with client() as c:
                user = self.obtain(c)
                self.assertEqual(c.get("/my-data").json(),[user])
                return user
        with ThreadPoolExecutor(max_workers=4) as pool:
            self.assertEqual(len(set(pool.map(visit,range(8)))),8)


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--deps",type=Path,help="可选，独立安装的测试依赖目录")
    args = parser.parse_args()
    previous = Path.cwd()
    with TemporaryDirectory(prefix="tingye-offline-") as runtime:
        try:
            configure(Path(runtime).resolve(),args.deps.resolve() if args.deps else None)
            result = unittest.main(argv=[sys.argv[0],"-v"],exit=False).result
        finally:
            os.chdir(previous)
    sys.exit(0 if result.wasSuccessful() else 1)
