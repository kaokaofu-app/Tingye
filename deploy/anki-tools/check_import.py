"""使用官方 Anki 内核验证离线测试样本。测试依赖不随听页发布。"""
import argparse
from html import unescape
from importlib.metadata import version
import os
from pathlib import Path
import sys
from tempfile import TemporaryDirectory


def block_connections(event, _args):
    if event in ('socket.connect', 'socket.getaddrinfo'):
        raise RuntimeError('导入检查必须离线运行')


def run(fixtures, runtime, width):
    package, filtered, text = (
        fixtures / f'cards-{width}.apkg', fixtures / f'filtered-{width}.apkg', fixtures / f'cards-{width}.txt'
    )
    if not all(p.is_file() and p.stat().st_size < 65536 for p in (package, filtered, text)):
        raise ValueError('请先用 tests/browser/anki_export.py 生成小型测试样本')
    if not (runtime/'anki/collection.py').is_file():
        raise ValueError('请指定隔离安装的官方 Anki Python 包目录')
    sys.addaudithook(block_connections)
    sys.path.insert(0, str(runtime))
    if version('anki') != '26.11':
        raise ValueError('此回归脚本对应 Anki 26.11')
    with TemporaryDirectory(dir=fixtures, prefix='anki-offline-') as temp:
        # 使用独立目录和全新的临时库，不打开用户的桌面配置、账号或卡片库。
        for key in ('HOME','USERPROFILE','APPDATA','LOCALAPPDATA','TMP','TEMP','XDG_DATA_HOME','XDG_CONFIG_HOME'):
            os.environ[key] = temp
        from anki.collection import Collection
        from anki.import_export_pb2 import ImportAnkiPackageOptions, ImportAnkiPackageRequest, ImportCsvRequest
        from anki.lang import set_lang

        for language in ('zh-CN', 'en-US'):
            set_lang(language)
            for kind in ('apkg','txt'):
                folder = Path(temp)/language/kind
                folder.mkdir(parents=True)
                col = Collection(str(folder/'collection.anki2'))
                try:
                    if kind == 'apkg':
                        def ingest(path):
                            return col.import_anki_package(ImportAnkiPackageRequest(
                                package_path=str(path), options=ImportAnkiPackageOptions()
                            ))
                        assert len(ingest(package).log.new) == 2
                        assert not ingest(package).log.new
                        assert not ingest(filtered).log.new
                    else:
                        metadata = col.get_csv_metadata(str(text), None)
                        assert metadata.is_html and list(metadata.global_notetype.field_columns) == [1,2]
                        assert metadata.tags_column == 0
                        request = ImportCsvRequest(path=str(text), metadata=metadata)
                        assert len(col.import_csv(request).log.new) == 2
                        assert not col.import_csv(request).log.new
                    assert col.card_count() == col.note_count() == 2
                    assert col.decks.id_for_name('听页 · 生词') is not None
                    assert not col.db.scalar('select count(*) from revlog')
                    notes = {}
                    for fields,tags in col.db.all('select flds,tags from notes'):
                        term, *rest = fields.split('\x1f')
                        assert tags.strip() == '听页'
                        assert '<img' not in fields and '[sound:' not in fields
                        notes[term] = unescape(' '.join(rest))
                    assert notes['commuter'].strip() == '通勤者'
                    assert '中文 <img src=x> & "释义" [sound:x] [latex] {{Front}}' in notes['#include']
                    assert '第一篇 · 引号 " 与 <标题>' in notes['#include']
                    for cid in col.find_cards(''):
                        card = col.get_card(cid)
                        assert card.question().strip()
                        assert any(x in card.answer() for x in ('通勤者', '中文'))
                    print(language, kind, '2 cards, no duplicates, both faces OK')
                finally:
                    col.close()


if __name__ == '__main__':
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('fixtures', type=Path)
    parser.add_argument('runtime', type=Path)
    parser.add_argument('--width', type=int, default=390)
    args=parser.parse_args()
    run(args.fixtures.resolve(), args.runtime.resolve(), args.width)
