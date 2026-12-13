# 听页美式发音标注

## 用户能看到什么

在听力原文点词、编辑生词或复习单词时，可以看到美式音素、音节数和重读位置。实线表示主重读元音，点线表示次重读元音，文字同时给出音节位次。拼写练习核对前不显示答案相关读音。词典没有记录的单词和短语留空，已有原声播放路径保持独立。

每个词形按词典原顺序展示所有不同读法。例如 `read` 有两个元音不同的读法，`record` 有三种候选读法。词典没有提供逐句词性消歧，选择读法仍需结合题目原声。标注是美式宽式音素，不能反映每位说话人的口音、语流连读和实际语速。

## 来源与选择

唯一发布的数据来源为 Carnegie Mellon University 的 [CMUdict](https://github.com/cmusphinx/cmudict/tree/74790861f652b15e4ac49015a90074ad62a27690)。锁定提交 `74790861f652b15e4ac49015a90074ad62a27690`，采用 BSD 两项再分发条件。版权声明为 Copyright (C) 1993-2015 Carnegie Mellon University。随产品保留 [完整版权、再分发条件和免责声明](../../public/vendor/pronunciation-LICENSE.txt)，上游 [README](https://github.com/cmusphinx/cmudict/blob/74790861f652b15e4ac49015a90074ad62a27690/README) 也明确说明商业用途。

- 本项目已有 [ECDICT](https://github.com/skywind3000/ECDICT) 的释义词典。对固定版本源文件核查，15,269 个题库词形中有 10,738 个小写精确匹配的非空音标。该列以英式为主，且包含不同年代的记号，未用于此处的美式音标。
- 对照过 [ipa-dict 的美式数据](https://github.com/open-dict-data/ipa-dict/blob/972cd67dd5f96bc5660e28070cde26e3928abcd7/data/en_US.txt)。该数据对 `study`、`up` 等词的元音标法与本项目需要区分的强弱读不同，未纳入发布或构建依赖。
- 直接保存 CMUdict 的 ARPABET 音素序列与重音数字。显示时按 [CMU 和 IPA 的对应关系](https://roch.sdsu.edu/cs682/slides/IPA-CMU-TIMIT-Phoneset.pdf) 使用通用美式宽式符号。`AH0`、`ER0` 分别显示为 ə、ɚ，重读的 AH、ER 显示为 ʌ、ɝ。元音的数字 0、1、2 对应非重读、主重读、次重读，见 [CMUdict 标注约定](https://www.nltk.org/_modules/nltk/corpus/reader/cmudict.html)。
- 每个带标记的元音核计一个音节，双元音也只计一次。不根据拼写或原形生成读音，不猜辅音归属和音节边界，也不生成录音。`hmm`、`mm`、`shh` 等仅有辅音的感叹词因无可核对的标记而省略。

## 复建与验证

在 `sites/listening-desk` 根目录执行。要求 Python 3.10+ 和本地已授权的完整题库。构建复用 `deploy/learning-tools/build-lexicon.py` 的词项范围，JSON 仅保存命中的词形与音素，不复制试题和原句。

```sh
python -B deploy/pronunciation-tools/build.py
python -B deploy/pronunciation-tools/build.py --archives ./cmudict-reference --check
node --test tests/pronunciation.test.mjs
python tests/browser/pronunciation.py http://127.0.0.1:18839 ./phonetics-qa
```

第一条命令按 `sources-lock.json` 中的四个官方链接获取并核验原始文件。离线复建使用 `--archives` 指向含 `cmudict.dict`、`cmudict.phones`、`cmudict.symbols`、`LICENSE` 的目录。保留上游原始换行，校验不通过时构建会停止。传入 `--check` 只比较文件，不改写。浏览器验证要求本机测试服务与 Playwright、Edge。

2026 年 12 月 12 日的本机结果如下。

| 指标 | 验证结果 |
| --- | --- |
| 听力和阅读中的不同词形 | 15,269 |
| 可显示的词形 | 13,504 |
| 有多种候选的词形 | 2,120 |
| 唯一音素序列总数，按词形分别计数 | 15,872 |
| JSON 字节数 | 494,110，Gzip 测量为 112,796 |
| JSON SHA-256 | `5f08fa658c383a73d9f67ff09ec7c73029e58d7daff8c8fcfbf56a31cd80b8d3` |
| 验收 | 离线复建一致。4 项 Node 测试遍历全部音素序列，保留原重音数字。 |

使用独立静音 Edge 在 320、390、820、1366 像素宽度验证原文查词、生词编辑、翻卡、拼写核对前隐藏和核对后显示。验证了快速切换输入、陌生词、短语、多个读法、词典临时不可用后重新载入，正常情况下每个页面只按需请求一次同源静态词典。全过程拦截外联，未发生音频播放请求。结果限于本机开发版和测试视口。
