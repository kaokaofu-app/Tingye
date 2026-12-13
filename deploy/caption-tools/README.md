# 本地精听的字幕解析器

上游为 [Vidstack Captions](https://github.com/vidstack/captions)，NPM 包为 [media-captions 1.0.4](https://www.npmjs.com/package/media-captions/v/1.0.4)。该版本对应上游的 next 通道，不能用无版本号的 latest 代替。锁文件记录了来源和完整性。无运行时 NPM 依赖，打包版只提供 SRT 和 WebVTT 的解析能力。

## 离线构建

在听页目录执行 `node deploy/caption-tools/build.mjs`。构建会直接读取 source 内的上游发行文件，并逐份核对 SHA-256。使用项目已有的 practice-ui/node_modules/esbuild。无需连接 CDN、npm 或 GitHub。离线发布包已含静态产物，用户电脑不需要 Node 构建工具。

如需重新核对锁文件和上游内容，可以在联网构建机上执行以下命令。

```sh
npm ci --prefix deploy/caption-tools --ignore-scripts
node deploy/caption-tools/build.mjs --verify-npm
node --test tests/local-listening.test.mjs
```

source 下的 LICENSE、index.js、srt-parser.js 和 errors.js 分别来自发行包的 LICENSE 与 dist/prod。上游的解析接口沿用原逻辑，采用其纯文本 Cue 类型。打包剔除远程加载、播放器、字幕 HTML 渲染和 SSA 解析。按 MIT 许可保留 Rahim Alwer 的版权与许可原文。重新发布时需包括 public/vendor/captions.mjs 及 public/vendor/captions-LICENSE.txt。

## 运行边界

- 选择一个浏览器可解码的普通音频文件和一份 SRT 或 WebVTT 字幕。音频作为浏览器内部的临时文件地址使用，不读入完整音频副本。字幕最多 2 MB、10,000 句，支持 UTF-8、带 BOM 的 UTF-16 及 GB18030。字幕脚本、样式、外链不执行。按句高亮，不生成词级时间。
- 同一时间的中英文字幕合并，连播遇到重叠优先选较晚开始的有效句。单句和循环始终用选中句的起止时间。听写自查忽略大小写和标点，使用原有单词对齐算法。
- 本地练习不写入考试、分数或学习进度。材料和听写仅在本次页面中可用。点击查词时仅向站内词典入口传入本人所选的一个词，不附带字幕和文件名。音量继续服从听页的通用偏好。
- 用已安装 Edge 和 Playwright 的隔离 Python 运行 `python tests/browser/local_listening.py http://127.0.0.1:18839 <报告目录> 1366 768 390 320`。测试只接受回环服务，生成无声 WAV、SRT 和 VTT 临时样本，检查选句、复读、查词、听写和临时地址释放。
