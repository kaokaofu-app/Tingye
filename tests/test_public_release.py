"""主站发布回归。所有服务和网络调用均为测试替身，所有写操作仅在临时目录内。"""
from __future__ import annotations

from contextlib import ExitStack
import hashlib
from importlib.util import module_from_spec, spec_from_file_location
from io import BytesIO
import json
import os
from pathlib import Path
import sys
import tarfile
from tempfile import TemporaryDirectory
import unittest
from unittest.mock import patch


DEPLOY = Path(__file__).resolve().parents[1]/"deploy"


def module(name):
    spec = spec_from_file_location(name, DEPLOY/(name+".py"))
    imported = module_from_spec(spec)
    spec.loader.exec_module(imported)
    return imported


install = module("activate")
release = install.release
ORIGIN = "https://studio-notes.kaokaofu.top"


def encode(data):
    return json.dumps(data, sort_keys=True, separators=(",", ":")).encode()


def digest(data):
    return hashlib.sha256(data).hexdigest()


def member(name, data):
    info = tarfile.TarInfo(name)
    info.size = len(data)
    return info, BytesIO(data)


def pack(path, rows, *, extra=()):
    with tarfile.open(path, "x:gz") as archive:
        for name, data in rows.items():
            archive.addfile(*member(name, data))
        for item in extra:
            archive.addfile(*item)
    return digest(path.read_bytes())


def contents(*, cet=False, room=True, opened=True, delta=False):
    # 紧凑的结构夹具，只跑发布契约。真实卷及录音另用 --roundtrip 做字节级一致性验证。
    edition = "cet" if cet else "open"
    data = {k:b"test" for k in release.CORE}
    for name in ("server.mjs", "public/embedded-room.js", "public/legal.html"):
        data[name] = ORIGIN.encode()
    data["public/app.js"] = b'import "./ty-chunk-T7PAPER4.js";'
    data["public/ty-chunk-T7PAPER4.js"] = b"export {};"
    gate = "" if room else ' data-study-room="pending"'
    if room:
        data[release.STUDY] = b"1\n"
    data["public/index.html"] = f'<html lang="zh-CN" data-public-edition="{edition}"{gate}>'.encode()
    data["public/practice/index.html"] = f'<html lang="zh-CN"{gate}>'.encode()

    def lesson(group, name, audio, identity=None):
        prefix = "public/content/"+group+"/"
        data[prefix+name+".json"] = encode({"id": identity or name, "source": {
            "public": True, "license": "CC BY-NC-SA 4.0"
        }, "audio": {"src": (prefix+audio+".mp3")[6:]}})
        data[prefix+audio+".mp3"] = b"test audio " + audio.encode()*3
    if opened:
        for name in release.OPEN:
            lesson("open", name, name)
    if cet:
        for part in release.DEMO:
            lesson("cet", part, "full" if part.endswith("-full") else part)
        catalog = []
        refs = []
        for i in range(134):
            filename = f"{i:040x}.pdf"
            data["published-papers/assets/"+filename] = str(i).encode()
            refs.append("/paper-files/"+filename)
        for level in (4, 6):
            for i, pid in enumerate(sorted(p for p in release.PAPERS if p.startswith(f"cet{level}"))):
                present = i < 21
                paper = {"id": pid, "listening": {}, "assets": refs if i == 0 else refs[:1],
                         "reading":{"keys":{str(n):"A" for n in range(26,56)}}}
                row = {"id": pid, "hasListening": present}
                if present:
                    row["material"] = pid
                    paper["lessonId"] = pid+"-full"
                    paper["listening"] = {"keys": {str(n):"A" for n in range(1,26)}}
                    lesson("five"+str(level), pid+"-full", pid)
                catalog.append(row)
                data["published-papers/"+pid+".json"] = encode(paper)
        data[release.CATALOG] = encode(catalog)
    entries = {key:[len(value), digest(value)] for key, value in data.items()}
    data[release.INDEX] = encode({"format":"tingye-release-v1","edition":edition, "studyRoom":room,
                                  "studyOrigin":ORIGIN if room else "", "openLessons":opened,"files":entries})
    prior = {}
    if delta:
        prior = {name:data.pop(name) for name in list(data) if release.ASSET.fullmatch(name)}
        data[release.REUSE] = encode({name:entries[name] for name in prior})
    return data, prior


def revision(code, *, legacy=False, room=True, rollup=False):
    data,_ = contents(room=room)
    idx = json.loads(data.pop(release.INDEX))
    if legacy:
        data.pop("service/previous-ui.mjs")
    data.pop("public/ty-chunk-T7PAPER4.js")
    chunk = f"ty-common-0123456789abcde{code.lower()}.js" if rollup else f"ty-chunk-ABCDE12{code}.js"
    data["public/"+chunk] = f'export const value="{code}";'.encode()
    data["public/app.js"] = f'import "./{chunk}";'.encode()
    for name in ("public/theme.js","public/practice/desk.js","public/ty-practice-theme.css",
                 "public/vendor/pdfjs/pdf.min.mjs","public/vendor/fsrs-6.0.1.mjs",
                 "public/vendor/exam-glosses-v1.json","public/art/reading.woff",
                 "public/index.html","public/legal.html","public/practice/index.html",
                 "public/content/open/ubc-bank-email.mp3","service/library.mjs"):
        data[name] += b" "+code.encode()
    idx["files"] = {name:[len(raw),digest(raw)] for name,raw in data.items()}
    data[release.INDEX] = encode(idx)
    return data


class Fixture(unittest.TestCase):
    def setUp(self):
        # 支持 Python 3.10，不依赖 3.11 新增的 enterContext。
        ctx = ExitStack()
        self.ctx = ctx
        self.addCleanup(ctx.close)
        self.root = Path(ctx.enter_context(TemporaryDirectory(prefix="ty-public-"))).resolve()
        self.old = self.root/"before"
        self.out = self.root/"new"
        self.counter = 0

    def packet(self, data, **kwargs):
        self.counter += 1
        f = self.root/f"test-{self.counter}.tar.gz"
        return f, pack(f, data, **kwargs)

    def stage(self, contents, **kwargs):
        return release.prepare(*self.packet(contents, **kwargs), self.out, self.old if self.old.exists() else None)

    def make_old(self, old):
        for name, raw in old.items():
            file = self.old/name
            file.parent.mkdir(exist_ok=True, parents=True)
            file.write_bytes(raw)

    def rejected(self, data, **kwargs):
        with self.assertRaises((ValueError, OSError, EOFError, tarfile.TarError)):
            self.stage(data, **kwargs)
        self.assertFalse(os.path.lexists(self.out))
        self.assertEqual(list(self.root.glob(".stage-*")), [])


class PrepareTest(Fixture):
    def test_checked_in_builder_contract(self):
        builder = module("build-public")
        self.assertEqual(set(builder.SERVICES),set(release.SERVICES))
        self.assertEqual(set(builder.ASSETS),set(release.PUBLIC))
        self.assertEqual(set(builder.OPEN_LESSONS),release.OPEN)

    def test_open_and_disconnected(self):
        data,_ = contents(room=False)
        report = self.stage(data)
        self.assertEqual(report["edition"],"open")
        self.assertEqual(report["lessons"],3)
        self.assertFalse((self.out/release.STUDY).exists())
        self.assertEqual((self.out/release.INDEX).read_bytes(),data[release.INDEX])
        self.assertFalse((self.out/".previous-release").exists())

    def test_full_cet_excludes_noncommercial(self):
        data,_ = contents(cet=True,opened=False)
        report = self.stage(data)
        self.assertEqual(report["lessons"],46)
        self.assertEqual(report["studyOrigin"],ORIGIN)
        self.assertEqual(report["reused"],0)
        self.assertFalse((self.out/"public/content/open").exists())

    def test_legacy_delta_no_shared_writes(self):
        data,old = contents(cet=True,delta=True)
        self.make_old(old)
        file = next(iter(old))
        os.link(self.old/file,self.root/"prior-hardlink")
        report = self.stage(data)
        self.assertEqual(report["reused"],180)
        self.assertEqual(report["lessons"],49)
        self.assertFalse((self.out/release.REUSE).exists())
        self.assertEqual((self.out/".previous-release").read_bytes(),b"before\n")
        self.assertFalse(os.path.samefile(self.old/file,self.out/file))
        (self.out/file).write_bytes(b"change")
        self.assertEqual((self.old/file).read_bytes(),old[file])

    def test_delta_requires_verified_previous_and_index(self):
        data,old = contents(cet=True,delta=True)
        self.rejected(data)
        self.make_old(old)
        name = next(iter(old))
        original = old[name]
        (self.old/name).write_bytes(b"x"*len(original))
        self.rejected(data)
        (self.old/name).write_bytes(original)
        idx = json.loads(data[release.INDEX])
        idx["files"][name][1] = "a"*64
        self.make_old({release.INDEX:encode(idx)})
        self.rejected(data)
        self.make_old({release.INDEX:data[release.INDEX]})
        self.assertEqual(self.stage(data)["reused"],180)

    def test_delta_manifest_and_assets_cannot_disagree(self):
        data,old = contents(cet=True,delta=True)
        name = next(iter(old))
        self.rejected(data | {name:old[name]})
        edits = json.loads(data[release.REUSE])
        edits[name][1] = "e"*64
        self.rejected(data | {release.REUSE:encode(edits)})
        edits["server.mjs"] = edits.pop(name)
        self.rejected(data | {release.REUSE:encode(edits)})
        self.rejected(data | {release.REUSE:b"{}"})

    def test_material_and_recording_must_match_even_if_checksums_are_consistent(self):
        data,_ = contents(cet=True)
        papers = sorted(name for name in data if name in release.FULL_JSON)
        first,second = papers[:2]
        obj = json.loads(data[release.INDEX])
        left,right = json.loads(data[first]),json.loads(data[second])
        left["audio"],right["audio"] = right["audio"],left["audio"]
        for name,lesson in ((first,left),(second,right)):
            data[name] = encode(lesson)
            obj["files"][name] = [len(data[name]),digest(data[name])]
        self.rejected(data | {release.INDEX:encode(obj)})

    def test_requires_independent_digest_and_preserves_archive(self):
        data,_ = contents()
        path,sha = self.packet(data)
        for wrong in (sha[:16], "f"*64, ""):
            with self.assertRaises(ValueError):
                release.prepare(path,wrong,self.out)
        self.assertFalse(self.out.exists())
        self.assertEqual(digest(path.read_bytes()),sha)
        self.assertEqual(release.prepare(path,sha.upper(),self.out)["sha256"],sha)

    def test_no_target_overwrite_even_when_it_appears_at_rename(self):
        data,_ = contents()
        publish = release.publish
        def inserted(source, destination):
            destination.mkdir()
            publish(source,destination)
        with patch.dict(release.prepare.__globals__,{"publish":inserted}),self.assertRaises(OSError):
            self.stage(data)
        self.assertEqual(list(self.out.iterdir()),[])
        (self.out/"saved").write_bytes(b"keep")
        with self.assertRaises(ValueError):
            self.stage(data)
        self.assertEqual((self.out/"saved").read_bytes(),b"keep")

    def test_missing_or_duplicated_entries_and_unsupported_types(self):
        data,_ = contents()
        missing = data.copy()
        missing.pop(release.INDEX)
        self.rejected(missing)
        self.rejected(data,extra=[member("server.mjs",b"again")])
        self.rejected(data | {"public/theme.js":b"changed"})
        for kind in (tarfile.SYMTYPE,tarfile.LNKTYPE,tarfile.DIRTYPE,tarfile.FIFOTYPE,tarfile.CHRTYPE):
            info = tarfile.TarInfo("public/ty-chunk-AAAABBBB.js")
            info.type = kind
            if kind in (tarfile.SYMTYPE,tarfile.LNKTYPE):
                info.linkname = "../server.mjs"
            self.rejected(data,extra=[(info,None)])
        self.rejected(data,extra=[member("a"*180,b"long")])

    def test_rejected_paths_and_undeclared_material(self):
        data,_ = contents()
        for name in ("../outside","/absolute","C:/drive","public/../test","public//test","public/./test",
                     "public\\private","public/theme.js:secret","public/CON.txt","public/.env","public/旧稿.js",
                     "public/art/listening.webp","private-papers/a","service/release-index.json.bak",
                     "public/app.js.map","public/THEME.js","upstream/file","public/.next/secret","server.mjs/"):
            with self.subTest(name=name):
                with self.assertRaises(ValueError):
                    release.member_limit(name)
        self.rejected(data | {"public/ty-unreferenced-ABCD1234.js":b"extra"})
        self.rejected(data | {"public/.env":b"test"})
        # 即使篡改者同时把额外脚本列为清单成员，也不能把入口没有实际用过的代码混进来。
        extra = "public/ty-unreferenced-ABCD1234.js"
        obj = json.loads(data[release.INDEX])
        obj["files"][extra] = [5,digest(b"extra")]
        self.rejected(data | {extra:b"extra",release.INDEX:encode(obj)})

    def test_rejects_overflow_truncation_and_bad_control_characters(self):
        data,_ = contents()
        f,_ = self.packet(data)
        f.write_bytes(f.read_bytes()[:-6])
        with self.assertRaises((ValueError, OSError, EOFError)):
            release.prepare(f,digest(f.read_bytes()),self.out)
        self.assertFalse(self.out.exists())
        with patch.dict(release.prepare.__globals__,{"MAX_COUNT":3}):
            self.rejected(data)
        with patch.dict(release.prepare.__globals__,{"MAX_TOTAL":2000}):
            self.rejected(data)
        for value in (True, -1, 0, 8*release.MIB+1,10**100):
            obj = json.loads(data[release.INDEX])
            obj["files"]["server.mjs"][0] = value
            self.rejected(data | {release.INDEX:encode(obj)})
        self.assertGreater(release.member_limit("public/content/five6/cet6-2024-12-1-full.mp3"),70863497)
        self.rejected(data | {release.INDEX:b"x"*(release.MIB+1)})

    def test_major_format_origin_gate_and_duplicate_json(self):
        data,_ = contents()
        for key,value in (("format","tingye-release-v2"), ("edition","unknown"), ("openLessons",False),
                          ("studyRoom",1), ("studyOrigin","https://listen.kaokaofu.top"),
                          ("studyOrigin","https://study.kaokaofu.top/image"),
                          ("studyOrigin","https://xn--test.kaokaofu.top"),
                          ("studyOrigin","https://other.kaokaofu.top")):
            obj = json.loads(data[release.INDEX])
            obj[key] = value
            self.rejected(data | {release.INDEX:encode(obj)})
        self.rejected(data | {release.INDEX:b'{"format":"tingye-release-v1",'+data[release.INDEX][1:]})
        for key,value in ((release.STUDY,b"0\n"),("public/index.html",b"old edition"),
                          ("public/content/open/ubc-bank-email.json",b'{"source":{"public":false}}')):
            obj = json.loads(data[release.INDEX])
            obj["files"][key] = [len(value),digest(value)]
            self.rejected(data | {key:value,release.INDEX:encode(obj)})

    def test_failed_io_and_unsafe_previous_leave_no_partial_tree(self):
        data,old = contents(cet=True,delta=True)
        self.make_old(old)
        f,sha = self.packet(data)
        with self.assertRaises(ValueError):
            release.prepare(f,sha,self.old/"new",self.old)
        with patch.dict(release.prepare.__globals__,{"restore_assets":lambda *_: (_ for _ in ()).throw(OSError("full"))}):
            self.rejected(data)
        with patch("stat.S_ISLNK",return_value=True),self.assertRaises(ValueError):
            release.prepare(f,sha,self.out,self.old)
        self.assertFalse(self.out.exists())

    def test_archive_link_and_reparse_parent_refused(self):
        data,_ = contents()
        path,sha = self.packet(data)
        os.link(path,self.root/"hardlink")
        with self.assertRaises(ValueError):
            release.prepare(path,sha,self.out)
        original = Path.lstat
        class Reparse:
            st_mode = self.root.stat().st_mode
            st_file_attributes = 0x400
        def info(path):
            return Reparse() if path == self.root else original(path)
        with patch.object(Path,"lstat",info),self.assertRaises(ValueError):
            release.checked_path(self.root)
        self.assertFalse(self.out.exists())


class PreviousUiTest(Fixture):
    def test_only_one_generation_of_changed_fingerprinted_files(self):
        # 覆盖老版 esbuild 升级到 Rollup，下一次发版只能携带紧邻的 Rollup 前一代。
        first = revision("A",legacy=True)
        second,third = revision("B",rollup=True),revision("C",rollup=True)
        release.prepare(*self.packet(first),self.old)
        report = self.stage(second)
        kept = self.out/release.PREVIOUS_UI
        self.assertEqual(report["previousUI"],9)
        old = json.loads((kept/"index.json").read_bytes())
        self.assertEqual(set(old["files"]),{
            "public/app.js","public/ty-chunk-ABCDE12A.js","public/theme.js","public/practice/desk.js",
            "public/ty-practice-theme.css","public/vendor/pdfjs/pdf.min.mjs","public/vendor/fsrs-6.0.1.mjs",
            "public/vendor/exam-glosses-v1.json","public/art/reading.woff",
        })
        for name in old["files"]:
            self.assertEqual((kept/name).read_bytes(),first[name])
            self.assertFalse(os.path.samefile(kept/name,self.old/name))
        self.assertEqual((self.out/release.INDEX).read_bytes(),second[release.INDEX])
        self.assertEqual(old["studyOrigin"],ORIGIN)
        install.snapshot(self.out)
        newest = self.root/"third"
        release.prepare(*self.packet(third),newest,self.out)
        self.assertFalse((newest/release.PREVIOUS_UI/"public/ty-chunk-ABCDE12A.js").exists())
        prior_chunk = "public/ty-common-0123456789abcdeb.js"
        self.assertEqual((newest/release.PREVIOUS_UI/prior_chunk).read_bytes(),second[prior_chunk])
        self.assertEqual((newest/release.PREVIOUS_UI/"public/app.js").read_bytes(),second["public/app.js"])
        install.snapshot(newest)
        (newest/release.PREVIOUS_UI/"public/theme.js").write_bytes(b"change")
        with self.assertRaises(ValueError):
            install.snapshot(newest)

    def test_rollup_names_and_transitive_references(self):
        data = revision("B", rollup=True)
        parent = "public/ty-common-0123456789abcdeb.js"
        child = "public/ty-listening-session-0123456789abcdef.js"
        data[parent] = b'import("./ty-listening-session-0123456789abcdef.js")'
        idx = json.loads(data[release.INDEX])
        idx["files"][parent] = [len(data[parent]),digest(data[parent])]
        data[release.INDEX] = encode(idx)
        self.rejected(data)
        for invalid in ("abcdef123456789g", "0123456789ABCDEF", "abcdef12", "0123456789abcdef1"):
            with self.assertRaises(ValueError):
                release.member_limit(f"public/ty-lesson-{invalid}.js")
        data[child] = b"export {};"
        idx["files"][child] = [len(data[child]),digest(data[child])]
        data[release.INDEX] = encode(idx)
        self.stage(data)
        self.assertEqual((self.out/child).read_bytes(), data[child])

    def test_no_package_overrides_no_mixed_scope_or_stale_code(self):
        self.rejected(revision("B") | {release.PREVIOUS_UI+"index.json":b"{}"})
        self.rejected(revision("B") | {release.PREVIOUS_UI+"public/app.js":b"old"})
        release.prepare(*self.packet(revision("A")),self.old)
        report = self.stage(revision("B",room=False))
        self.assertEqual(report["previousUI"],0)
        self.assertFalse((self.out/release.PREVIOUS_UI).exists())
        prev = json.loads(revision("A")[release.INDEX])
        current = json.loads(revision("B")[release.INDEX])
        for key,value in (("studyRoom",False),("studyOrigin","https://study.kaokaofu.top"),
                          ("openLessons",False),("edition","cet")):
            self.assertEqual(release.fallback_files(current,prev|{key:value}),{})
        self.assertEqual(release.fallback_files(current,current),{})

    def test_mutated_old_asset_and_oversize_cannot_be_retained(self):
        release.prepare(*self.packet(revision("A")),self.old)
        with patch.dict(release.prepare.__globals__,{"UI_LIMIT":8}):
            self.rejected(revision("B"))
        (self.old/"public/theme.js").write_bytes(b"different")
        self.rejected(revision("B"))


class ProbeTest(Fixture):
    def test_open_profile_checks_actual_http_conditions_without_connecting(self):
        data,_ = contents(room=False)
        self.stage(data)
        sample = "/content/open/ubc-bank-email.mp3"
        audio = data["public"+sample]
        tag = '"'+digest(audio)+'"'
        replies = {
            "/api/context": (encode({"access":"public","canPair":False}),{}),
            "/api/papers": (b"[]",{}),
            "/api/library?view=summary": (encode([{"audio":{"src":sample}}]*3),{}),
            "/": (data["public/index.html"],{}),
            "/study-room/": (b"",{}),
            sample: (audio[:32],{"Content-Range":f"bytes 0-31/{len(audio)}","ETag":tag}),
        }
        def answer(path,status=200,**kwargs):
            if path == sample:
                self.assertEqual((status,kwargs["headers"]["Range"]), (206,"bytes=0-31"))
            elif path=="/study-room/":
                self.assertEqual((status,kwargs["method"]), (404,"HEAD"))
            return replies[path]
        with patch.object(install,"service",return_value="123"),patch.object(Path,"resolve",return_value=self.out), \
                patch.object(install,"request",side_effect=answer):
            install.probe(self.out)
            with patch.dict(replies,{sample:(audio[:32],{**replies[sample][1],"ETag":"old"})}), self.assertRaises(ValueError):
                install.probe(self.out)
            for name,wrong in (("/api/context",b'{"access":"desktop"}'),("/",b"stale"),
                               (sample,b"short"),("/api/papers",b"[{}]")):
                with patch.dict(replies,{name:(wrong,{})}), self.assertRaises(ValueError):
                    install.probe(self.out)


class ActivationTest(Fixture):
    def setUp(self):
        super().setUp()
        self.base = self.root/"tingye"
        self.base.mkdir()
        self.versions = self.base/"releases"
        for folder in ("incoming","history","releases"):
            (self.base/folder).mkdir()
        self.failure = set()
        self.calls = []
        self.ctx.enter_context(patch.object(install,"service",side_effect=self.service))
        self.ctx.enter_context(patch.object(install,"probe",side_effect=self.probe))
        self.ctx.enter_context(patch.object(install.time,"sleep",return_value=None))
        # Windows 非管理员不能创建目录链接。用受控标记文件模拟 current 的读写，Linux 使用真实原子链接。
        if os.name == "nt":
            self.ctx.enter_context(patch.object(install,"current",side_effect=self.current))
            self.ctx.enter_context(patch.object(install,"switch",side_effect=self.switch))

    def current(self,base):
        marker = base/"current"
        return self.versions/marker.read_text() if marker.exists() else None

    def switch(self,base,expected,target):
        self.assertEqual(self.current(base),expected)
        (base/"current").write_text(target.name)

    def service(self,*args):
        self.calls.append(args)
        if args[0] == "show":
            return str(self.base/"current")
        return ""

    def probe(self,target):
        if target.name in self.failure:
            raise OSError("not ready")

    def publish(self,name):
        f = self.base/"incoming"/("tingye-"+name+".tar.gz")
        sha = pack(f,contents()[0])
        return install.activate(self.base,name,sha)

    def test_two_upgrades_and_rollback_keep_before(self):
        a,b,c = self.publish("A"),self.publish("B"),self.publish("C")
        self.assertEqual(install.current(self.base),c)
        self.assertEqual(install.rollback(self.base,"C"),b)
        self.assertEqual(install.rollback(self.base,"B"),a)
        self.assertEqual(install.current(self.base),a)
        self.assertTrue((c/release.INDEX).exists())
        self.assertTrue((self.base/"incoming/tingye-A.tar.gz").exists())
        with self.assertRaises(ValueError):
            install.rollback(self.base,"C")

    def test_rollback_permits_historic_pre_index_build(self):
        legacy = self.versions/"before"
        legacy.mkdir()
        (legacy/"public").mkdir()
        (legacy/"server.mjs").write_bytes(b"old")
        (legacy/"public/index.html").write_bytes(b"before")
        install.switch(self.base,None,legacy)
        self.publish("test")
        self.assertEqual(install.rollback(self.base,"test"),legacy)

    def test_preserved_ui_is_part_of_recovery_and_rollback(self):
        versions = []
        for code in ("A","B","C"):
            path = self.base/"incoming"/f"tingye-{code}.tar.gz"
            versions.append(install.activate(self.base,code,pack(path,revision(code))))
        self.assertEqual(install.rollback(self.base,"C"),versions[1])
        self.assertTrue((versions[1]/release.PREVIOUS_UI/"public/ty-chunk-ABCDE12A.js").exists())
        self.assertEqual(install.rollback(self.base,"B"),versions[0])

    def test_invalid_archive_never_restarts_service(self):
        packet = self.base/"incoming/tingye-bad.tar.gz"
        pack(packet,contents()[0])
        with self.assertRaises(ValueError):
            install.activate(self.base,"bad","0"*64)
        self.assertEqual(self.calls,[])
        self.assertFalse((self.versions/"bad").exists())

    def test_unhealthy_upgrade_and_failed_first_start(self):
        self.failure.add("broken")
        with self.assertRaises(OSError):
            self.publish("broken")
        self.assertIsNone(install.current(self.base))
        self.assertIn(("disable","--now",install.UNIT),self.calls)
        stable = self.publish("good")
        self.failure.add("again")
        with self.assertRaises(OSError):
            self.publish("again")
        self.assertEqual(install.current(self.base),stable)
        self.assertFalse((self.base/".activating").exists())

    def test_snapshot_change_blocks_rollback_without_switching(self):
        previous = self.publish("A")
        now = self.publish("B")
        (previous/"public/index.html").write_bytes(b"changed")
        with self.assertRaises(ValueError):
            install.rollback(self.base,"B")
        self.assertEqual(install.current(self.base),now)

    def test_interrupted_change_requires_explicit_recovery(self):
        previous = self.publish("old")
        current = self.publish("next")
        marker = self.base/".activating"
        marker.write_bytes(b"next\n")
        with self.assertRaises(ValueError):
            self.publish("blocked")
        with self.assertRaises(ValueError):
            install.rollback(self.base,"old")
        install.switch(self.base,current,previous)
        self.assertEqual(install.rollback(self.base,"next"),previous)
        self.assertFalse(marker.exists())


def roundtrip(archive, sha, prior):
    """可选的真实增量验收。在临时目录生成独立全量包，重新还原后用同一发布索引复核每个字节。"""
    with TemporaryDirectory(prefix="ty-public-full-") as folder:
        root = Path(folder).resolve()
        inc, full, bundle = root/"delta",root/"full",root/"test-full.tar.gz"
        first = release.prepare(archive,sha,inc,prior)
        index = release.manifest((inc/release.INDEX).read_bytes())
        # 复制的是已验证的本地包成员，不启动 Node，不把临时测试包交付或发布。
        with tarfile.open(bundle,"x:gz",compresslevel=1) as tar:
            for name in [*index["files"], release.INDEX]:
                item = tarfile.TarInfo(name)
                item.size = (inc/name).stat().st_size
                with (inc/name).open("rb") as stream:
                    tar.addfile(item,stream)
        full_sha = release.fingerprint(bundle,release.MAX_TOTAL)[1]
        second = release.prepare(bundle,full_sha,full)
        if second["reused"] or first["reused"] != 180:
            raise AssertionError("复用数量异常")
        for target in (inc,full):
            if (target/release.INDEX).read_bytes() != (inc/release.INDEX).read_bytes():
                raise AssertionError("发布索引发生改变")
            install.snapshot(target)
        print("增量与全量逐项核对通过",first["files"],"个发布文件",first["bytes"],"字节")


if __name__ == "__main__":
    if len(sys.argv) == 5 and sys.argv[1] == "--roundtrip":
        roundtrip(Path(sys.argv[2]),sys.argv[3],Path(sys.argv[4]))
    else:
        unittest.main(verbosity=2)
