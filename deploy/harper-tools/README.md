# 考后本地校对

在整卷交卷后的写作或翻译页，打开「我的修订」并点击「检查英文」。首次从本站获取静态模块和字典。校对在浏览器的独立线程中执行，输入不会发往服务端。切换到另一份记录、主动取消或检查超时会结束运行中的线程。空闲 45 秒后释放字典内存。

默认使用美式英语，只作拼写和语法提示。人名、地名、英式拼写、专业名词和故意重复可能被误判。校对器无法评价翻译忠实度、文章立意或考试分数。每次最多显示前 64 条建议，编辑后需要重新检查。原稿和成绩保持不变。修订沿用听页已有的暂存、保存和多窗口冲突处理。

## 构建

在听页根目录运行以下命令。构建复用 practice-ui 已安装的 esbuild。部署后的站点不需要 npm 依赖。

```sh
npm ci --prefix deploy/harper-tools --ignore-scripts
npm run build --prefix deploy/harper-tools
node --test tests/harper.test.mjs
```

产物为 `public/vendor/harper-worker.mjs`、`public/vendor/harper.wasm.gz` 和 `public/vendor/harper-LICENSE.txt`。原始 20,317,998 字节的 slim 文件用 gzip 9 压缩约为 8.37 MB。站点必须将 `/vendor/harper.wasm` 映射到该压缩文件，响应声明 `Content-Type: application/wasm` 与 `Content-Encoding: gzip`。避免二次压缩。只在 Worker 响应中允许 `'wasm-unsafe-eval'`。主文档无需开放动态代码、外站脚本和 blob Worker。

## 来源和核对

- [Harper 3.2.0](https://github.com/Automattic/harper/tree/v3.2.0) 使用 [Apache 2.0](https://github.com/Automattic/harper/blob/v3.2.0/LICENSE) 许可。版本及完整性记录于 package-lock.json。原版 slim Wasm 保持不变，构建脚本另行验证其 SHA-256。
- 从发行版中提取 LocalLinter，配本站的静态 Worker。剔除上游会直接初始化的内联 Blob Worker、Weirpack 归档工具和重复脚本。原包内嵌的 p-lazy 5.0.0、p-memoize 7.1.1、mimic-fn 4.0.0 保留共同的 MIT 许可。发版需保留合并后的 `harper-LICENSE.txt`。
- [3.2.0 的 Wasm 绑定](https://github.com/Automattic/harper/blob/v3.2.0/harper-wasm/src/lib.rs) 已将字符位置转换为 JavaScript 的 UTF-16 下标。不能二次换算。升级前复核该行为、位置切片、二进制哈希、依赖许可及 CSP。
- [浏览器原生编辑命令](https://developer.mozilla.org/en-US/docs/Web/API/Document/execCommand) 保留原生撤销栈，但该接口已被弃用。无此能力的浏览器使用 [setRangeText](https://developer.mozilla.org/en-US/docs/Web/API/HTMLTextAreaElement/setRangeText) 和面板内的一步撤销。两种路径都通知原有修订编辑器。

## 联调

启动含授权题库的本机测试服务后，用已安装 Playwright 和 Edge 的隔离 Python 运行 `python tests/browser/harper.py http://127.0.0.1:18838 <本地输出目录> 1366 390 320`。端口可替换。可将环境变量 `LISTEN_AXE` 指向本机 axe.min.js 做模块可访问性检查。脚本仅接受回环地址，阻断外站和模型请求。
