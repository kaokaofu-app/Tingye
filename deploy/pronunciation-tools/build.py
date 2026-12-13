"""按当前听力与阅读词项精确筛选 CMUdict，不从拼写生成读音。"""
import argparse
import base64
from collections import defaultdict
import gzip
import hashlib
from importlib.util import module_from_spec, spec_from_file_location
import json
from pathlib import Path
import re
import urllib.request

HERE = Path(__file__).resolve().parent
BASE = HERE.parents[1]
VENDOR = BASE / 'public' / 'vendor'
LOCK = json.loads((HERE/'sources-lock.json').read_text(encoding='utf-8'))


def source(name,directory):
    item = LOCK[name]
    if directory:
        raw = (directory/name).read_bytes()
    else:
        with urllib.request.urlopen(item['resolved'],timeout=150) as response:
            raw = response.read(6*1024*1024)
    if 'sha256-'+base64.b64encode(hashlib.sha256(raw).digest()).decode() != item['integrity']:
        raise ValueError(f'{name} 来源校验失败')
    return raw.decode('utf-8')


def corpus():
    # 与英汉查词复用同一分词范围，只取现有题库词形，忽略其他通用词和原句。
    spec = spec_from_file_location('exam_lexicon',BASE/'deploy/learning-tools/build-lexicon.py')
    module = module_from_spec(spec)
    spec.loader.exec_module(module)
    return module.corpus()[0]


def build(directory):
    words = corpus()
    phones = dict(line.split() for line in source('cmudict.phones',directory).splitlines())
    alphabet = set(source('cmudict.symbols',directory).splitlines())
    data = defaultdict(list)
    omitted = set()
    for line in source('cmudict.dict',directory).splitlines():
        fields = line.partition(' #')[0].split()
        if not fields:
            continue
        # 数字括号是同一拼写的候选序号，不含词性和具体语境。
        token = re.sub(r'\(\d+\)$','',fields[0])
        if token not in words or not re.fullmatch(r"[a-z]+(?:[-'][a-z]+)*",token):
            continue
        nuclei = 0
        for phone in fields[1:]:
            stem = phone.rstrip('012')
            stressed = phone != stem
            if phone not in alphabet or stem not in phones or (phones[stem]=='vowel') != stressed:
                raise ValueError(f'{token} 的音素或重音标注无效')
            nuclei += int(stressed)
        if not nuclei:
            # hmm、mm、shh 等感叹词只有辅音，缺乏可直接读取的音节计数。
            # 如果同形词有一条无法核实，整项略过，不隐去候选后假称只有一种读音。
            omitted.add(token)
            continue
        seq = ' '.join(fields[1:])
        if seq not in data[token]:
            data[token].append(seq)
    for key in omitted:
        data.pop(key,None)
    if 'study' not in data or len(data.get('read',[])) != 2:
        raise ValueError('缺少校验词条，请检查题库完整性和来源版本')
    revision = LOCK['cmudict.dict']['version']
    payload = dict(version=1,source='CMUdict',revision=revision,entries=dict(sorted(data.items())))
    notice = ('听页美式发音词典 · The Carnegie Mellon Pronouncing Dictionary\n'
              'https://github.com/cmusphinx/cmudict/tree/'+revision+'\n'
              '仅筛选现有题库中的词形，保留原音素序列及重音数字。重音位置和音节数量按词典计算。\n\n'
              +source('LICENSE',directory))
    print('corpus',len(words),'matched',len(data),'variants',sum(map(len,data.values())),
          'multiple',sum(len(rows)>1 for rows in data.values()),'no-vowel',len(omitted))
    return {'pronunciation-v1.json':(json.dumps(payload,separators=(',',':'))+'\n').encode('utf-8'),
            'pronunciation-LICENSE.txt':notice.encode('utf-8')}


if __name__ == '__main__':
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('--archives',type=Path,help='仅使用本地 CMUdict 目录，不联网')
    parser.add_argument('--check',action='store_true',help='校验而不改写文件')
    args = parser.parse_args()
    for filename,raw in build(args.archives).items():
        path = VENDOR / filename
        if args.check:
            if path.read_bytes() != raw:
                raise ValueError(filename+' 与可复建版本不同')
        else:
            path.write_bytes(raw)
        print(filename,len(raw),'gzip',len(gzip.compress(raw,mtime=0)),hashlib.sha256(raw).hexdigest())
