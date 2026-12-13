"""用固定上游的干净快照验证本地化可重现性，不改现有源码，不联网，不安装依赖。"""
from __future__ import annotations

import argparse
from hashlib import sha256
import os
from pathlib import Path
import subprocess
import sys
from tempfile import TemporaryDirectory
import zipfile


SITE=Path(__file__).resolve().parents[1]
LOCALIZE=SITE/"deploy/study-room/localize.py"
REVISION="a3bbcc70b34bd19d603fd1c702cc40c5936105a7"


def snapshot(root):
    return {path.relative_to(root):sha256(path.read_bytes()).digest()
            for path in root.rglob("*") if path.is_file()}


def comparable(path):
    # 跨 Windows 与 Linux 工作树比较时，忽略 Git 对文本文件做的换行转换。图片始终按字节比较。
    data=path.read_bytes()
    return data if b"\0" in data else data.replace(b"\r\n",b"\n")


def run(upstream,check_current):
    env=dict(os.environ,GIT_ALLOW_PROTOCOL="file",GIT_NO_LAZY_FETCH="1",GIT_TERMINAL_PROMPT="0")
    with TemporaryDirectory(prefix="ty-overlay-",dir=Path.cwd()) as folder:
        archive=Path(folder)/"v175.zip"
        # 仅打包应用适配器的输入，不携带工作区、当前修改、凭据或构建缓存。
        subprocess.run(["git","-C",str(upstream),"archive","--format=zip","--output="+str(archive),
                        REVISION,"LICENSE","THIRD_PARTY_NOTICES.md","web",
                        "deeptutor/services/settings/interface_settings.py"],check=True,env=env)
        root=Path(folder)/"tests/vendor/工作台"
        with zipfile.ZipFile(archive) as source:
            source.extractall(root)
        original=snapshot(root)
        command=[sys.executable,"-B","-I","-X","utf8",str(LOCALIZE),str(root)]
        subprocess.run(command,check=True)
        first=snapshot(root)
        subprocess.run(command,check=True)
        second=snapshot(root)
        changed={path for path,value in first.items() if original.get(path)!=value}
        if first!=second:
            different=sorted(str(p) for p in first.keys()|second.keys() if first.get(p)!=second.get(p))
            raise RuntimeError("第二次本地化改变了文件内容 "+str(different[:20]))
        for path in ("web/package.json","web/package-lock.json","LICENSE","THIRD_PARTY_NOTICES.md"):
            if original[Path(path)]!=first.get(Path(path)):
                raise RuntimeError("补丁意外修改依赖或许可 "+path)
        for path,expected in {
            "web/app/layout.tsx":"听页研习室",
            "web/app/(workspace)/chat/page.tsx":"GuestReview",
            "web/components/layout/AppShell.tsx":"<SharedNavigation />",
            "web/lib/proxy-policy.ts":"/legal/LICENSE",
            "web/proxy.ts":'req.cookies.has("__Host-tingye_visitor") && canEnterAsGuest(path)',
            "web/app/handoff/page.tsx":"broadcastAuthBoundary();",
            "web/lib/session-boundary.ts":"user.user_id===currentUser",
            "web/lib/auth.ts":"rememberStudyUser(status?.user_id);",
            "web/public/legal/tingye.txt":"1.7.5",
            "web/next.config.js":"tingye-client-pdf.cjs",
            "deeptutor/services/settings/interface_settings.py":'"response_language": "zh"',
        }.items():
            if expected not in (root/path).read_text(encoding="utf8"):
                raise RuntimeError("缺少预期适配 "+path)
        if check_current:
            # 构建树可能额外生成许可清单、pdfjs 素材和 Next 类型文件。这里只比对补丁负责的内容。
            drift=[str(p) for p in sorted(changed) if not (upstream/p).is_file()
                   or comparable(root/p)!=comparable(upstream/p)]
            if drift:
                raise RuntimeError("当前待构建树与全新补丁不一致 "+str(drift[:24]))
        print(f"{len(original)} 个源文件，{len(changed)} 项适配，连续两次应用结果逐字节一致。")


if __name__=="__main__":
    parser=argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--upstream",type=Path,default=SITE/"upstream/study-room")
    parser.add_argument("--check-current",action="store_true",help="一并核对当前本地化完成的构建树")
    options=parser.parse_args()
    run(options.upstream.resolve(strict=True),options.check_current)
