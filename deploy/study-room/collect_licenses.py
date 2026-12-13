"""离线汇总当前研习室构建树的运行依赖与公开许可。无需读取 npm 用户配置。"""
from __future__ import annotations

from collections import defaultdict
import json
import os
from pathlib import Path
import re
import stat
from tempfile import NamedTemporaryFile


# 只接收 npm 标准目录和明确的法律文件，不能用 LICENSE* 递归扫整个工作区。
_COMPONENT=r"[a-zA-Z0-9_][\w.-]*"
_PACKAGE=rf"(?:@{_COMPONENT}/)?{_COMPONENT}"
_LOCK_PATH=re.compile(rf"(?:node_modules/{_PACKAGE}/)*node_modules/({_PACKAGE})",re.ASCII)
_LICENSE=re.compile(r"(?:licen[sc]e|notice|copyright(?:notice)?|unlicense|copying)(?:-mit)?(?:\.(?:md|txt|markdown))?",re.I|re.ASCII)
_SENSITIVE=re.compile(
    r"-----BEGIN [A-Z ]*PRIVATE KEY|(?:api[- _]?key|password|token|secret)\s*[:=]\s*['\"]?[\w/-]{8,}"
    r"|(?:sk-|ghp_|github_pat_|xox[abpr]-)[\w-]{16,}|\b(?:Bearer|Basic)\s+[\w+/=-]{20,}"
    r"|https?://[^/@:\s]+:[^/@\s]+@|(?:file://|(?<!\w)[A-Za-z]:[\\/](?!/)|\\\\[\w.-]+\\)"
    r"|[/\\](?:Users|home|root|private|tmp|mnt|workspace|var/tmp|var/folders|data/home)[/\\]"
    r"|[\x00-\x08\x0b\x0c\x0e-\x1f]",re.I,
)
_MARK="听页研习室 · 第三方依赖、许可与源码"
_SPECIAL={
    'number-field (Elia Kuratli)':'shared/ui/number-field/LICENSE',
    'thinking-orbs (Jakub Antalik)':'vendor/thinking-orbs/LICENSE',
    'LobeHub icons · https://github.com/lobehub/lobe-icons':'public/provider-icons/LICENSE.lobehub',
    'ggml-org/llama-brand · https://github.com/ggml-org/llama-brand':'public/provider-icons/LICENSE.llama-brand',
    'Llama.cpp 标识用途 · https://github.com/ggml-org/llama-brand/blob/master/BRAND-USAGE.md':'public/provider-icons/llama-BRAND-USAGE.txt',
}
_PDFJS=("cmaps/LICENSE","wasm/LICENSE_JBIG2","wasm/LICENSE_OPENJPEG","wasm/LICENSE_PDFJS_JBIG2",
        "wasm/LICENSE_PDFJS_OPENJPEG","wasm/LICENSE_PDFJS_QCMS","wasm/LICENSE_QCMS")


def _check(path:Path,*,directory=False):
    """逐层排除跳转。Windows 目录联接点不能仅靠 is_symlink 判断。"""
    info=path.lstat()
    is_link=stat.S_ISLNK(info.st_mode) or getattr(info,"st_file_attributes",0)&getattr(stat,"FILE_ATTRIBUTE_REPARSE_POINT",0x400)
    valid=stat.S_ISDIR(info.st_mode) if directory else stat.S_ISREG(info.st_mode) and info.st_nlink==1
    if is_link or not valid:
        raise ValueError("许可证输入或输出不能经过链接、重解析点或特殊文件。")
    return info


def _directory(root:Path,relative:str) -> Path:
    path=root
    for part in relative.split("/"):
        if not re.fullmatch(r"@?[A-Za-z0-9_][A-Za-z0-9_.-]*",part):
            raise ValueError("许可证来源目录不符合包名规范。")
        path=path/part
        _check(path,directory=True)
    return path


def _read(path:Path,*,metadata=False) -> str:
    if _check(path).st_size>(8_000_000 if metadata else 512_000):
        raise ValueError("许可材料大小异常。")
    data=path.read_text(encoding='utf-8-sig').strip()
    # 包元数据只提取经过语法校验的名称、版本和许可标识，绝不复制 scripts、registry 或用户配置。
    if not metadata and (not data or _SENSITIVE.search(data)):
        raise ValueError("许可材料内容异常或可能含敏感信息。")
    return data


def _pinned(path:str,row:dict):
    match=_LOCK_PATH.fullmatch(path)
    version=row.get("version","")
    if not match or not isinstance(version,str) or not re.fullmatch(r"[0-9][A-Za-z0-9.+-]*",version):
        raise ValueError("运行依赖必须是锁文件中的固定 npm 包。")
    name=match[1]
    public_url=f"https://registry.npmjs.org/{name}/-/{name.split('/')[-1]}-{version}.tgz"
    signature=row.get("integrity","")
    if row.get("resolved")!=public_url or not isinstance(signature,str) or not re.fullmatch(r"sha512-[A-Za-z0-9+/]{86}==",signature):
        raise ValueError("发现非公共来源或缺少完整性记录，请先审核运行依赖。")
    lic=row.get("license","")
    if not isinstance(lic,str) or not re.fullmatch(r"[-A-Za-z0-9 ()+./]{0,100}",lic):
        raise ValueError("锁文件中的许可标识无法公开。")
    return name,version,lic,public_url


def _compiled(directory:Path,level=0):
    # Next 自带的预编译包另有一批许可。需要逐层检查目录，拒绝联接到工作树以外。
    for item in directory.iterdir():
        if item.name=='LICENSE':
            yield item
        elif level<3 and re.fullmatch(r"@?[A-Za-z0-9_][A-Za-z0-9_.-]*",item.name):
            if stat.S_ISDIR(item.lstat().st_mode) or item.is_symlink():
                _check(item,directory=True)
                yield from _compiled(item,level+1)


def materials(web:Path) -> str:
    """只读返回当前构建树的声明，打包时可直接与已有 UTF-8 文本逐字节核对。"""
    web=Path(web).absolute()
    _check(web,directory=True)
    lock=json.loads(_read(web/'package-lock.json',metadata=True))
    if not isinstance(lock,dict) or lock.get('lockfileVersion')!=3 or not isinstance(lock.get('packages'),dict):
        raise ValueError("需要 npm v3 锁文件。")
    packages=lock['packages']
    notices=defaultdict(set)
    sources=set()
    skipped=0
    dependency_rows=set()
    def include(label,path):
        notices[_read(path)].add(label)
    for relative,record in sorted(packages.items()):
        if not isinstance(record,dict) or any(not isinstance(record.get(flag,False),bool) for flag in ("dev","optional")):
            raise ValueError("运行依赖记录损坏。")
        if not relative or record.get('dev'):
            continue
        name,version,license_id,url=_pinned(relative,record)
        try:
            directory=_directory(web,relative)
            metadata=json.loads(_read(directory/'package.json',metadata=True))
        except FileNotFoundError as error:
            if record.get("optional") and not os.path.lexists(web/relative):
                skipped+=1
                continue
            raise ValueError("请先安装锁定的运行依赖，再生成许可文件。") from error
        if (not isinstance(metadata,dict) or metadata.get('name')!=name or metadata.get('version')!=version
                or metadata.get('private') or metadata.get('license','')!=license_id):
            raise ValueError("本地运行依赖为私有包或与锁文件不符，请使用干净的安装目录。")
        label=f"{name}@{version}"
        if not license_id:
            license_id={'khroma@2.1.0':'MIT','format@0.2.2':'MIT','buffers@0.1.1':'未声明 · 不得据此授予使用权'}.get(label)
            if not license_id:
                raise ValueError("发现需要人工确认的新许可证。")
        files=[item for item in directory.iterdir() if _LICENSE.fullmatch(item.name)]
        for item in files:
            include(label+" · "+item.name,item)
        if not files:
            _fallback(web,notices,name,version)
        if name=="next":
            compiled=_directory(directory,'dist/compiled')
            for item in _compiled(compiled):
                include(label+" · "+item.parent.relative_to(compiled).as_posix(),item)
        elif name=="pdfjs-dist":
            for item in _PDFJS:
                folder,filename=item.split('/')
                include(label+' · '+item,_directory(directory,folder)/filename)
        if name in ('@blocknote/core','@blocknote/react'):
            if version!='0.56.0' or license_id!='MPL-2.0':
                raise ValueError("BlockNote 版本已变化，需要重新核实源码链接。")
            _directory(directory,"src")
            sources.add(f"{label} 源码包（解压后见 package/src）\n{url}\n"
                        f"https://github.com/TypeCellOS/BlockNote/tree/v{version}/packages/{name.split('/')[-1]}")
        if license_id=='MPL-2.0' and name not in ('@blocknote/core','@blocknote/react'):
            raise ValueError("新增 MPL 组件需要提供匹配源码。")
        dependency_rows.add(f"{label}  |  {license_id}")
    if not dependency_rows:
        raise ValueError("未发现运行依赖，拒绝生成空白许可。")
    for label,relative in _SPECIAL.items():
        folder,filename=relative.rsplit('/',1)
        include(label,_directory(web,folder)/filename)
    sections=[
        _MARK,
        "上游 HKUDS/DeepTutor 及本发行版变动说明见本站 /legal/tingye.txt、/legal/LICENSE 和 /legal/THIRD_PARTY_NOTICES.md。",
        "Llama.cpp 标识来自 ggml-org/llama-brand，仅用于识别该项目。第三方标识不表示赞助或背书。",
        "本发行使用的 BlockNote 组件遵循 Mozilla Public License 2.0。可从以下公开地址免费取得相应源码。"
        "各组件对应的许可条款独立适用，本站使用条件不限制这些源码许可授予的权利。\n"
        "https://www.mozilla.org/MPL/2.0/",
        *sorted(sources),
        "构建树中的非开发依赖（按名称和版本去重，含间接依赖）\n"
        "下列清单为保守盘点，可能包含没有进入浏览器或交付包的服务端依赖。平台未安装的可选项不计入。"
        f"本次共 {len(dependency_rows)} 个名称与版本组合，跳过 {skipped} 个未安装的可选位置。\n"
        "npm 发行物可按下列名称与版本在 https://www.npmjs.com/ 查询。\n\n"+'\n'.join(sorted(dependency_rows)),
        "本地化素材、组件和依赖原文（相同文本合并，保留相关署名）",
    ]
    sections.extend('\n'.join(sorted(labels))+'\n\n'+body for body,labels in sorted(notices.items(),key=lambda x:sorted(x[1])))
    data='\n\n'.join(sections)+'\n'
    if _SENSITIVE.search(data):
        raise ValueError("汇总结果包含不应公开的字段。")
    return data


def collect(web:Path) -> Path:
    """在 npm ci 和 localize 之后、Next 构建之前写入，失败时保留既有版本。"""
    web=Path(web).absolute()
    payload=materials(web).encode('utf-8')
    legal=_directory(web,'public/legal')
    output=legal/'DEPENDENCIES.txt'
    if os.path.lexists(output):
        _check(output)
        prefix=_MARK.encode('utf-8')
        with output.open('rb') as current:
            if current.read(len(prefix))!=prefix:
                raise ValueError("已存在非自动生成的 DEPENDENCIES.txt，请先核对。")
    with NamedTemporaryFile(prefix="notice-",suffix=".tmp",dir=legal,delete=False) as handle:
        temporary=Path(handle.name)
        try:
            handle.write(payload)
        except Exception:
            handle.close()
            temporary.unlink(missing_ok=True)
            raise
    try:
        os.replace(temporary,output)
    finally:
        temporary.unlink(missing_ok=True)
    return output


# 这些特定的 npm 版本没有随包附带独立 LICENSE。以下补充取自各上游公开 LICENSE，
# 保留版权、许可和免责原文。更新版本时必须重新核对，不能自动为新软件猜测许可。
_ANNOTATION_LICENSE="""BSD 3-Clause License

Copyright (c) 2023, Rainer Simon

Redistribution and use in source and binary forms, with or without
modification, are permitted provided that the following conditions are met:

1. Redistributions of source code must retain the above copyright notice, this
   list of conditions and the following disclaimer.

2. Redistributions in binary form must reproduce the above copyright notice,
   this list of conditions and the following disclaimer in the documentation
   and/or other materials provided with the distribution.

3. Neither the name of the copyright holder nor the names of its
   contributors may be used to endorse or promote products derived from
   this software without specific prior written permission.

THIS SOFTWARE IS PROVIDED BY THE COPYRIGHT HOLDERS AND CONTRIBUTORS "AS IS"
AND ANY EXPRESS OR IMPLIED WARRANTIES, INCLUDING, BUT NOT LIMITED TO, THE
IMPLIED WARRANTIES OF MERCHANTABILITY AND FITNESS FOR A PARTICULAR PURPOSE ARE
DISCLAIMED. IN NO EVENT SHALL THE COPYRIGHT HOLDER OR CONTRIBUTORS BE LIABLE
FOR ANY DIRECT, INDIRECT, INCIDENTAL, SPECIAL, EXEMPLARY, OR CONSEQUENTIAL
DAMAGES (INCLUDING, BUT NOT LIMITED TO, PROCUREMENT OF SUBSTITUTE GOODS OR
SERVICES; LOSS OF USE, DATA, OR PROFITS; OR BUSINESS INTERRUPTION) HOWEVER
CAUSED AND ON ANY THEORY OF LIABILITY, WHETHER IN CONTRACT, STRICT LIABILITY,
OR TORT (INCLUDING NEGLIGENCE OR OTHERWISE) ARISING IN ANY WAY OUT OF THE USE
OF THIS SOFTWARE, EVEN IF ADVISED OF THE POSSIBILITY OF SUCH DAMAGE."""
_SAXES_LICENSE="""The ISC License

Copyright (c) Contributors

Permission to use, copy, modify, and/or distribute this software for any
purpose with or without fee is hereby granted, provided that the above
copyright notice and this permission notice appear in all copies.

THE SOFTWARE IS PROVIDED "AS IS" AND THE AUTHOR DISCLAIMS ALL WARRANTIES
WITH REGARD TO THIS SOFTWARE INCLUDING ALL IMPLIED WARRANTIES OF
MERCHANTABILITY AND FITNESS. IN NO EVENT SHALL THE AUTHOR BE LIABLE FOR
ANY SPECIAL, DIRECT, INDIRECT, OR CONSEQUENTIAL DAMAGES OR ANY DAMAGES
WHATSOEVER RESULTING FROM LOSS OF USE, DATA OR PROFITS, WHETHER IN AN
ACTION OF CONTRACT, NEGLIGENCE OR OTHER TORTIOUS ACTION, ARISING OUT OF OR
IN CONNECTION WITH THE USE OR PERFORMANCE OF THIS SOFTWARE.

====

The following license is the one that governed sax, from which saxes
was forked. Isaac Schlueter is not *directly* involved with saxes so
don't go bugging him for saxes issues.

The ISC License

Copyright (c) Isaac Z. Schlueter and Contributors

Permission to use, copy, modify, and/or distribute this software for any
purpose with or without fee is hereby granted, provided that the above
copyright notice and this permission notice appear in all copies.

THE SOFTWARE IS PROVIDED "AS IS" AND THE AUTHOR DISCLAIMS ALL WARRANTIES
WITH REGARD TO THIS SOFTWARE INCLUDING ALL IMPLIED WARRANTIES OF
MERCHANTABILITY AND FITNESS. IN NO EVENT SHALL THE AUTHOR BE LIABLE FOR
ANY SPECIAL, DIRECT, INDIRECT, OR CONSEQUENTIAL DAMAGES OR ANY DAMAGES
WHATSOEVER RESULTING FROM LOSS OF USE, DATA OR PROFITS, WHETHER IN AN
ACTION OF CONTRACT, NEGLIGENCE OR OTHER TORTIOUS ACTION, ARISING OUT OF OR
IN CONNECTION WITH THE USE OR PERFORMANCE OF THIS SOFTWARE.

====

`String.fromCodePoint` by Mathias Bynens is no longer used, but it can
still be found in old commits. It was once used according to terms of
MIT License, as follows:

    Copyright Mathias Bynens <https://mathiasbynens.be/>

    Permission is hereby granted, free of charge, to any person obtaining
    a copy of this software and associated documentation files (the
    "Software"), to deal in the Software without restriction, including
    without limitation the rights to use, copy, modify, merge, publish,
    distribute, sublicense, and/or sell copies of the Software, and to
    permit persons to whom the Software is furnished to do so, subject to
    the following conditions:

    The above copyright notice and this permission notice shall be
    included in all copies or substantial portions of the Software.

    THE SOFTWARE IS PROVIDED "AS IS", WITHOUT WARRANTY OF ANY KIND,
    EXPRESS OR IMPLIED, INCLUDING BUT NOT LIMITED TO THE WARRANTIES OF
    MERCHANTABILITY, FITNESS FOR A PARTICULAR PURPOSE AND
    NONINFRINGEMENT. IN NO EVENT SHALL THE AUTHORS OR COPYRIGHT HOLDERS BE
    LIABLE FOR ANY CLAIM, DAMAGES OR OTHER LIABILITY, WHETHER IN AN ACTION
    OF CONTRACT, TORT OR OTHERWISE, ARISING FROM, OUT OF OR IN CONNECTION
    WITH THE SOFTWARE OR THE USE OR OTHER DEALINGS IN THE SOFTWARE."""
_MATH_LICENSE="""(The MIT License)

Copyright (c) 2017 Junyoung Choi <fluke8259@gmail.com>

Permission is hereby granted, free of charge, to any person obtaining a copy
of this software and associated documentation files (the "Software"), to deal
in the Software without restriction, including without limitation the rights
to use, copy, modify, merge, publish, distribute, sublicense, and/or sell
copies of the Software, and to permit persons to whom the Software is
furnished to do so, subject to the following conditions:

The above copyright notice and this permission notice shall be included in all
copies or substantial portions of the Software.

THE SOFTWARE IS PROVIDED "AS IS", WITHOUT WARRANTY OF ANY KIND, EXPRESS OR
IMPLIED, INCLUDING BUT NOT LIMITED TO THE WARRANTIES OF MERCHANTABILITY,
FITNESS FOR A PARTICULAR PURPOSE AND NONINFRINGEMENT. IN NO EVENT SHALL THE
AUTHORS OR COPYRIGHT HOLDERS BE LIABLE FOR ANY CLAIM, DAMAGES OR OTHER
LIABILITY, WHETHER IN AN ACTION OF CONTRACT, TORT OR OTHERWISE, ARISING FROM,
OUT OF OR IN CONNECTION WITH THE SOFTWARE OR THE USE OR OTHER DEALINGS IN THE
SOFTWARE."""
_HTML_LICENSE="""MIT License

Copyright (c) 2025 Henrik Joreteg <henrik@joreteg.com>

Permission is hereby granted, free of charge, to any person obtaining a copy
of this software and associated documentation files (the "Software"), to deal
in the Software without restriction, including without limitation the rights
to use, copy, modify, merge, publish, distribute, sublicense, and/or sell
copies of the Software, and to permit persons to whom the Software is
furnished to do so, subject to the following conditions:

The above copyright notice and this permission notice shall be included in all
copies or substantial portions of the Software.

THE SOFTWARE IS PROVIDED "AS IS", WITHOUT WARRANTY OF ANY KIND, EXPRESS OR
IMPLIED, INCLUDING BUT NOT LIMITED TO THE WARRANTIES OF MERCHANTABILITY,
FITNESS FOR A PARTICULAR PURPOSE AND NONINFRINGEMENT. IN NO EVENT SHALL THE
AUTHORS OR COPYRIGHT HOLDERS BE LIABLE FOR ANY CLAIM, DAMAGES OR OTHER
LIABILITY, WHETHER IN AN ACTION OF CONTRACT, TORT OR OTHERWISE, ARISING FROM,
OUT OF OR IN CONNECTION WITH THE SOFTWARE OR THE USE OR OTHER DEALINGS IN THE
SOFTWARE."""


def _fallback(web:Path,notices,name:str,version:str):
    label=f"{name}@{version}"
    def reference(body,source):
        notices[body].add(label+" · "+source)
    def use_local(pkg,filename):
        root=_directory(web,'node_modules/'+pkg)
        reference(_read(root/filename),pkg+' / '+filename)
    if name=='@next/env' or name.startswith('@next/swc-'):
        use_local('next','license.md')
    elif name.startswith('@napi-rs/canvas-'):
        use_local('@napi-rs/canvas','LICENSE')
    elif label=='client-only@0.0.1':
        use_local('react','LICENSE')
    elif label=='isarray@1.0.0':
        use_local('isarray','LICENSE')
    elif label in ('@annotorious/core@3.8.9','@recogito/text-annotator@4.2.5'):
        repo='annotorious/annotorious' if name=='@annotorious/core' else 'recogito/text-annotator-js'
        reference(_ANNOTATION_LICENSE,'https://github.com/'+repo)
    elif label=='saxes@5.0.1':
        reference(_SAXES_LICENSE,'https://github.com/lddubeau/saxes/blob/v5.0.1/LICENSE')
    elif label in ('remark-math@6.0.0','rehype-katex@7.0.1'):
        reference(_MATH_LICENSE,'https://github.com/remarkjs/remark-math/blob/rehype-katex@7.0.1/license')
    elif label=='html-parse-stringify@3.0.1':
        reference(_HTML_LICENSE,'https://github.com/henrikjoreteg/html-parse-stringify')
    elif label=='highlightjs-vue@1.0.0':
        reference('CC0 1.0 Universal\nhttps://creativecommons.org/publicdomain/zero/1.0/legalcode','highlightjs/highlightjs-vue')
    elif label=='buffers@0.1.1':
        reference('该 npm 发行包未提供明确授权。构建依赖记录不构成再分发许可。','James Halliday')
    else:
        # 以下包只提供作者和 MIT 标识。标明其出处与已知署名，另附 MIT 条款，避免虚构年份。
        credits={'@types/localforage@0.0.34':'localForage 类型占位包',
                 'binary@0.3.0':'James Halliday', 'chainsaw@0.1.0':'James Halliday',
                 'marks-pane@1.0.9':'Fred Chasen · https://github.com/fchasen/marks',
                 'path-webpack@0.0.3':'Fred Chasen · https://github.com/fchasen/path-webpack',
                 'format@0.2.2':'Copyright 2010 - 2014 Sami Samhuri sami@samhuri.net'}
        if label not in credits:
            raise ValueError("新增运行依赖缺少随包许可，需先明确处理方式。")
        reference("MIT License\n\n"+_HTML_LICENSE[_HTML_LICENSE.index("Permission is hereby granted"):],credits[label])


if __name__=='__main__':
    import argparse
    parser=argparse.ArgumentParser(description=__doc__)
    parser.add_argument('web',type=Path)
    print(collect(parser.parse_args().web))
