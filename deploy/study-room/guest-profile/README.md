# 独立访客研习室 · 可选验收配置

**适合从空库验证访客模式。沿用现有 Next 工作台、听页侧栏和访客权限，原有登录站继续使用完整配置。** 两种部署不能共用身份、Cookie、工作区、密钥或服务进程。这里的演练没有发布站点、调用模型或改动现有用户。

## 保留与舍弃

| 范围 | 独立配置 |
| --- | --- |
| 学生入口 | 错因笔记、日历、任务看板、我的笔记、个人空间和退出。保存与重读使用原始服务，保留失败重试、重复检查、下载、会话续期和退出撤销 |
| 听页 | 做题、原声、交卷、精听、主站 PDF.js 和考后解释均沿用主站。独立访客写笔记不用模型，也没有为访客开通运营方模型额度 |
| Python 后端 | 只装 [DeepTutor 1.7.5](https://github.com/HKUDS/DeepTutor/tree/v1.7.5) 的 core、[server](https://github.com/HKUDS/DeepTutor/blob/v1.7.5/requirements/modules/server.txt)、[notebook](https://github.com/HKUDS/DeepTutor/blob/v1.7.5/requirements/modules/notebook.txt)、[calendar](https://github.com/HKUDS/DeepTutor/blob/v1.7.5/requirements/modules/calendar.txt)。看板由 server 提供。共享导航预取两个缺席的阅读与学习路径索引时，已认证 GET 得到 204 和未安装标识，未认证返回 401，写入被拒绝 |
| 明确未提供 | 完整研习室的文档解析、知识库、生成课程等扩展及旧账号资料。不得把原库复制到这里或替换正式登录入口。模型 SDK 仍是核心依赖，不能仅凭删模块保证服务零外联 |

## QA 重现

从听页项目根目录运行。此次使用 Windows x64、CPython 3.12.7。`windows-py312.txt` 仅锁定这次 Windows 验收的 97 个官方 PyPI 轮包。下列命令读取独立缓存，不访问用户目录。`$qa` 与临时目录均不得用于对外交付。

```powershell
$qa = (Resolve-Path '../../tmp/listening-five/launch-1212/commercial-check').Path
$py = (Resolve-Path '../../skill-runtime/.venv/Scripts/python.exe').Path
$profile = 'deploy/study-room/guest-profile'
& $py -I -B -X utf8 -m pip --isolated --disable-pip-version-check --no-cache-dir install --dry-run --ignore-installed --no-index --find-links "$qa/wheels" --only-binary=:all: --require-hashes -r "$profile/windows-py312.txt"
& $py -I -B -X utf8 tests/test_guest_profile.py -v --runtime "$qa/installed" --wheels "$qa/wheels"
& $py -I -B -X utf8 "$profile/collect_notices.py" "$qa/wheels" "$qa/BACKEND-recheck.txt"
```

声明生成器拒绝覆盖文件，再次执行请使用新文件名。测试省略 `--runtime` 或 `--wheels` 会分别跳过真实后端或完整轮包验证。重建缓存时，在干净的专用目录用 `pip download --only-binary=:all: --require-hashes -r windows-py312.txt -d <wheels>`，核对后用 `pip install --no-index --find-links <wheels> --only-binary=:all: --require-hashes --no-compile --target <新目录> -r windows-py312.txt`。两条命令均从本文件目录操作。[pip 的散列与二进制安装说明](https://pip.pypa.io/en/stable/topics/secure-installs/)

Linux 按实际发行版、CPU、Python 版本重新解算四个 1.7.5 包，固定完整散列，复核平台差异、动态库、许可证和依赖公告，再执行 `--runtime`。Windows 的 `pywin32` 和 Linux 的事件循环实现不同。不要复制本机安装目录到服务器。

## 在隔离环境新建

1. 仅使用专用低权限账户和全新虚拟环境。上面 `--target` 目录供测试使用，正式入口在自己的虚拟环境中按锁安装至 site-packages。父目录应仅服务账号可读写，运行进程不继承已有 `DEEPTUTOR_HOME`、服务密钥或模型登录资料。网络层默认禁止外联。不要运行完整版的 `setup-services.sh`。
2. `init` 必须指定不存在的绝对目录和独立的同站 HTTPS 来源。它在进程内复用管理员预置逻辑，不开放首用户注册端口。仅在私有目录保管 `owner-login.json`，不要随快照、日志或包分发。Windows 还需单独核对 ACL。初始化中断保留该目录排查，用新目录重试。
3. `serve` 仅绑定 `127.0.0.1:18847`，单进程。继续使用经过本地化的同一份 Next standalone，端口 18846，后端地址 `http://127.0.0.1:18847`，保留原认证、访客和同源反代设置。在真实域名、TLS、访问限制、故障恢复及新站许可复核前只做回环演练。
4. 以下为独立演练的命令示例。`$venvPython` 指向专用虚拟环境解释器，`$freshHome` 是受保护的新目录，`$newArchive` 是尚不存在的压缩包路径。前三项都不得指向现有站点。

```powershell
$origin = 'https://notes-qa.kaokaofu.top'
& $venvPython -I -B "$profile/notes_profile.py" init $freshHome --origin $origin
& $py -I -B deploy/build-public.py $newArchive --cet --exclude-noncommercial --study-room --study-origin $origin
& $venvPython -I -B "$profile/notes_profile.py" serve $freshHome
```

主站配置会同时调整浏览器框架策略、嵌入来源、声明链接和发布索引。没有 `--study-origin` 时保留完整研习室域。研习室仅接受既有听页来源的嵌入。测试域仅为回环浏览器别名，不需要公网解析。禁止让两个工作区并用旧研习室主机名，换端口也无法隔离同一主机上的 Cookie。

主站副本与 Next 分别绑定回环端口 18845 和 18846，演练后端已就绪时，从项目根目录运行实际浏览器测试。三个服务都必须指向独立测试数据。测试在 Edge 无头静音上下文中将两个 HTTPS 来源转发至本机，拦截模型请求。

```powershell
$env:TINGYE_QA_STUDY_ORIGIN = 'https://notes-qa.kaokaofu.top'
$env:TINGYE_AXE_PATH = (Resolve-Path 'deploy/learning-tools/node_modules/axe-core/axe.min.js').Path
& $py -B -X utf8 tests/browser/room_sections.py 18845 18846 "$qa/recheck-sections" 1366 390 768
& $py -B -X utf8 tests/browser/room.py 18845 18846 "$qa/recheck-notes" 1366 390 768
& $py -B -X utf8 tests/browser/room_tasks.py 18845 18846 "$qa/recheck-tasks" 1366 390 768
```

最后一项会在临时身份下实际创建日程和任务。它在同一浏览器开新标签页，核对服务器和界面都能读回，再换独立访客检查两处都不可见。设定 axe 时，还会检查有内容的看板、日程编辑框和月视图，并在各宽度都结束后报告触控等缺陷。此项应在一次性数据目录运行。

回退时关闭独立进程，恢复旧主站包和对应完整后端，保留隔离数据待处理。独立站的笔记需提前由用户导出。没有跨库迁移、账号合并或自动恢复旧 Cookie 的功能。将来若要切换真实用户，先从只读备份演练账号映射、附件归属、会话撤销与逐项读回，再单独审核发布。

## 实测与成本边界

2026-12-12 使用新建临时身份和 Windows 轮包。主站演练采用本次独立域配置和 `--reuse-assets`，在独立副本逐个复核并还原 180 份相同素材，共 362 项发布索引全部匹配。Next 构建号为 `jHrrqC5btNYuWXG8pcCOQ`。

| 实测 | 结果 |
| --- | --- |
| Python 依赖 | 97 个轮包 40,506,642 字节，安装后 119,155,550 字节，依赖缺口 0。独立 Next 目录 102,364,626 字节。均不含语言运行时、题库、模型、用户数据或备份 |
| 后端 | 3 轮独立冷进程，应用工厂约 6.31–7.09 秒，双访客后 RSS 约 116.3 MiB。每轮 20 次进程内笔记读取，中位数 105–114 毫秒。没有测公网延迟、Linux 并发容量或完整部署节省比例 |
| 功能 | 双访客笔记、任务与日历绑定、跨访客拒绝、过期续用及退出后拒绝均通过。浏览器宽 390、768、1366，每档 5 页和 6 个笔记状态，33 次 axe 检查无报告项。SSE 验首帧，不含长时间保持 |
| 额外交互基线 | 三种宽度的任务及日程创建均返回 201，持久化与第二访客隔离通过。上述构建在编辑日程时有 9 个颜色按钮过小，390 宽月视图另有一个事件目标过小。改样式后需重跑 `room_tasks.py` 验收 |
| 成本 | 本次笔记演练模型请求为 0。预算时另计 Next、反代、操作系统、数据盘、出站和异地备份。先用目标服务器并发压测确定内存峰值和请求分位数，再决定单机容量 |

## 许可与转售边界

- 仅作离线交接的 `$qa/BACKEND-Windows-QA.txt` 共 495,755 字节，SHA-256 为 `48d4d13acb21208a74bd7060a19fec0f753dce0d3542ca7339204914824b6d3c`。生成器逐个核验锁文件、包摘要、名称与版本，读取 91 个轮包内的原始声明，并补足下列 6 个未带许可文件的轮包。生成器不扫用户安装目录。另附现有 Next 与主站声明，见[第三方材料](../../../docs/第三方材料.md)。
- 四个官方模块使用同一份 [DeepTutor LICENSE](https://github.com/HKUDS/DeepTutor/blob/v1.7.5/LICENSE) 与 [THIRD_PARTY_NOTICES](https://github.com/HKUDS/DeepTutor/blob/v1.7.5/THIRD_PARTY_NOTICES.md)。两个 SDK 的许可原文取自 [pocketbase v0.17.3](https://github.com/vaphes/pocketbase/blob/v0.17.3/LICENCE.txt) 和 [primp v2.0.2](https://github.com/deedy5/primp/blob/v2.0.2/LICENSE)。
- 本配置不安装 [parsing](https://github.com/HKUDS/DeepTutor/blob/v1.7.5/requirements/modules/parsing.txt) 及其 [PyMuPDF 引擎](https://pymupdf.readthedocs.io/en/latest/about.html)。完整站仍须分别核对其 AGPL 或商业许可路径。精简环境仍含 [pyte 0.8.2 的 LGPLv3](https://pypi.org/project/pyte/0.8.2/)、Windows [adodbapi 的 LGPL 2.1](https://github.com/mhammond/pywin32/blob/b312/adodbapi/license.txt) 与 certifi 的 [MPL 2.0](https://www.mozilla.org/en-US/MPL/2.0/) 证书材料。附加原文来自 SPDX 的 [GPLv3](https://github.com/spdx/license-list-data/blob/main/text/GPL-3.0-only.txt) 和 [MPL 2.0](https://github.com/spdx/license-list-data/blob/main/text/MPL-2.0.txt)。
- 出售或分发安装包前，按目标平台和实际交付方式复核对应源码、可替换性、版权声明、本地变更及二进制内嵌依赖。轮包清单无法涵盖全部静态链接库，也没有验证第三方商标、试卷付费或转让合同。客户交付时从干净环境重建，不直接转发 QA 目录。
