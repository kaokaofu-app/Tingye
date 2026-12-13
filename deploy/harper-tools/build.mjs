// 只发布同源 Worker 与 slim 字典。npm 内的内联副本、Node 加载器及远端脚本都不入站。
import {readFile,writeFile} from 'node:fs/promises';
import {fileURLToPath} from 'node:url';
import {createHash} from 'node:crypto';
import {gzipSync} from 'node:zlib';
import {build} from '../../practice-ui/node_modules/esbuild/lib/main.js';

const dist=new URL('../../public/vendor/',import.meta.url);
const load=(name,encoding)=>readFile(new URL(name,import.meta.url),encoding);
const {version,license}=JSON.parse(await load('node_modules/harper.js/package.json','utf8'));
if(version!=='3.2.0'||license!=='Apache-2.0')throw new Error('请核对 Harper 的新版本、绑定和许可。');
const wasm=await load('node_modules/harper.js/dist/harper_wasm_slim_bg.wasm');
const digest=createHash('sha256').update(wasm).digest('hex');
if(digest!=='af3652cd616d5c1b7833c3cafb4879b613474f8efc0f4b548296e5b1bdd77ece'||
  !WebAssembly.validate(wasm))throw new Error('Wasm 内容与已核对的发行版不符。');
const {outputFiles:[worker]}=await build({
  entryPoints:[fileURLToPath(new URL('worker.mjs',import.meta.url))],
  write:false,bundle:true,format:'esm',platform:'browser',minify:true,target:'es2021',legalComments:'eof',
  define:{process:'undefined'},
  // 上游包还在顶层初始化了 Blob Worker。只从锁定版本提取 LocalLinter 和通用接口，
  // 因而浏览器不会创建动态脚本，也不会捆入另一份内联的 Wasm 胶水或解压工具。
  plugins:[{name:'local-linter',setup(builder){
    builder.onLoad({filter:/harper\.js[\\/]dist[\\/]index\.js$/},async ({path})=>{
      const source=await readFile(path,'utf8');
      const end=source.indexOf('// src/Serializer.ts');
      const local=source.slice(0,end);
      if(end<=0||!local.includes('var LocalLinter = class'))throw Error('检查器导出接口发生变化。');
      return {contents:local+'export {LocalLinter,createBinaryModuleFromUrl,SuggestionKind};'};
    });
  }}],
  banner:{js:'/*! harper.js '+version+' | Apache-2.0 | bundled into a local-only worker | see harper-LICENSE.txt */'}
});
if(/new (?:Worker|Blob|Function)\(|eval\(|createObjectURL\(|\bimport\(/.test(worker.text))throw Error('拒绝生成含动态脚本的检查器。');
const notice=await load('harper-LICENSE.txt','utf8');
if(notice.replaceAll('\r\n','\n')!==(await load('node_modules/harper.js/LICENSE','utf8')).replaceAll('\r\n','\n'))throw Error('上游授权已变化，需重新核对。');
const embedded=await load('sorhus-LICENSE.txt','utf8');
// 上游 npm 包的根许可没有收录 Rust 组件。随下载提供实测版本、许可及对应 MPL 源码链接。
// 这里只覆盖已核实的 54 个二进制线索和另 21 个直接声明，升级 slim Wasm 后需重新核对。
const rust=(await load('harper-rust-NOTICES.txt','utf8')).replaceAll('\r\n','\n');
if(createHash('sha256').update(rust).digest('hex')!=='ed8976a3bacb3856189feea13b97f090f914dd4788a9fa0c76b383f5c8afc159'||
  !rust.includes(digest))throw new Error('Wasm 与 Rust 附加许可不匹配，请重新核对版本、源代码链接和声明。');
// 服务器只公开 /vendor/harper.wasm，并主动声明 Content-Encoding: gzip。
const compressed=gzipSync(wasm,{level:9});
await writeFile(new URL('harper-LICENSE.txt',dist),
  'Harper / harper.js '+version+' (Apache-2.0)\nhttps://github.com/Automattic/harper/tree/v'+version+
  '\nThe unmodified slim Wasm is paired with a custom same-origin Worker. The JavaScript bindings were bundled and minified for this site.\n\n'+
  notice+'\nEmbedded helpers: p-lazy 5.0.0, p-memoize 7.1.1 and mimic-fn 4.0.0\n\n'+embedded+'\n\n'+rust);
await writeFile(new URL('harper-worker.mjs',dist),worker.contents);
await writeFile(new URL('harper.wasm.gz',dist),compressed);
console.log({workerBytes:worker.contents.length,wasmBytes:wasm.length,wasmGzip:compressed.length,sha256:digest});
