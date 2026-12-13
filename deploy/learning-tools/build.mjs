// 使用考场已有的 esbuild。复习引擎是一个独立的按需模块，浏览真题无需下载它。
import { build } from '../../practice-ui/node_modules/esbuild/lib/main.js';
import { fileURLToPath } from 'node:url';
import {readFile, writeFile} from 'node:fs/promises';
const dir = fileURLToPath(new URL('.', import.meta.url));
const dist = new URL('../../public/vendor/', import.meta.url);
const {outputFiles:[output]} = await build({
  stdin: {contents:"export {DefaultScheduler} from 'ts-fsrs'", resolveDir:dir},
  bundle:true, minify:true, format:'esm', target:'es2021', write:false,
  legalComments:'eof', banner:{js:'/*! ts-fsrs 6.0.1 + srs-kit 1.0.1 | see fsrs-LICENSE.txt */'}
});
const licenses = await Promise.all(['ts-fsrs','@open-spaced-repetition/srs-kit'].map(async name=>{
  const base = new URL('node_modules/'+name+'/',import.meta.url);
  const {version,license} = JSON.parse(await readFile(new URL('package.json',base),'utf8'));
  return name+' '+version+' ('+license+')\n'+await readFile(new URL('LICENSE',base),'utf8');
}));
await writeFile(new URL('fsrs-LICENSE.txt',dist), licenses.join('\n\n'));
await writeFile(new URL('fsrs-6.0.1.mjs',dist),output.contents);
console.log('复习模块',output.contents.byteLength,'字节');

// 三项功能彼此独立，词例检索、作文修订、AI 排版分别在第一次使用时加载。
for(const [name,api,licenseFile] of [['minisearch','default','LICENSE.txt'],['diff','diffWordsWithSpace','LICENSE'],['marked','Lexer','LICENSE']]){
  const base=new URL('node_modules/'+name+'/',import.meta.url);
  const {version,license}=JSON.parse(await readFile(new URL('package.json',base),'utf8'));
  const {outputFiles:[bundle]}=await build({
    stdin:{contents:"export {"+api+"} from '"+name+"'", resolveDir:dir},
    bundle:true,minify:true,format:'esm',target:'es2021',write:false,legalComments:'eof',
    banner:{js:'/*! '+name+' '+version+' | see '+name+'-LICENSE.txt */'}
  });
  await writeFile(new URL(name+'-LICENSE.txt',dist),name+' '+version+' ('+license+')\n'+await readFile(new URL(licenseFile,base),'utf8'));
  await writeFile(new URL(name+'.mjs',dist),bundle.contents);
  console.log(name,version,bundle.contents.byteLength,'字节');
}
