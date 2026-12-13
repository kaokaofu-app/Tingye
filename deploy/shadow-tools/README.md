# 跟读对比的离线构建

构建机需要 Node.js 24 及以上、ffmpeg 和站点已有的 `practice-ui/node_modules/esbuild`。以下命令从 `sites/listening-desk` 根目录执行。依赖已经缓存时可用 `npm ci --offline`。

```sh
npm ci --prefix deploy/shadow-tools --ignore-scripts --no-fund
node deploy/shadow-tools/build.mjs
node deploy/shadow-tools/peaks.mjs
node deploy/shadow-tools/peaks.mjs --pitch
node --test tests/shadow-wave.test.mjs tests/shadow-pitch.test.mjs
```

生成器逐课读取当前题库对应的本地音频，解码成内存中的 8 kHz 单声道采样，不启用音频设备。两个数据命令相互独立，输出均禁止覆盖现有文件。已有波形时只运行 `--pitch`。可用 `--root` 选定本机题库，用 `--out` 指向新的 JSON 文件复核。输出是服务端资料，发布应按该版准入的课程 ID 过滤，禁止整库放入公开静态目录。

| 文件 | 格式 | 含义 |
| --- | --- | --- |
| `service/shadow-peaks.json` | 课程 ID 到 Base64 | 每秒 50 个无符号 8 位振幅峰值 |
| `service/shadow-pitch.json` | 课程 ID 到 Base64 | 每秒 16 个无符号 8 位相对音高点 |

`/api/shadow/<id>` 与 `/api/pitch/<id>` 返回对应课程解码后的二进制内容。音高每格取居中的 40 ms，稳定点编码为 `round(1 + 72 × log₂(Hz / 64))`，其余为零。两条线分别以各自中位音高为基线，按第一个和最后一个可靠发声点对齐。曲线缺口可能来自清辅音、低音量或估计不稳定。停顿仅根据句内至少 0.3 秒的连续低音量估计。环境噪声、背景音乐、多位说话人和不同设备都会影响结果，不能由此判断发音质量或内容正误。

跟读录音在浏览器里直接解码，首次产生足够稳定的跟读曲线才请求原声的语调数据，重录复用该句。麦克风仅在明确点录音后申请，关闭或切到后台清除。在静音隔离 Edge 下可运行 `tests/browser/shadow_compare.py`，只用内存合成信号，不接入物理麦克风。

部署脚本按锁文件校验实际 npm 包，生成 WaveSurfer 8.1.2（BSD-3-Clause）、pitchy 4.1.0（MIT）和 fft.js 4.0.4（MIT）的浏览器模块及原始许可。上游地址和许可全文随同 `public/vendor/wavesurfer-LICENSE.txt`、`public/vendor/pitchy-LICENSE.txt` 分发。若更换锁定版本，应重新检查该发布包里的许可。
