// 固定上游 parser 的原始输入，离线构建不依赖 npm 仓库或 CDN。项目已装的 esbuild 可以直接复用。
import {build} from '../../practice-ui/node_modules/esbuild/lib/main.js';
import {readFile,writeFile} from 'node:fs/promises';
import {fileURLToPath} from 'node:url';
import {createHash} from 'node:crypto';

const dir=new URL('source/',import.meta.url),dest=new URL('../../public/vendor/',import.meta.url);
const hashes={
  'errors.js':'3CC0A6458E33874AFFF6C0314B528A62722FFFA4B962DBAA7D2B8126D631477E',
  'index.js':'6B33E926F28994BCE7A352A0B037D916E509612DD6A102830E39A6A7962E149A',
  LICENSE:'C377E02BAD580746331E91B3E525456CC46B944E6EBC429ACABF9DF3A6D65729',
  'srt-parser.js':'EB72BF1553231ACA78090A3531ACBC9B32AB2AC066DC94DADA86AA65AACEAF54'
};
for(const [file,expected] of Object.entries(hashes)){
  const text=(await readFile(new URL(file,dir),'utf8')).replaceAll('\r\n','\n');
  if(createHash('sha256').update(text).digest('hex').toUpperCase()!==expected)throw Error('解析器源文件变化，请先核对 '+file);
  if(process.argv.includes('--verify-npm')){
    const upstream=new URL('node_modules/media-captions/'+(file==='LICENSE'?file:'dist/prod/'+file),import.meta.url);
    if((await readFile(upstream,'utf8')).replaceAll('\r\n','\n')!==text)throw Error('发行版来源不一致 '+file);
  }
}
const {outputFiles:[out]}=await build({
  stdin:{contents:"export {V as VTTParser} from './index.js'; export {SRTParser} from './srt-parser.js';",
    resolveDir:fileURLToPath(dir)},
  // 只处理时间和文本，不调用字幕渲染、网络加载、浏览器原生 TextTrack，也不执行字幕携带的样式。
  define:{document:'undefined',window:'undefined'},write:false,bundle:true,minify:true,
  // 未导出的流式接口会静态引用 SSA。无需打包该文件，产物再验证没有剩余动态导入。
  external:['./ssa-parser.js'],
  format:'esm',target:'es2021',legalComments:'eof',
  banner:{js:'/*! media-captions 1.0.4 | MIT | SRT and WebVTT parsers | see captions-LICENSE.txt */'}
});
if(/\b(?:fetch|eval|import)\(|\.innerHTML|createElement\(/.test(out.text))throw Error('意外引入了渲染或加载逻辑。');
await writeFile(new URL('captions-LICENSE.txt',dest),'media-captions 1.0.4 · SRT and WebVTT parsers\nhttps://github.com/vidstack/captions\n\n'+
  (await readFile(new URL('LICENSE',dir),'utf8')).replaceAll('\r\n','\n'));
await writeFile(new URL('captions.mjs',dest),out.contents);
console.log('本地字幕解析器，'+out.contents.length+' 字节');
