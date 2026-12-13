"""只提取 Papa Parse 本地字符串解析核心，不带联网、导出、全局对象或 Blob Worker。"""
import argparse
import base64
import hashlib
import io
import json
from pathlib import Path
import tarfile
import textwrap
import urllib.request

HERE = Path(__file__).resolve().parent
VENDOR = HERE.parents[1] / 'public' / 'vendor'


def build(directory):
    lock = json.loads((HERE / 'sources-lock.json').read_text(encoding='utf-8'))
    name = 'papaparse-5.7.1.tgz'
    item = lock[name]
    if directory:
        data = (directory / name).read_bytes()
    else:
        with urllib.request.urlopen(item['resolved'], timeout=60) as response:
            data = response.read(4 * 1024 * 1024)
    integrity = 'sha512-' + base64.b64encode(hashlib.sha512(data).digest()).decode()
    if integrity != item['integrity']:
        raise ValueError('Papa Parse 文件校验失败')
    with tarfile.open(fileobj=io.BytesIO(data), mode='r:gz') as archive:
        def get(path):
            member = archive.getmember('package/' + path)
            if not member.isfile() or member.size > 128 * 1024:
                raise ValueError(path)
            return archive.extractfile(member).read().decode('utf-8-sig')
        source, license_text = get('papaparse.js'), get('LICENSE')
    # 源码片段和版本一一对应。升级必须重新审阅依赖函数及行范围，避免静默混入网络路径。
    if hashlib.sha256(source.encode()).hexdigest() != '1dd8f1e130eff02124dbdd0ce6542f57b1878af9bd71ce65c7c05f2ac787051e':
        raise ValueError('解析器源码已变化，需要人工核对')
    lines = source.splitlines()

    def part(first, last):
        return textwrap.dedent('\n'.join(lines[first-1:last]))

    module = '\n\n'.join([
        part(1, 6),
        '// 仅保留本地字符串解析核心。完整 MIT 许可见 papaparse-LICENSE.txt。',
        'const Papa = {};\n' + part(67, 68), part(94, 99), part(1883, 1886),
        part(1349, 1765), 'export {Parser};',
    ]) + '\n'
    return {'papaparse.mjs':module.encode(), 'papaparse-LICENSE.txt':license_text.encode()}


if __name__ == '__main__':
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('--archives', type=Path, help='离线读取已下载的 npm 归档目录')
    parser.add_argument('--check', action='store_true', help='比对发布文件，不改写')
    args = parser.parse_args()
    for filename, content in build(args.archives).items():
        path = VENDOR / filename
        if args.check:
            if path.read_bytes() != content:
                raise ValueError(filename + ' 与可复建版本不同')
        else:
            path.write_bytes(content)
        print(filename, len(content), hashlib.sha256(content).hexdigest())
