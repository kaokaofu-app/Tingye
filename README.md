# 听页 · Tingye

从一道听错的题开始。交卷后点开错题，回到原录音里的那一句，逐词跟听，写下错因，再练一遍。

听页面向高中生、大学生和自主学习者。电脑、平板和手机共用一套练习界面。

![听页听力专项，三组公开原声与配套练习](docs/listening.png)

## 先试一段听力

准备 Node.js 22 或更新版本。仓库已带浏览器运行文件，本地体验无需安装数据库、创建账号或填写模型密钥。

```sh
git clone https://github.com/kaokaofu-app/Tingye.git
cd Tingye
node server.mjs
```

打开 [本机听力题库](http://127.0.0.1:18778/#bank)，选一组开放教材，作答后进入精听。你也可以导入自己的材料。关闭终端中的服务即可停止。

| 想做什么 | 已有能力 |
| --- | --- |
| 精听 | 原声定位、逐句循环、逐词跟随、听写对照、跟读、本地录音与字幕 |
| 刷题 | 整卷作答、倒计时、答题卡、写作与翻译、阅读定位、导入个人题库 |
| 订正 | 原句依据、错题重做、错因记录、考后按题提问 |
| 复习 | 生词本、图解词汇、词表导入、复习日历、Anki 导出、学习备份 |
| 接入研习室 | 共用侧栏、聊天历史、笔记、日历、看板、访客隔离与退出 |

**开源版包含 3 组带原声的开放练习。** 历年考试试卷、官方录音、PDF、解析和用户资料不随源码分发。完整的做题逻辑保留，具体入口随可用材料和权限显示。独立的「词页」网站不在此仓库中。

## 工程结构

- `public/` 放主站浏览器模块、样式、开放练习和带声明的运行资源。
- `service/` 和 `server.mjs` 负责题目读取、媒体分段、复习、配对和可选的考后解释。
- `practice-ui/` 是整卷练习的 React 与 TypeScript 源码。
- `deploy/study-room/` 包含独立研习室的适配代码、登录与访客策略、共享导航和备份工具。
- `tests/` 包含 Node、Python 和浏览器回归测试。

## 修改和验证

```sh
node --test tests/*.test.mjs
npm ci --prefix practice-ui
npm run build --prefix practice-ui
python deploy/build-public.py tingye-open.tar.gz
```

推荐 Python 3.12。测试按素材范围运行，没有私有试卷时跳过对应样本。发布文件名必须尚不存在。详情见[主站构建和回滚](docs/主站发布与回滚.md)、[复习日历](docs/复习日历.md)和[学习备份](docs/学习备份.md)。

## 可选的 AI 研习室

普通练习不依赖外部模型。开源版默认关闭托管研习室入口，以免把本地题目发送到别人的服务。需要启用时，先部署自己的研习室。按[研习室接入文档](docs/研习室访客与恢复.md)核对主站和子站的来源、Cookie 域、权限与存储隔离。脚本中的域名是原站配置，部署到自己的域名须同时替换两端的来源白名单，禁止放宽成通配符。不要在现有服务上直接执行示例切换脚本。

研习室基于 [DeepTutor](https://github.com/HKUDS/DeepTutor/tree/a3bbcc70b34bd19d603fd1c702cc40c5936105a7)，上游由固定提交复现，听页的改动在适配层维护。

```sh
git clone https://github.com/HKUDS/DeepTutor.git upstream/study-room
git -C upstream/study-room checkout --detach a3bbcc70b34bd19d603fd1c702cc40c5936105a7
npm ci --prefix upstream/study-room/web
python -B -I -X utf8 deploy/study-room/localize.py upstream/study-room
python -B -I -X utf8 tests/guest_overlay_offline.py --check-current
npm run build --prefix upstream/study-room/web
```

上述步骤构建研习室前端。实际运行还需要对应版本的 Python API 和隔离的账号配置。主站是动态 Node 服务，不能仅把静态文件放上 GitHub Pages 就运行所有功能。

## 许可和来源

听页原创代码以 [MIT 许可证](LICENSE) 开源，允许修改和商用，请保留版权与许可声明。第三方代码、字体、图文、教材与录音保留各自的许可和署名，详见 [NOTICE.md](NOTICE.md)。如计划收费或重新分发，请先逐项核对，特别注意开放练习的非商业限制。

