"""测试实际发布脚本内嵌逻辑，只在临时目录操作。systemd 与 HTTP 由本地替身提供。"""
from contextlib import ExitStack, redirect_stderr, redirect_stdout
from hashlib import sha256
from io import BytesIO, StringIO
from pathlib import Path
from tempfile import TemporaryDirectory
from unittest.mock import patch
import json
import os
import runpy
import sys
import tarfile
import types
import unittest


DEPLOY = Path(__file__).resolve().parents[1] / "deploy/study-room"
SCRIPT = DEPLOY / "activate-guest.sh"
installer = types.ModuleType("guest_release")
# 执行发布包真正使用的代码，不执行 shell，也不进入 CLI，避免测试误触发本机服务。
source = SCRIPT.read_text(encoding="utf8").split("<<'PY'\n",1)[1].rsplit("\nPY",1)[0]
exec(compile(source,str(SCRIPT),"exec"),installer.__dict__)
NOTICE = b"next@16.4.5  |  MIT\n"


def portable_switch(job,target):
    # 无创建目录符号链接权限的 Windows 机器用单文件指针测试相同的切换顺序。
    if target is None:
        job.current.unlink(missing_ok=True)
    else:
        installer.atomic(job.current,target.name.encode())


def portable_previous(job):
    if not job.current.exists():
        return None
    target=job.base/job.current.read_text(encoding="utf8")
    job.validate(target)
    return target


class ReleaseTest(unittest.TestCase):
    def setUp(self):
        ctx=self.ctx=ExitStack()
        self.addCleanup(ctx.close)
        self.base=Path(ctx.enter_context(TemporaryDirectory())).resolve()/"home/tingye-study"
        self.data=self.base/"runtime/data"
        self.marker=self.data/"users/sample/lesson.txt"
        self.marker.parent.mkdir(parents=True)
        self.marker.write_text("本地虚构笔记",encoding="utf8")
        self.modules=self.base/"wheel/node_modules"
        (self.modules/"next").mkdir(parents=True)
        (self.modules/"next/package.json").write_text('{"version":"16.4.5"}',encoding="utf8")
        self.enabled=False
        self.break_web=False
        self.calls=[]
        ctx.enter_context(patch.object(installer,"ctl",self.control))
        ctx.enter_context(patch.object(installer,"request",self.answer))
        ctx.enter_context(patch.object(installer.time,"sleep",return_value=None))
        ctx.enter_context(redirect_stdout(StringIO()))
        ctx.enter_context(redirect_stderr(StringIO()))
        if os.name=="nt":
            # Linux 上测试真实目录链接，Windows 的链接替换语义与 Linux 不同。
            ctx.enter_context(patch.object(installer,"link_modules",lambda path,mods: (path/"node_modules").mkdir()))
            ctx.enter_context(patch.object(installer.Release,"switch",portable_switch))
            ctx.enter_context(patch.object(installer.Release,"previous",portable_previous))

    def tearDown(self):
        self.assertEqual(self.marker.read_text(encoding="utf8"),"本地虚构笔记")

    def control(self,action,*args,required=True):
        self.calls.append((action,*args))
        if action=="is-enabled":
            return self.enabled
        if action in ("disable","enable"):
            self.enabled=(action=="enable")
        return True

    def answer(self,port,path):
        self.assertIn(port,(18781,18782))
        if path=="/api/auth/status":
            return 200,"",b'{"enabled":true,"authenticated":false}'
        if path=="/api/auth/guest-access":
            return 200,"","正在打开研习室".encode()
        self.assertEqual(port,18781)
        if path=="/chat":
            return 307,"/api/auth/guest-access?next=%2Fchat",b""
        if path=="/login":
            return 200,"",b"login"
        if path=="/legal/DEPENDENCIES.txt":
            return 200,"",b"<html>Not Found</html>" if self.break_web else NOTICE
        self.fail(path)

    def release(self,label="one",missing=None,extra=None):
        items={"server.js":b"// entry","package.json":b"{}",".next/BUILD_ID":label.encode(),
               ".next/required-server-files.json":b"{}",".next/static/x.css":b"body{}",
               ".next/server/a.js":b"// next"}
        for name in installer.ADAPTER:
            items["adapter/"+name]=b"pass\n"
        for name in installer.LEGAL:
            items["public/legal/"+name]=NOTICE
        if missing:
            del items[missing]
        stream=BytesIO()
        with tarfile.open(fileobj=stream,mode="w:gz") as tape:
            for name,data in [*items.items(),*(extra or [])]:
                info=tarfile.TarInfo(name)
                if data is None:
                    info.type=tarfile.SYMTYPE
                    info.linkname="server.js"
                    tape.addfile(info)
                else:
                    info.size=len(data)
                    tape.addfile(info,BytesIO(data))
        payload=stream.getvalue()
        digest=sha256(payload).hexdigest()
        (self.base/("guest-"+digest[:16]+".tgz")).write_bytes(payload)
        return installer.Release(self.base,digest)

    def test_fresh_upgrade_and_two_rollbacks(self):
        first=self.release()
        first.activate(self.modules)
        self.assertEqual(first.previous(),first.target)
        self.assertTrue(self.enabled)
        saved={key:path.read_bytes() for key,path in first.configs.items()}
        self.assertIn(b"--workers 1",saved["api"])
        self.assertIn(b"--ws-max-size 41943040",saved["api"])
        self.assertIn(b"TINGYE_GUEST_ENABLED=true",saved["web"])
        second=self.release("two")
        second.activate(self.modules)
        self.assertEqual(second.previous(),second.target)
        with self.assertRaisesRegex(RuntimeError,"活动版本"):
            first.rollback()
        second.rollback()
        self.assertEqual(first.previous(),first.target)
        self.assertTrue(self.enabled)
        self.assertEqual(saved,{key:path.read_bytes() for key,path in first.configs.items()})
        first.rollback()
        self.assertIsNone(first.previous())
        self.assertFalse(self.enabled)
        self.assertTrue(all(not path.exists() for path in first.configs.values()))
        self.assertIn(("stop",installer.WEB),self.calls)

    def test_bad_health_restores_fresh_and_upgrade_and_allows_retry(self):
        first=self.release()
        self.break_web=True
        with self.assertRaisesRegex(RuntimeError,"18781"):
            first.activate(self.modules)
        self.assertIsNone(first.previous())
        self.assertFalse(self.enabled)
        self.break_web=False
        first.activate(self.modules)
        second=self.release("two")
        self.break_web=True
        with self.assertRaisesRegex(RuntimeError,"18781"):
            second.activate(self.modules)
        self.assertEqual(first.previous(),first.target)
        self.assertTrue(self.enabled)
        self.assertIn(first.target.name,first.configs["api"].read_text(encoding="utf8"))
        self.assertEqual(len(list(self.base.glob(".rolled-back-*"))),2)
        self.break_web=False
        second.activate(self.modules)
        self.assertEqual(second.previous(),second.target)

    def test_api_failure_restores_previous_before_web_switch(self):
        first=self.release()
        first.activate(self.modules)
        second=self.release("two")
        with patch.object(installer,"ready",side_effect=[RuntimeError("API 不健康"),None,None]):
            with self.assertRaisesRegex(RuntimeError,"API 不健康"):
                second.activate(self.modules)
        self.assertEqual(first.previous(),first.target)
        self.assertIn(first.target.name,first.configs["api"].read_text(encoding="utf8"))

    def test_retry_interrupted_switch_before_web_or_during_rollback(self):
        first=self.release()
        first.activate(self.modules)
        second=self.release("two")
        # 模拟进程在写入 API 新配置后、切换 web 链接前消失，首次自动回退也没来得及执行。
        with patch.object(installer,"ready",side_effect=RuntimeError("中断")),patch.object(second,"rollback"):
            with self.assertRaisesRegex(RuntimeError,"中断"):
                second.activate(self.modules)
        self.assertEqual(second.previous(),first.target)
        self.assertIn(second.target.name,second.configs["api"].read_text(encoding="utf8"))
        with self.assertRaisesRegex(RuntimeError,"尚未完成"):
            self.release("three").activate(self.modules)
        with self.assertRaisesRegex(RuntimeError,"摘要不符"):
            first.rollback()
        second.rollback()
        self.assertFalse(second.pending.exists())
        self.assertIn(first.target.name,first.configs["api"].read_text(encoding="utf8"))
        second.activate(self.modules)
        with patch.object(installer,"ready",side_effect=RuntimeError("二次中断")):
            with self.assertRaisesRegex(RuntimeError,"二次中断"):
                second.rollback()
        self.assertEqual(second.previous(),first.target)
        second.rollback()
        self.assertEqual(second.previous(),first.target)
        self.assertFalse(second.pending.exists())

    def test_lost_or_corrupt_backup_cannot_remove_other_configs(self):
        first=self.release()
        first.activate(self.modules)
        second=self.release("two")
        second.activate(self.modules)
        self.calls.clear()
        for data in (b"bad",None):
            path=second.backup/"web"
            if data is None:
                path.unlink()
            else:
                path.write_bytes(data)
            with self.assertRaisesRegex(RuntimeError,"配置备份"):
                second.rollback()
            self.assertEqual(self.calls,[])
            self.assertEqual(second.previous(),second.target)
            self.assertIn(second.target.name,second.configs["api"].read_text(encoding="utf8"))

    def test_bad_package_never_touches_services(self):
        for number,(missing,extra) in enumerate([
            ("public/legal/DEPENDENCIES.txt",[]),(".next/required-server-files.json",[]),
            (".next/static/x.css",[]),(".next/server/a.js",[]),
            (None,[("public/dup",b"x"),("public/dup",b"x")]),
            (None,[("public/link",None)]),(None,[("public/../../outside",b"X")]),
            (None,[("other/secret",b"X")]),(None,[("public/s\\x",b"x")]),
            ("adapter/guest_access.py",[("adapter/guest_access.py",b"def (")]),
        ]):
            with self.subTest(number=number):
                job=self.release(str(number),missing,extra)
                with self.assertRaises((RuntimeError,SyntaxError)):
                    job.activate(self.modules)
                self.assertFalse(job.target.exists())
        job=self.release()
        archive=self.base/("guest-"+job.digest[:16]+".tgz")
        (self.modules/"next/package.json").write_text('{"version":"16.4.0"}',encoding="utf8")
        with self.assertRaisesRegex(RuntimeError,"Next.js"):
            job.activate(self.modules)
        archive.write_bytes(b"truncated")
        with self.assertRaisesRegex(RuntimeError,"SHA-256"):
            job.activate(self.modules)
        self.assertEqual(self.calls,[])
        self.assertFalse(any(self.base.glob(".stage-*")))
        self.assertFalse((self.base/"outside").exists())

    def test_preflight_requires_real_owner_secure_auth_and_matching_versions(self):
        settings=self.data/"user/settings/auth.json"
        users=self.data/"system/auth/users.json"
        settings.parent.mkdir(parents=True)
        users.parent.mkdir(parents=True)
        users.with_name("auth_secret").write_bytes(b"fixture")
        owner={"role":"admin","hash":"sample"}
        users.write_text(json.dumps({"test":owner}),encoding="utf8")
        settings.write_text('{"enabled":true,"cookie_secure":true}',encoding="utf8")
        fake=types.SimpleNamespace(__file__=str(self.modules.parent/"__init__.py"))
        with patch.dict(sys.modules,{"deeptutor_web":fake}),patch.object(installer,"version",return_value="1.7.5") as version:
            self.assertEqual(installer.preflight(self.base),self.modules)
            settings.write_text('{"enabled":true,"cookie_secure":false}',encoding="utf8")
            with self.assertRaisesRegex(RuntimeError,"Cookie"):
                installer.preflight(self.base)
            settings.write_text('{"enabled":true,"cookie_secure":true}',encoding="utf8")
            for state in ({"disabled":True},{"role":"user"},{"hash":"!tingye-guest"}):
                users.write_text(json.dumps({"test":owner|state}),encoding="utf8")
                with self.assertRaisesRegex(RuntimeError,"管理员"):
                    installer.preflight(self.base)
            version.return_value="1.7.4"
            with self.assertRaisesRegex(RuntimeError,"版本不一致"):
                installer.preflight(self.base)


class OwnerTest(unittest.TestCase):
    def setUp(self):
        import httpx
        self.provision=runpy.run_path(str(DEPLOY/"provision-owner.py"))["provision"]
        ctx=ExitStack()
        self.addCleanup(ctx.close)
        self.base=Path(ctx.enter_context(TemporaryDirectory()))
        self.file=self.base/"owner-login.json"
        self.fresh=True
        self.enabled=True
        self.secure=True
        self.calls=[]

        def handler(req):
            path=req.url.path
            self.calls.append(path)
            if path=="/api/auth/status":
                return httpx.Response(200,json={"enabled":self.enabled})
            if path=="/api/auth/is_first_user":
                return httpx.Response(200,json={"is_first_user":self.fresh})
            self.assertEqual(req.method,"POST")
            record=json.loads(req.content)
            self.assertEqual(record,json.loads(self.file.read_text(encoding="utf8")))
            if path=="/api/auth/register":
                self.fresh=False
                return httpx.Response(200,json={"ok":True})
            self.assertEqual(path,"/api/auth/login")
            cookie="dt_token=test; HttpOnly"+("; Secure" if self.secure else "")
            return httpx.Response(200,json={"is_admin":True,"username":record["username"]},
                                  headers=[("set-cookie",cookie),("set-cookie","other=x; Secure; HttpOnly")])

        self.client=ctx.enter_context(httpx.Client(base_url="http://127.0.0.1:18782/api/auth",
                                                 trust_env=False,transport=httpx.MockTransport(handler)))

    def test_no_second_registration_and_cookie_required(self):
        self.provision(self.base,self.client)
        before=self.file.read_bytes()
        self.provision(self.base,self.client)
        self.secure=False
        with self.assertRaisesRegex(ValueError,"会话保护"):
            self.provision(self.base,self.client)
        self.assertEqual(self.calls.count("/api/auth/register"),1)
        self.assertEqual(self.file.read_bytes(),before)

    def test_existing_users_or_auth_disabled_never_create_credentials(self):
        self.fresh=False
        with self.assertRaisesRegex(ValueError,"已存在账户"):
            self.provision(self.base,self.client)
        self.enabled=False
        with self.assertRaisesRegex(ValueError,"未开启登录"):
            self.provision(self.base,self.client)
        self.assertFalse(self.file.exists())
        self.assertNotIn("/api/auth/register",self.calls)


if __name__=="__main__":
    unittest.main(verbosity=2)
