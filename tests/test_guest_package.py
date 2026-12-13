"""只构造离线前端目录，验证商品包不会顺手带走运行或运维数据。"""
from contextlib import redirect_stdout
from hashlib import sha256, sha512
from io import StringIO
from pathlib import Path
from tempfile import TemporaryDirectory
from unittest import TestCase, main
import base64
import json
import os
import runpy
import tarfile

builder = runpy.run_path(str(Path(__file__).resolve().parents[1]/"deploy/study-room/build-guest.py"))


class PackageTest(TestCase):
    sentinel = b"test-only-not-a-real-user"

    def setUp(self):
        self.root = Path(self.enterContext(TemporaryDirectory(prefix="tingye-build-")))
        self.web = self.root / "web"
        self.source = self.web / ".next/standalone"
        self.output = self.root / "local.tgz"
        self.filenames = ["server.js","package.json",".next/BUILD_ID",".next/required-server-files.json",".next/static/a.css",
                          ".next/server/app/page.js.nft.json","public/legal/LICENSE",
                          "public/legal/THIRD_PARTY_NOTICES.md","public/legal/tingye.txt",builder["DEPENDENCIES"],
                          "public/provider-icons/sources.json","public/tingye-embedded.js"]
        for name in self.filenames:
            path = self.source / name
            path.parent.mkdir(parents=True,exist_ok=True)
            path.write_bytes(b"sample")
        # 用真实许可汇总代码处理测试构建树，禁止靠一个固定标题冒充依赖许可。
        collector=builder["collect_licenses"]
        for name in collector._SPECIAL.values():
            path=self.web/name
            path.parent.mkdir(parents=True,exist_ok=True)
            path.write_bytes(b"Example notice")
        sample=self.web/"node_modules/sample"
        sample.mkdir(parents=True)
        (sample/"package.json").write_text('{"name":"sample","version":"1.0.0","license":"MIT"}',encoding="utf8")
        self.license=sample/"LICENSE"
        self.license.write_bytes(b"Sample license")
        lock={"lockfileVersion":3,"packages":{"node_modules/sample":{
            "version":"1.0.0","license":"MIT","integrity":"sha512-"+base64.b64encode(sha512(b"sample").digest()).decode(),
            "resolved":"https://registry.npmjs.org/sample/-/sample-1.0.0.tgz",
        }}}
        (self.web/"package-lock.json").write_text(json.dumps(lock),encoding="utf8")
        self.notice=self.source/builder["DEPENDENCIES"]
        self.notice.write_bytes(collector.materials(self.web).encode("utf-8"))

    def plant(self, name):
        path = self.source / name
        path.parent.mkdir(parents=True,exist_ok=True)
        path.write_bytes(self.sentinel)
        return path

    def build(self):
        stdout = StringIO()
        with redirect_stdout(stdout):
            builder["build"](self.web,self.output)
        self.assertEqual(stdout.getvalue().strip(), sha256(self.output.read_bytes()).hexdigest())

    def test_only_build_and_runtime_adapters_included(self):
        for name in ("runtime/data/system/auth/auth_secret","runtime/data/system/auth/users.json",
                     "workspace_backup.py","owner-login.json","backup.key","sample.tyb",
                     ".env.local",".next/cache/private.json","public/node_modules/tool/secret.js",
                     ".next/server/route-cache/APP_PAGE/student/example.rsc",
                     ".next/server/fetch-cache/user.html"):
            self.plant(name)
        self.build()
        with tarfile.open(self.output,"r:gz") as archive:
            self.assertCountEqual(archive.getnames(),self.filenames+[
                "adapter/guest_access.py","adapter/guest_policy.py","adapter/guest_limits.py",
                "adapter/guest-entry.html",
            ])
            for item in archive:
                self.assertTrue(item.isreg())
                self.assertNotIn(self.sentinel,archive.extractfile(item).read())
            self.assertEqual(archive.extractfile(builder["DEPENDENCIES"]).read(),self.notice.read_bytes())

    def test_rejects_missing_truncated_or_outdated_licenses(self):
        raw=self.notice.read_bytes()
        self.notice.unlink()
        for data in (None,b"",raw[:-3],raw+b"more"):
            if data is not None:
                self.notice.write_bytes(data)
            with self.assertRaises(ValueError):
                self.build()
            self.assertFalse(self.output.exists())
        self.notice.write_bytes(raw)
        self.license.write_bytes(b"Changed license")
        with self.assertRaises(ValueError):
            self.build()
        self.assertFalse(self.output.exists())

    def test_rejects_private_material_in_public_subtrees(self):
        for name in ("auth_secret","users.json","owner-login.json","workspace_backup.py",".env.local",
                     "backup.key","snapshot.tyb","notes.sqlite3-wal","main.yaml","model_catalog.json",
                     "runtime/data/private.png","uploads/avatar.png","auth.js","archive.zip"):
            for path in ("public/",".next/static/backups/"):
                with self.subTest(name=path+name):
                    private = self.plant(path+name)
                    with self.assertRaises(ValueError):
                        self.build()
                    self.assertFalse(self.output.exists())
                    private.unlink()

    def test_no_overwrite_or_incomplete_legal_notice(self):
        self.output.write_bytes(self.sentinel)
        with self.assertRaises(FileExistsError):
            self.build()
        self.assertEqual(self.output.read_bytes(),self.sentinel)
        self.output = self.root / "incomplete.tgz"
        (self.source/"public/legal/LICENSE").write_bytes(b"")
        with self.assertRaises(ValueError):
            self.build()
        self.assertFalse(self.output.exists())

    def test_rejects_linked_files_and_output_inside_build(self):
        with self.assertRaises(ValueError):
            builder["build"](self.web, self.source/"public"/".."/"test.tgz")
        private = self.plant("unpublished.txt")
        os.link(private,self.source/"public/borrowed.png")
        with self.assertRaises(ValueError):
            self.build()
        self.assertFalse(self.output.exists())


if __name__=="__main__":
    main(verbosity=2)
