"""研习室依赖声明回归测试。写操作限定在测试专用临时目录，实际安装树仅做只读校验。"""
from __future__ import annotations

import base64
import hashlib
from importlib.util import module_from_spec, spec_from_file_location
import json
import os
from pathlib import Path
import re
import sys
from tempfile import TemporaryDirectory
import unittest
from unittest.mock import patch

SITE=Path(__file__).resolve().parents[1]
sys.path.insert(0,str(SITE/'deploy/study-room'))
import collect_licenses as inventory


class PublicNotices(unittest.TestCase):
    def test_release_profiles_only_link_included_notices(self):
        # 调用发行脚本的真实内容分区和文件校验，跳过与静态声明无关的 JS 打包工作。
        spec=spec_from_file_location("tingye_public",SITE/"deploy/build-public.py")
        release=module_from_spec(spec)
        spec.loader.exec_module(release)
        self.assertIn("legal.html",release.ASSETS)
        required={"practice/CET-LICENSE.txt","practice/THIRD-PARTY.txt","art/phosphor-LICENSE.txt",
                  "vendor/ECDICT-LICENSE.txt","vendor/NotoSerifSC-OFL.txt","vendor/pdfjs/LICENSE",
                  "vendor/qr-encoder.LICENSE.txt","vendor/fsrs-LICENSE.txt"}
        with patch.object(release,"client",return_value=({},{})):
            for cet,exclude in [(False,False),(True,False),(True,True)]:
                for room in (False,True):
                    with self.subTest(cet=cet,exclude=exclude,room=room):
                        html=release.content_for(release.PUBLIC/"legal.html",cet,room,exclude).decode("utf-8")
                        self.assertEqual("各套题" in html,cet)
                        self.assertEqual("CC BY-NC-SA 4.0" in html,not exclude)
                        self.assertEqual("education.ok.ubc.ca" in html,not exclude)
                        self.assertEqual("study.kaokaofu.top" in html,room)
                        self.assertEqual("/legal/DEPENDENCIES.txt" in html,room)
                        self.assertIn("© 2017-2023 Adobe",html)
                        self.assertIn("Copyright 2012 Google Inc.",html)
                        self.assertIn("Tingye Reading",html)
                        self.assertNotIn("<!-- BEGIN",html)
                        local=set(re.findall(r'href="/([^"]+)"',html))
                        self.assertTrue(required.issubset(local))
                        for name in local:
                            self.assertIn(name,release.ASSETS)
                            self.assertTrue(release.source_bytes(release.PUBLIC/name))


class InventoryTest(unittest.TestCase):
    def setUp(self):
        # Windows 沙盒的系统临时目录可能没有读写权，样例只放到当前项目测试目录下。
        temporary=TemporaryDirectory(dir=SITE/"tests",prefix="license-fixture-")
        self.addCleanup(temporary.cleanup)
        self.web=Path(temporary.name)/'web'
        self.legal=self.web/'public/legal'
        self.legal.mkdir(parents=True)
        self.output=self.legal/'DEPENDENCIES.txt'
        for key,relative in inventory._SPECIAL.items():
            source=self.web/relative
            source.parent.mkdir(parents=True,exist_ok=True)
            source.write_text('Test document for '+key,encoding='utf8')
        self.packages={'':{'private':True}}
        self.pkg=self.package('sample')
        self.lock()

    def package(self,name,version='1.0.0',parent=None,*,material=True,**kwargs):
        path=(parent or self.web)/'node_modules'/name
        entry=dict(version=version,license='MIT',integrity='sha512-'+base64.b64encode(
            hashlib.sha512(name.encode('utf8')).digest()).decode('ascii'),
            resolved=f"https://registry.npmjs.org/{name}/-/{name.split('/')[-1]}-{version}.tgz")
        entry.update(kwargs)
        self.packages[path.relative_to(self.web).as_posix()]=entry
        if material:
            path.mkdir(parents=True)
            meta={'name':name,'version':version,'author':'PRIVATE_AUTHOR',
                  'scripts':{'prepare':'do-not-execute'},'license':entry['license']}
            (path/'package.json').write_text(json.dumps(meta),encoding='utf8')
            (path/'LICENSE').write_text('Copyright test case\nPublic test notice',encoding='utf8')
        return path

    def lock(self):
        data={'lockfileVersion':3,'packages':self.packages}
        (self.web/'package-lock.json').write_text(json.dumps(data),encoding='utf8')

    def result(self):
        self.lock()
        self.assertEqual(inventory.collect(self.web),self.output)
        return self.output.read_text(encoding='utf8')

    def test_materials_are_read_only_and_identical_to_output(self):
        text=inventory.materials(self.web)
        self.assertEqual(list(self.legal.iterdir()),[])
        self.assertTrue(text.endswith('\n'))
        self.assertNotIn('\r',text)
        self.result()
        self.assertEqual(text.encode('utf-8'),self.output.read_bytes())

    def test_malformed_metadata_is_not_silently_skipped(self):
        key='node_modules/sample'
        row=self.packages[key]
        for replacement in [None,[],{**row,'integrity':None},{**row,'dev':'false'},{**row,'optional':1}]:
            self.packages[key]=replacement
            with self.assertRaises(ValueError):
                self.result()
        self.assertFalse(self.output.exists())

    def test_scoped_and_nested_deterministic_no_env_or_scripts(self):
        self.package('@team/one',parent=self.pkg)
        self.package('devtool',dev=True)
        self.package('platform',material=False,optional=True)
        for name in ['.env','LICENSE.pem','license-update.mjs','LICENSE.private.txt','README.md','sources.map']:
            (self.pkg/name).write_text('NOT_A_NOTICE',encoding='utf8')
        result=self.result()
        self.assertEqual(result,self.result())
        self.assertIn('@team/one@1.0.0',result)
        self.assertIn('number-field',result)
        self.assertIn('ggml-org/llama-brand',result)
        self.assertEqual(result.count('Public test notice'),1)
        for forbidden in ['NOT_A_NOTICE','PRIVATE_AUTHOR','devtool','do-not-execute','platform@',str(self.web),'node_modules/']:
            self.assertNotIn(forbidden,result)

    def test_mpl_records_correspond_to_source(self):
        for name in ['core','react']:
            package=self.package('@blocknote/'+name,'0.56.0',license='MPL-2.0')
            (package/'src').mkdir()
        result=self.result()
        for name in ['core','react']:
            self.assertIn(f'https://registry.npmjs.org/@blocknote/{name}/-/{name}-0.56.0.tgz',result)
            self.assertIn(f'https://github.com/TypeCellOS/BlockNote/tree/v0.56.0/packages/{name}',result)
        self.package('@blocknote/other','5.0.0',license='MPL-2.0')
        with self.assertRaises(ValueError):
            self.result()

    def test_reject_drifted_missing_or_unidentified_package(self):
        original=json.loads((self.pkg/'package.json').read_text(encoding='utf8'))
        for overrides in ({'version':'1.0.1'},{'name':'other'},{'private':True},{'license':'UNLICENSED'}):
            (self.pkg/'package.json').write_text(json.dumps({**original,**overrides}),encoding='utf8')
            with self.assertRaises(ValueError):
                self.result()
        (self.pkg/'package.json').write_text(json.dumps(original),encoding='utf8')
        self.package('missing',material=False)
        with self.assertRaises(ValueError):
            self.result()
        self.packages.pop('node_modules/missing')
        self.package('unidentified',license='')
        with self.assertRaises(ValueError):
            self.result()

    def test_reject_unverified_locations_before_read(self):
        for bad in ['../outside','node_modules/.env','node_modules/../outside','node_modules/a/LICENSE','node_modules/n\\bad']:
            self.packages[bad]=dict(self.packages['node_modules/sample'])
            with self.assertRaises(ValueError):
                self.result()
            self.packages.pop(bad)
        row=self.packages['node_modules/sample']
        for field,replacement in [('resolved','https://user:secret@host.invalid/a'),('integrity','sha1-invalid')]:
            old=row[field]
            row[field]=replacement
            with self.assertRaises(ValueError):
                self.result()
            row[field]=old

    def test_private_contents_are_rejected_and_old_result_preserved(self):
        before=self.result()
        for text in [r'C:\Users\Someone\Research','/home/someone/papers','-----BEGIN PRIVATE KEY-----',
                     r'\\example.invalid\private-folder','/root/data','/var/folders/abc','https://user:pass@example.invalid/',
                     'Bearer '+'Q'*24,
                     'API_KEY=not-a-real-test-key','\0binary','sk-'+'Q'*23,'file:///private/data']:
            (self.pkg/'LICENSE').write_text(text,encoding='utf8')
            with self.assertRaises(ValueError):
                self.result()
            self.assertEqual(before,self.output.read_text(encoding='utf8'))

    def test_ignores_unknown_nested_tree_but_checks_next_compiled(self):
        nxt=self.package('next','16.4.5')
        folder=nxt/'dist/compiled/@demo/one'
        folder.mkdir(parents=True)
        (folder/'LICENSE').write_text('Compiled legal notice',encoding='utf8')
        (folder/'config.json').write_text('Private test config',encoding='utf8')
        private=self.pkg/'private'
        private.mkdir()
        (private/'LICENSE').write_text('Private test config',encoding='utf8')
        out=self.result()
        self.assertIn('Compiled legal notice',out)
        self.assertNotIn('Private test config',out)

    def test_output_is_atomic_and_does_not_overwrite_foreign_file(self):
        self.output.write_text('manual notes',encoding='utf8')
        with self.assertRaises(ValueError):
            self.result()
        self.assertEqual(self.output.read_text(encoding='utf8'),'manual notes')
        self.output.unlink()
        initial=self.result()
        (self.pkg/'NOTICE').write_text('extra notice',encoding='utf8')
        with patch.object(inventory.os,'replace',side_effect=OSError('simulated filesystem failure')):
            with self.assertRaises(OSError):
                self.result()
        self.assertEqual(initial,self.output.read_text(encoding='utf8'))
        self.assertEqual(list(self.legal.iterdir()),[self.output])

    def test_no_hardlink_in_license_input_or_output(self):
        path=self.web/'personal.md'
        path.write_text('Private test file',encoding='utf8')
        try:
            os.link(path,self.pkg/'NOTICE')
        except OSError as exc:
            self.skipTest(str(exc))
        with self.assertRaises(ValueError):
            self.result()
        (self.pkg/'NOTICE').unlink()
        os.link(path,self.output)
        with self.assertRaises(ValueError):
            self.result()
        self.assertEqual(path.read_text(encoding='utf8'),'Private test file')

    def test_reparse_points_are_rejected(self):
        from types import SimpleNamespace
        import stat
        flags=SimpleNamespace(st_mode=stat.S_IFDIR,st_file_attributes=getattr(stat,'FILE_ATTRIBUTE_REPARSE_POINT',0x400))
        with patch.object(Path,'lstat',return_value=flags):
            with self.assertRaises(ValueError):
                inventory._check(self.web,directory=True)


class InstalledPackages(unittest.TestCase):
    def test_installed_workspace_readonly(self):
        web=SITE/'upstream/study-room/web'
        if not (web/'node_modules').is_dir():
            self.skipTest('没有准备本地研习室构建依赖')
        data=inventory.materials(web)
        for label in ['number-field','Elia Kuratli','ggml-org/llama-brand','Mozilla Public License Version 2.0',
                      'LobeHub','@blocknote/core@0.56.0','@blocknote/react@0.56.0',
                      'LICENSE_JBIG2','Next','BSD 3-Clause License']:
            self.assertIn(label.lower(),data.lower())
        self.assertNotIn(str(web),data)
        self.assertNotIn('license-update.mjs',data)

    def test_standalone_matches_notices_and_avoids_known_buffers_code(self):
        web=SITE/'upstream/study-room/web'
        root=web/'.next/standalone'
        if not (root/'.next/BUILD_ID').is_file() or not (web/'node_modules').is_dir():
            self.skipTest('没有准备独立研习室构建')
        self.assertEqual(inventory.materials(web).encode('utf-8'),(root/'public/legal/DEPENDENCIES.txt').read_bytes())
        # 这三段是旧服务端构建中实际出现的 buffers 0.1.1 实现特征。只能检出已知回归，
        # 不能代替新版本升级时的模块清单复核。仅检查构建代码，避开服务器缓存和用户资料。
        signatures=(b'Tried to push a non-buffer',b'Tried to unshift a non-buffer',b'Invalid type for a search string')
        for part in ('server','static'):
            count=0
            for path in (root/'.next'/part).rglob('*.js'):
                if 'cache' in path.relative_to(root).parts:
                    continue
                inventory._check(path)
                code=path.read_bytes()
                self.assertFalse(any(mark in code for mark in signatures),path.relative_to(root).as_posix())
                count+=1
            self.assertGreater(count,0)


if __name__=='__main__':
    unittest.main()
