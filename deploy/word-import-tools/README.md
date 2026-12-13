# 生词导入

在生词本选择「导入词表」。选择本机文件后核对编码、分隔符和列。勾选「首行是标题」会跳过第一条记录。预览只展示准备新增的词条，翻页可看其余内容，「将跳过」可查看原因和示例记录序号。确认前不会写入生词本。

## 兼容范围

- 支持 CSV、TSV、两列纯文本、听页导出的 CSV 和 Anki TXT。Excel 文件需要先另存为 CSV。本入口不处理 APKG 卡包。
- 支持 UTF-8、GB18030、带 BOM 的 UTF-16，识别不准确时可以手动切换。优先使用文件指定的分隔符，再根据表头及列数判断制表符、逗号、分号、竖线或空格。纯文本中多个英文词连写时优先按中文释义的起点分隔。纯英文释义与短语同时出现时，请用制表符分栏。
- 英文、释义各占一列。每批最多 4 MiB、5,000 条数据、32 列，另有限制物理行和分隔符数量的保护。单词最长 120 个字符，释义最长 240 个字符。释义可以有引号、逗号或换行。单词含换行、缺失字段、保留名称、疑似未转义公式和不一致的列会在预览时跳过。
- 只接收英文和释义。Anki 的 HTML 按纯文本处理，不加载链接、音频和图片。听页 TXT 附带的独立材料标题会从卡片背面分离。导入文件不会恢复排程、原句位置或其他学习笔记。跨设备保留这些数据请用学习中心的学习备份。
- 同词按去除首尾空格、忽略英文大小写和 Unicode 规范等价判断。文件中首条合规记录优先，生词本已有释义和复习排程优先。确认时在主站原存储锁内再次排除其他标签页新建的词条，批量写一次。遇到浏览器容量不足可保留预览重试。关闭弹窗会阻止仍在等待写锁的提交。

## 源码与许可

入口为 `public/word-import.js` 和按需加载的 `public/word-import.css`。主站负责打开弹窗及 `commitBatch(entries, canWrite)` 持久化。

使用 [Papa Parse](https://github.com/mholt/PapaParse) 5.7.1 的本地字符串解析核心，MIT，Copyright (c) 2015 Matthew Holt。[完整 MIT 声明](../../public/vendor/papaparse-LICENSE.txt) 与解析器一起随站点发布。选择该版本时核对了 [上游发布记录](https://github.com/mholt/PapaParse/releases)、[官方用法](https://www.papaparse.com/docs)、[安全公告](https://github.com/mholt/PapaParse/security) 和 npm 归档中的更新记录。5.7.1 包含带引号输入的性能修复。

构建脚本使用 Python 3.10+ 标准库。`sources-lock.json` 锁定 npm 归档地址和 SHA-512，构建时额外校验未压缩源码的 SHA-256。只取解析核心、相关常量及辅助函数，保留注释，不引入上游联网下载、Worker、全局对象或导出接口。版本更新需要重新确认提取范围和许可。

## 复建与验收

在听页项目根目录执行。第一条命令下载公开的 npm 归档并生成前端依赖。已在本地保存 `papaparse-5.7.1.tgz` 时，可以直接使用第二条命令离线检查。浏览器检查需要独立测试端口和带 Playwright 的隔离 Python 环境。

```sh
python deploy/word-import-tools/build.py
python deploy/word-import-tools/build.py --archives ./word-import-reference --check
node --test tests/word-import.test.mjs
python tests/browser/word_import.py http://127.0.0.1:18837 ./word-import-qa
```

2026 年 12 月 12 日本机验证通过。7 项 Node 测试覆盖 CSV 和 Anki TXT 往返、乱序列、编码、保留名、公式保护及文件边界。独立无头 Edge 在 320、390、820、1366 像素宽度检查选择文件、取消、映射、分页、读写失败与重试。实际创建过词条和复习记录，使用另一标签页同时新增同名词、占用写锁并取消提交。新增批次只写一次，原释义和复习历史保持不变。浏览器仅允许本机 GET，未使用真实用户文件或生产环境。

离线复建校验通过。`papaparse.mjs` 为 12,724 字节，SHA-256 为 `25b32640fde7cdb7443b5cabbe1c82ea13b8e6ddcc3b0127ce4f25fca4656e5a`。
