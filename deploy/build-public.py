"""生成仅含公开练习的听页发布包，保留本机的参考稿和私人试卷。"""
from io import BytesIO
from pathlib import Path
import argparse
import base64
from functools import lru_cache
import gzip
import hashlib
import json
import os
import re
import stat
import subprocess
import tarfile
from tempfile import TemporaryDirectory
import xml.etree.ElementTree as ET


ROOT = Path(__file__).resolve().parents[1]
PUBLIC = ROOT / "public"
DEFAULT_STUDY_ORIGIN = "https://study.kaokaofu.top"


def validated_origin(value=None, enabled=True):
    # 只有构建者可以指定独占的同站子域。禁止从查询参数、浏览器存储或学生输入构造 iframe 地址。
    if value is None:
        return DEFAULT_STUDY_ORIGIN
    match = re.fullmatch(r"https://([a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?)\.kaokaofu\.top", value)
    if not enabled or not match or match[1] in ("listen", "words", "www") or match[1].startswith("xn--"):
        raise ValueError("研习室只可指定已启用的独立 HTTPS 子域，不含路径、端口或查询参数。")
    return value


def study_host(text, origin):
    if DEFAULT_STUDY_ORIGIN not in text:
        raise ValueError("研习室入口或来源策略已改变，需要核对后重新构建。")
    return text.replace(DEFAULT_STUDY_ORIGIN, validated_origin(origin))


OPEN_LESSONS = ("ubc-bank-email", "ubc-study-abroad", "ubc-working-holiday")

# 新增文件需要明确决定是否发布。避免把测试页、源码映射、临时备份或凭据一并装包。
SERVICES = """answer-pages.mjs json-content.mjs library.mjs listening-review.mjs pairing.mjs papers.mjs previous-ui.mjs
              prompt-cues.mjs question-layout.mjs skill-index.mjs tutor.mjs pair-browser.js pair.html""".split()
SOURCES = """app.js audio-focus.mjs audio-level.mjs catalog.mjs dictation-alignment.mjs embedded-room.js exam-sections.mjs
             exam-state.mjs exam.js explanation-memory.mjs explanation-panel.js html.js icons.js
             learning-center.js learning-metrics.mjs learning-pages.js lexicon.mjs line-note.js listening-captions.js
             listening-bank.js listening-drills.js listening-history.mjs listening-index.mjs listening-session.js paper-art.js
             backup-envelope.mjs calendar-plan.mjs shadow-compare.js shadow-wave.js anki-export.mjs
             examples.js example-index.mjs coach-format.js writing-revision.js writing-guide.mjs writing-check.js word-import.js
             local-listening.js local-captions.mjs word-recall.mjs retry-print.js retry-sheet.mjs sentence-list.js sentence-queue.mjs pronunciation.mjs
             skill-state.mjs skill-catalog.js skill-attempt.js local-reader.js quick-find.js
             paper-attempt.js paper-directory.js paper-reader.js paper-review.js paper-reference.mjs paper-tutor-view.js paper-tutor.mjs
             papers.js personal-papers.js personal-bank.mjs phone.js player.js qr.js reading-retry.js reading-words.mjs review-list.js review-schedule.mjs
             score-art.js study-room.js study-schema.mjs study-transfer.js study-units.mjs transcript-tools.js
             vocabulary-lines.mjs word-excerpt.js word-follow.js word-review.mjs wordbook.js""".split()
SHEETS = """styles.css exam.css layout.css papers.css design-system.css study.css appearance.css
            studio-layout.css listening-desk.css notebook-palette.css notebook.css learn.css
            reading-retry.css retry-print.css skill-attempt.css atlas/reader.css practice/upstream.css practice/practice.css""".split()
ASSETS = """index.html legal.html app.js embedded-room.js icon.svg theme.js workspace.css
            listening-session.css listening-drills.css exam-sections.mjs dictation-alignment.mjs paper-tutor.mjs
            art/controls.svg art/phosphor-LICENSE.txt art/reading.woff
            practice/index.html practice/desk.js practice/CET-LICENSE.txt practice/THIRD-PARTY.txt
            vendor/fsrs-6.0.1.mjs vendor/fsrs-LICENSE.txt vendor/NotoSerifSC-OFL.txt
            vendor/ECDICT-LICENSE.txt vendor/exam-glosses-v1.json
            vendor/minisearch.mjs vendor/minisearch-LICENSE.txt vendor/diff.mjs vendor/diff-LICENSE.txt
            vendor/marked.mjs vendor/marked-LICENSE.txt vendor/wavesurfer.mjs vendor/wavesurfer-LICENSE.txt
            vendor/anki-worker.mjs vendor/anki-LICENSE.txt
            writing-check.css word-import.css vendor/papaparse.mjs vendor/papaparse-LICENSE.txt
            local-listening.css vendor/captions.mjs vendor/captions-LICENSE.txt
            vendor/pronunciation-v1.json vendor/pronunciation-LICENSE.txt
            local-reader.css vendor/pitchy.mjs vendor/pitchy-LICENSE.txt
            vendor/harper-worker.mjs vendor/harper.wasm.gz vendor/harper-LICENSE.txt
            vendor/qr-encoder.js vendor/qr-encoder.LICENSE.txt vendor/pdfjs/LICENSE
            vendor/pdfjs/pdf.min.mjs vendor/pdfjs/pdf.worker.min.mjs""".split()
ASSETS += ['atlas/reader.js', 'atlas/NOTICE.txt', 'atlas/library.webp', 'atlas/catalog.json', *(f'atlas/{i}.atlas' for i in range(73))]


@lru_cache(maxsize=1)
def approved():
    # 只接受逐项与原有发行版核对过的素材。不在构建时自动学习本机文件，避免误加入草稿。
    source = ROOT / 'deploy' / 'approved-content.json'
    if source.lstat().st_nlink != 1 or not stat.S_ISREG(source.lstat().st_mode):
        raise ValueError('素材清单必须是项目中的普通文件')
    return json.loads(source.read_text('utf-8'))


def regular(file):
    # 限定在项目文件夹内，拒绝中间目录的符号链接、NTFS 联接和未经核准的硬链接。
    relative = file.relative_to(ROOT)
    path = ROOT
    for part in relative.parts:
        if part.startswith('.') or ':' in part:
            raise ValueError('无效的发布路径')
        path /= part
        info = path.lstat()
        if stat.S_ISLNK(info.st_mode) or getattr(info,'st_file_attributes',0) & stat.FILE_ATTRIBUTE_REPARSE_POINT:
            raise ValueError(f'发布路径包含链接 {relative}')
    if not relative.parts or not stat.S_ISREG(info.st_mode) or (
        info.st_nlink != 1 and relative.as_posix() not in approved()
    ):
        raise ValueError(f'仅能发布普通文件 {relative}')
    return file


def source_bytes(file):
    # 历史压测镜像用了硬链接，故对复制件和链接都逐字节核验，直接写出已读取的同一份数据。
    data = regular(file).read_bytes()
    key = file.relative_to(ROOT).as_posix()
    if key.startswith(('private-papers/', 'private-content/', 'public/content/open/')) or key in approved():
        if approved().get(key) != hashlib.sha256(data).hexdigest():
            raise ValueError(f'素材与已核对的版本不符，请复核内容和来源 {key}')
    return data


def public_files(exclude_noncommercial=False):
    # 逐组核对许可与录音路径，今后新增的本机材料不会自动进入发布包。
    yield regular(ROOT / "server.mjs")
    yield from (regular(ROOT/"service"/name) for name in SERVICES)
    yield from (regular(PUBLIC/name) for name in ASSETS)
    for name in (() if exclude_noncommercial else OPEN_LESSONS):
        lesson = regular(PUBLIC / "content/open" / (name + ".json"))
        data = json.loads(source_bytes(lesson))
        src = "/content/open/" + name + ".mp3"
        if not (data["source"]["public"] is True and
                data["source"]["license"] == "CC BY-NC-SA 4.0" and data["audio"]["src"] == src):
            raise ValueError(f"题源或音频路径已改变，请重新核对 {name}")
        yield lesson
        yield regular(PUBLIC / src.lstrip("/"))


LINK = re.compile(r'<link rel="stylesheet" href="(?P<url>(?:/|\./)[\w./-]+\.css)">')


def merge_sheets(file, sheets):
    """按原次序合并可相邻加载的样式。条件主题样式单列，开启时不改变层叠优先级。"""
    # Direct source checkout defaults to the open library with no remote study server.
    html = file.read_text('utf-8').replace(' data-public-edition="open" data-study-room="pending"', '')
    if file.name=='index.html' and file.parent==PUBLIC:
        html=html.replace('class="brand" href="#bank"','class="brand" href="#papers"')
    before, separator, after = html.partition('<link rel="stylesheet" id="workspace-skin"')
    if not separator:
        before, separator, after = before.partition('<link rel="stylesheet" href="/workspace.css" id="workspace-skin"')
    if not separator:
        raise ValueError("未找到主题样式入口")
    def group(text, suffix):
        name = 'ty-' + file.parent.name + '-' + suffix + '.css'
        def collect(m):
            url = m['url']
            path = PUBLIC / url[1:] if url.startswith('/') else file.parent / url
            if path.relative_to(PUBLIC).as_posix() not in SHEETS:
                raise ValueError(f'存在未经核准的样式表 {url}')
            first = name not in sheets
            sheets[name] = sheets.get(name, '') + regular(path).read_text('utf-8') + '\n'
            return '<link rel="stylesheet" href="/' + name + '">' if first else ''
        return LINK.sub(collect, text)
    return group(before, 'base') + separator + group(after, 'theme')


@lru_cache(maxsize=1)
def client(study_origin=DEFAULT_STUDY_ORIGIN):
    # 构建前替换仅供本地查看的图稿；不能让打包后的 JS 再把原稿嵌回产品。
    styles = {}
    pages = {p: merge_sheets(regular(p), styles) for p in (PUBLIC / 'index.html', PUBLIC / 'practice/index.html')}
    files = {name:regular(PUBLIC/name).read_text('utf-8') for name in SOURCES if name!='paper-art.js'}
    files['paper-art.js'] = "export const paperInk = '';\nexport function studySketch() { return ''; }\n"
    files['exam.js'] = files['exam.js'].replace('/art/listening.webp', '/art/headphones.svg')
    files['embedded-room.js'] = study_host(files['embedded-room.js'], study_origin)
    # 同一个 SVG 图集由 HTML 与运行时图标共用，使用完全相同的指纹，减少浏览器分组请求。
    for static in ('art/controls.svg', 'icon.svg', 'art/reading.woff'):
        digest = hashlib.sha256(source_bytes(PUBLIC / static)).hexdigest()[:16]
        old = '/' + static + ('?v=jade' if static == 'icon.svg' else '')
        for group in (styles, files, pages):
            for name in group:
                group[name] = group[name].replace(old, '/'+static+'?v='+digest)
    # 懒加载的样式和 PDF 主脚本、worker 也必须与当前版本匹配。
    versions = {name:hashlib.sha256(source_bytes(PUBLIC/name)).hexdigest()[:16]
                for name in ASSETS if name.endswith(('.mjs','.css')) or name.startswith('vendor/') and name.endswith(('.js','.json'))}
    # Worker 与它的 Wasm 必须指向同一版本。磁盘上只保留一次预压缩，浏览器地址保持标准扩展名。
    versions['vendor/harper.wasm'] = hashlib.sha256(source_bytes(PUBLIC/'vendor/harper.wasm.gz')).hexdigest()[:16]
    command = ['node', str(regular(ROOT / 'deploy/build-client.mjs'))]
    built = subprocess.run(command, input=json.dumps({'files': files, 'styles': styles,'versions':versions}).encode(),
                           stdout=subprocess.PIPE, check=True)
    output = json.loads(built.stdout)
    assets = {k: base64.b64decode(v, validate=True) for k, v in output["output"].items()}
    if not all(re.fullmatch(r'(?:ty-[\w-]+\.(?:js|css)|app\.js|desk\.js|embedded-room\.js)', name) for name in assets):
        raise ValueError("前端构建生成了未知文件")
    for page in pages:
        entries = ['embedded-room.js'] if page.parent.name == 'practice' else ['app.js','embedded-room.js']
        deps = dict.fromkeys(name for entry in entries for name in output['imports'][entry])
        if not deps.keys() <= assets.keys():
            raise ValueError("入口引用了未打包的模块")
        preload = ''.join(f'<link rel="modulepreload" href="/{name}">' for name in deps)
        # 排在主题脚本和入口之后，避免 HTTP/1.1 下小块先占满 6 个连接，延后首屏。
        pages[page] = pages[page].replace('</head>', preload+'</head>')
    return pages, assets


def entry_html(file, study_origin=DEFAULT_STUDY_ORIGIN):
    # 公网会把同一地址的 CSS / JS 缓存四小时。让入口引用内容指纹，
    # 避免旧访客拿到新页面结构与旧布局，iframe 因此退回浏览器默认尺寸。
    def version(match):
        name = match["url"]
        # 分包文件名本身包含哈希。多加查询参数会和模块内的相对 import 形成两个 URL，首屏重复下载。
        if re.fullmatch(r'/ty-[\w-]+-(?:[A-Z0-9]{8}|[a-f0-9]{16})\.js', name):
            return match[0]
        asset = PUBLIC / name[1:] if name.startswith("/") else file.parent / name
        data = client(study_origin)[1].get(asset.name)
        if data is None and asset.relative_to(PUBLIC).as_posix() not in ASSETS:
            raise ValueError(f'入口引用未核准的资源 {name}')
        digest = hashlib.sha256(data if data is not None else regular(asset).read_bytes()).hexdigest()[:16]
        return f'{match["attr"]}="{name}?v={digest}"'

    return re.sub(r'\b(?P<attr>href|src)="(?P<url>(?:/|\./)[\w./-]+\.(?:js|css))"',
                  version, client(study_origin)[0][file])


def content_for(file, cet, study_room=False, exclude_noncommercial=False, study_origin=DEFAULT_STUDY_ORIGIN):
    relative = file.relative_to(ROOT).as_posix()
    if relative == 'server.mjs':
        return study_host(source_bytes(file).decode("utf8"), study_origin).encode()
    if file.parent in (PUBLIC,PUBLIC/'practice') and file.name in client(study_origin)[1]:
        return client(study_origin)[1][file.name]
    # 两个入口读取同一发布标记，防止做完题后出现尚未就绪的跨站链接。
    gate = '' if study_room else ' data-study-room="pending"'
    if relative == 'public/legal.html':
        html = source_bytes(file).decode('utf8')
        # 许可页没有主应用的合并样式，内联同一份主题变量，离线阅读仍保留所选外观。
        palette = source_bytes(PUBLIC / 'notebook-palette.css').decode('utf8')
        html = html.replace('<link rel="stylesheet" href="/notebook-palette.css">', '<style>' + palette + '</style>')
        for section, enabled in (('CET',cet),('UBC',not exclude_noncommercial),('STUDY_ROOM',study_room)):
            pattern = rf'<!-- BEGIN {section} -->(.*?)<!-- END {section} -->'
            html, count = re.subn(pattern, r'\1' if enabled else '', html, flags=re.S)
            if count != 1:
                raise ValueError(f'缺少许可说明分区 {section}')
        return (study_host(html, study_origin) if study_room else html).encode()
    if relative in ('public/index.html','public/practice/index.html') and entry_html(file, study_origin).count('<html lang="zh-CN">') != 1:
        raise ValueError(f'无法准确注入发布标记 {relative}')
    if relative == "public/practice/index.html":
        return entry_html(file, study_origin).replace('<html lang="zh-CN">', f'<html lang="zh-CN"{gate}>').encode()
    if relative == "public/index.html":
        html = entry_html(file, study_origin)
        edition = "cet" if cet else "open"
        if not cet:
            if html.count('class="brand" href="#papers"') != 1:
                raise ValueError("题库首页入口已变化")
            html = (html.replace('class="brand" href="#papers"', 'class="brand" href="#bank"')
                    .replace('听页 · 大学英语四六级真题', '听页 · 英语听力练习')
                    .replace('练习大学英语四、六级真题。整卷作答后定位听力原句，独立重练阅读错题，复习从原文收藏的生词。',
                             '听真实对话，逐句精听、核对原文，复习从材料中收藏的生词。'))
        return html.replace('<html lang="zh-CN">', f'<html lang="zh-CN" data-public-edition="{edition}"{gate}>')\
            .replace("/art/listening.webp", "/art/headphones.svg").encode()
    if relative == "public/exam.js":
        return file.read_text("utf-8").replace("/art/listening.webp", "/art/headphones.svg").encode()
    if relative == "public/paper-art.js":
        # 空状态组件会自动使用已有的开源图标。本站只在本机保留原作裁片。
        return b"export const paperInk = '';\nexport function studySketch() { return ''; }\n"
    return source_bytes(file)


def add_bytes(archive, name, data):
    info = tarfile.TarInfo(name)
    info.size = len(data)
    info.mode = 0o644
    archive.addfile(info, BytesIO(data))


def add_cet(put, reuse=None):
    def add_asset(source, name):
        content = source_bytes(source)
        if reuse is None:
            put(name, content)
        else:
            # 增量包只记录经验证的原声和原卷。安装时还需验证目标机器上已有文件的长度及完整哈希。
            if name in reuse:
                raise ValueError(f'重复资源 {name}')
            reuse[name] = [len(content), hashlib.sha256(content).hexdigest()]
    # 站点所有者确认本次授权覆盖这 12 个考期、配套材料及 2020 示范卷。
    periods = "2021-12 2022-06 2022-09 2022-12 2023-03 2023-06 2023-12 2024-06 2024-12 2025-06 2025-12 2026-06".split()
    ids = {f"cet{level}-{period}-{number}" for level in (4, 6) for period in periods for number in (1, 2, 3)}
    papers = ROOT / "private-papers"
    catalog = [r for r in json.loads(source_bytes(papers/"catalog.json")) if r["id"] in ids]
    if len(catalog) != len(ids) or {r["id"] for r in catalog} != ids:
        raise ValueError("72 份试卷目录不完整")
    rows = {p["id"]: p for p in catalog}
    assets = set()
    for paper in sorted(ids):
        data = source_bytes(papers/(paper+".json"))
        checked = json.loads(data)
        if checked["id"] != paper or len(checked["reading"]["keys"]) != 30:
            raise ValueError(f"阅读题数或卷号异常 {paper}")
        listening = checked["listening"]
        count = len(listening.get("keys") or {})
        if count not in (0, 25) or sum(len(b["questions"]) for b in listening.get("blocks") or []) != count:
            raise ValueError(f"听力题数与答案数不符 {paper}")
        rows[paper]["hasListening"] = count == 25
        if count:
            material = listening.get("materialPaper") or paper
            if material not in ids or checked.get("lessonId") != material+"-full" or material[:-1] != paper[:-1]:
                raise ValueError(f"录音与考期不符 {paper}")
            rows[paper]["material"] = material
        assets.update(re.findall(r'/paper-files/([a-f0-9]{40,64}\.(?:pdf|mp3|md))', data.decode("utf-8")))
        put(f"published-papers/{paper}.json", data)
    put("published-papers/catalog.json", json.dumps(catalog).encode())
    for asset in sorted(assets):
        add_asset(papers/"assets"/asset, "published-papers/assets/"+asset)

    for group in ("cet", "five4", "five6"):
        directory = ROOT / "private-content" / group
        audio_files = set()
        included = 0
        for file in sorted(directory.glob("*.json")):
            if group == "cet":
                if file.stem not in {"2020-12-full", "2020-12-news-1", "2020-12-news-2", "2020-12-news-3"}:
                    continue
            elif file.stem.removesuffix("-full") not in ids:
                continue
            data = json.loads(source_bytes(file))
            original = data["audio"]["src"]
            filename = Path(original).name
            if original != f"/private-content/{group}/{filename}" or not filename.endswith(".mp3"):
                raise ValueError(f"请核对录音路径 {file.name}")
            data["audio"]["src"] = f"/content/{group}/{filename}"
            data["source"]["public"] = True
            data["source"]["rights"] = "本站依据站点所有者确认的公开分发授权提供本套练习。试题、录音和配套资料的权利归原权利人。"
            audio_files.add(filename)
            included += 1
            put(f"public/content/{group}/{file.name}",
                      json.dumps(data, ensure_ascii=False, separators=(",", ":")).encode())
        if included != (4 if group == "cet" else 21):
            raise ValueError(f"题组数量异常 {group}: {included}")
        for name in sorted(audio_files):
            add_asset(directory/name, f"public/content/{group}/{name}")
def build(output, cet, study_room=False, exclude_noncommercial=False, reuse_assets=False, study_origin=None):
    study_origin = validated_origin(study_origin, study_room)
    if reuse_assets and not cet:
        raise ValueError('只有真题版支持复用已核对的素材')
    if exclude_noncommercial and not cet:
        raise ValueError("仅含非商业授权练习的版本不支持排除这些练习")
    client.cache_clear()
    approved.cache_clear()
    if os.path.lexists(output):
        raise FileExistsError(output)
    svg = ET.fromstring(source_bytes(PUBLIC / "art/controls.svg"))
    ns = "{http://www.w3.org/2000/svg}"
    symbol = next(x for x in svg.iter(ns+"symbol") if x.get("id") == "studio")
    ET.register_namespace("", ns[1:-1])
    icon = ET.Element(ns + "svg", {"viewBox": symbol.get("viewBox"), "fill": "#736d62"})
    icon.extend(symbol)
    # 排他创建在清理范围之外，已有发布包不会因重试被覆盖或删除。
    with TemporaryDirectory(dir=output.parent) as stage:
        packet=Path(stage)/"listen.tar.gz"
        # 固定 gzip 时间戳，便于独立重建比对并核验交付物。
        with packet.open('xb') as stream, gzip.GzipFile(fileobj=stream, mode='wb', filename='', mtime=0, compresslevel=1) as gz, tarfile.open(fileobj=gz, mode="w") as archive:
            index = {}
            lesson_seconds = {}
            def put(name, data):
                if name in index:
                    raise ValueError(f'重复发布文件 {name}')
                if name.startswith("public/content/") and name.endswith(".json"):
                    lesson=json.loads(data)
                    if lesson["id"] in lesson_seconds:
                        raise ValueError("听力题组编号重复")
                    lesson_seconds[lesson["id"]]=lesson["audio"]["duration"]
                index[name] = [len(data), hashlib.sha256(data).hexdigest()]
                add_bytes(archive, name, data)

            for file in public_files(exclude_noncommercial):
                put(file.relative_to(ROOT).as_posix(), content_for(file, cet, study_room, exclude_noncommercial, study_origin))
            for name, data in sorted(client(study_origin)[1].items()):
                if name.startswith("ty-"):
                    if (PUBLIC/name).exists():
                        raise ValueError(f"生成资源与源文件重名 {name}")
                    put("public/"+name, data)
            if study_room:
                put(".study-room-enabled", b"1\n")
            put("public/art/headphones.svg", ET.tostring(icon, encoding="utf-8"))
            if reuse_assets:
                reuse = {}
                add_cet(put, reuse)
                if len(reuse) != 180:
                    raise ValueError('复用清单中的原卷或原声数量不符')
                if index.keys() & reuse.keys():
                    raise ValueError("复用文件与新文件重名")
                index.update(reuse)
                add_bytes(archive, ".listen-reuse.json", json.dumps(reuse, sort_keys=True).encode())
            elif cet:
                add_cet(put)
            # 一律从本次实际写出的题组反推波形白名单，防止把其他发行范围的波形一并带出。
            for name,hz,tolerance in [("shadow-peaks",50,35),("shadow-pitch",16,12)]:
                filename="service/"+name+".json"
                bank=json.loads(source_bytes(ROOT/filename))
                peaks={}
                for key,duration in sorted(lesson_seconds.items()):
                    value=bank.get(key)
                    if not value or abs(len(base64.b64decode(value,validate=True))-duration*hz)>=tolerance:
                        raise ValueError("请用 shadow-tools 更新原声 "+name+" "+key)
                    peaks[key]=value
                put(filename, json.dumps(peaks,sort_keys=True,separators=(",",":")).encode())
            # 全量和增量包还原成同一组文件。强校验值也用于断点续播，避免服务进程每次读完整段原声。
            manifest = {"format": "tingye-release-v1", "edition": "cet" if cet else "open",
                        "studyOrigin": study_origin if study_room else "",
                        "studyRoom": study_room, "openLessons": not exclude_noncommercial, "files": index}
            add_bytes(archive, "service/release-index.json",
                      json.dumps(manifest, sort_keys=True, separators=(",", ":")).encode())
        # 系统提前终止构建也不会留下同名半包，Windows 和 Linux 均禁止覆盖既有版本。
        if os.name=="nt":
            packet.rename(output)
        else:
            os.link(packet, output)


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("output", type=Path, help="新建的 .tar.gz 路径")
    parser.add_argument("--cet", action="store_true", help="加入已获本站公开分发授权的真题与 2020 示范卷")
    parser.add_argument("--study-room", action="store_true", help="启用已就绪的公开研习室入口")
    parser.add_argument("--study-origin", help="独立测试用的 HTTPS 子域，仅配合 --study-room 使用")
    parser.add_argument("--reuse-assets", action="store_true", help="增量包，需用同批已发布的原卷和原声验证还原")
    parser.add_argument("--exclude-noncommercial", action="store_true", help="移除 CC BY-NC-SA 练习，仅用于单独审查拟收费版本")
    args = parser.parse_args()
    build(args.output, args.cet, args.study_room, args.exclude_noncommercial, args.reuse_assets, args.study_origin)
