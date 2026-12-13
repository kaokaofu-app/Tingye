# 听页生词卡导出

在生词本右上角点「导出 Anki」。有搜索词或启用「待复习」时，导出的是当前筛选的所有词条，包括还没有滚动加载的部分。旁边的「导出 CSV」仍然导出全部生词。

建议先用「下载卡包」，然后用 Anki 打开 `.apkg`。牌组名为「听页 · 生词」。卡片正面显示英文，背面显示释义和可选的材料标题。Anki 导入时请核对是否更新已有笔记，尤其是你在 Anki 中自行修改过释义的情况。[Anki 牌组导入说明](https://docs.ankiweb.net/manual/importing/packaged-decks)

不支持打包的浏览器可以选「下载 TXT」。在 Anki 中选择两字段的基础卡片，允许 HTML，并确认第 1、2 列分别对应正面、背面。此文件包含 UTF-8 格式的制表符、卡片类型、牌组、标签与 HTML 预设。省去固定列名可避免中英文模板把释义错当成标签。TXT 按首字段匹配，若已有同名词条，请留意导入时的重复项处理选项。两种文件任选其一即可，交叉导入会创建不同类型的卡片。[Anki 文本导入说明](https://docs.ankiweb.net/manual/importing/text-files)

## 数据和兼容性

- `public/wordbook.js` 在打开弹窗时取得筛选快照。`public/anki-export.mjs` 只取英文、释义、材料标题，去掉控制字符并转义 HTML、媒体及模板标记。重复和缺失字段的条目有跳过计数。
- 不上传词条。导出文件不含音频、个人笔记、会话、密钥和听页复习排程。导出的文件是明文内容，请保存在可信设备上。Anki 端导入及云同步由用户控制。
- 仅在用户点击「下载卡包」后加载同源 `public/vendor/anki-worker.mjs`。使用参数绑定生成 SQLite 兼容库，压缩包只含 `collection.anki2` 与空的 `media` 清单。Anki 专属模板和按规范化词条计算的稳定标识便于重复导入，不以筛选顺序或释义作为身份。
- 需要安全上下文和 Web Worker。超出 10,000 张或转义后 4,000,000 个 UTF-16 代码单元时，可直接导出 TXT，或缩小筛选范围后再打包。生成超时为 60 秒。关闭弹窗取消计算，失败可重试。
- 实测使用浏览器内置的 Web Crypto，构建选择 sql.js 纯 JavaScript 分发版，无需放宽网站脚本策略。上游已将该分发版标记为弃用，当前版本执行时会输出弃用提醒。后续升级如果需要 WebAssembly，应重新评估仅限专用 Worker 的权限和兼容性，保留文本导出。

## 复建

在 `sites/listening-desk` 根目录执行。使用 Python 3.10+、Node.js 与 `practice-ui` 锁定的 esbuild。发布包已带生成文件，使用网站无需安装工具。首次准备构建器可按现有工程执行 `npm ci --prefix practice-ui`。

```sh
python deploy/anki-tools/build.py
python deploy/anki-tools/build.py --check
```

默认只获取 `sources-lock.json` 列出的公开文件，并在读取源码前校验文件散列。下载中断、归档不符或上游许可发生变化时构建会停止。离线复建可以预先将锁文件里的三个原始文件按键名放入同一目录，保留原始字节及换行符。构建器不会安装这些归档，也不执行它们的安装脚本。

```sh
python deploy/anki-tools/build.py --archives ./anki-reference --check
```

去掉 `--check` 可以重新生成 `public/vendor/anki-worker.mjs` 和 `public/vendor/anki-LICENSE.txt`。修改导出逻辑应编辑 `worker.mjs` 后重建，勿直接编辑压缩文件。更新版本时需同步锁文件、构建器中的版本号、许可和兼容测试。

### 依赖及许可

随站点发布的 [anki-LICENSE.txt](../../public/vendor/anki-LICENSE.txt) 完整保留各项许可原文、版权信息及 sql.js 的 AUTHORS。以下标记用于交接核对。

| 组件 | 用途 | 许可与署名 |
| --- | --- | --- |
| [sql.js 1.17.0](https://github.com/sql-js/sql.js/releases/tag/v1.17.0) | 纯 JavaScript SQLite，实测库标头 3.54.1 | MIT，Copyright (c) 2017 sql.js authors，另保留上游附带的 Ryusei Yamaguchi 声明 |
| [fflate 0.8.4](https://github.com/101arrowz/fflate/releases/tag/v0.8.4) | 本地 ZIP 压缩 | MIT，Copyright (c) 2026 Arjun Barrett |
| [genanki](https://github.com/kerrickstaley/genanki/blob/main/LICENSE.txt) | 兼容格式表结构参考，不加载 Python 代码 | MIT，Copyright (c) 2017 Kerrick Staley |

[官方 Anki Python 包](https://pypi.org/project/anki/26.11/) 只用于外部临时目录的离线验收，不随听页分发。构建不依赖它。升级前应复核 [sql.js 公告](https://github.com/sql-js/sql.js/security) 和 [fflate 公告](https://github.com/101arrowz/fflate/security)。

## 验收与记录

用安装了 Playwright 的 Python 3.12 及 Edge，在仅限本机访问的开发站执行。将端口换成实际测试端口。测试目录应在对外服务的根目录以外，仅用于合成样本。

```sh
python tests/browser/anki_export.py http://127.0.0.1:18835 ./anki-qa
python -m pip install --target ./anki-runtime-26 --only-binary=:all: anki==26.11
python -I -B deploy/anki-tools/check_import.py ./anki-qa ./anki-runtime-26 --width 390
```

2026 年 12 月 12 日在独立 Edge 测试配置下执行，禁止外联与音频外放。以下结果来自本机开发站，未对线上环境操作。

- 320、390、820、1366 像素宽度均可完成 CSV、TXT、APKG 下载。实际模拟了 Worker 加载失败、重试、关闭取消、筛选、空词本与未补全词条。导出前后本机生词数据一致。
- Python 对 ZIP 成员、SQLite 完整性、字段与排程做了检查。官方 Anki 26.11 在中英文临时库中分别导入两种格式，均得到 2 张卡片，重复导入未增加卡片。再导入筛选后的 APKG 也没有重复。正反面均能正常渲染，特殊字符保持文字含义。
- 本机合成样本单次观察，250、1,000、10,000 张卡分别耗时约 288、317、636 毫秒。速度取决于设备与内容长度，未在真实 iPhone、Android 或不同版本的 Anki 客户端上验证。
- 通过离线复建 `--check`。Worker 大小 1,402,154 字节，SHA-256 为 `754e2fa9b82d604d9084aa72a329f43c9e8ffee24dbf1111788d4388bbfaee1f`。许可文件大小 4,699 字节，SHA-256 为 `372e8bf1e9569f21468621e1095a5c0b71409fe3b774bdebfb5263c3a5c7644d`。
