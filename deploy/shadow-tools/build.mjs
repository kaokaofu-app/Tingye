// 复用已有 esbuild，只构建 WaveSurfer 的柱状波形计算。播放沿用听页的音量和互斥逻辑。
import {build} from '../../practice-ui/node_modules/esbuild/lib/main.js';
import {readFile,writeFile} from 'node:fs/promises';
import {fileURLToPath} from 'node:url';
const pkg=new URL('node_modules/wavesurfer.js/',import.meta.url);
const dist=new URL('../../public/vendor/',import.meta.url);
const {version,license}=JSON.parse(await readFile(new URL('package.json',pkg),'utf8'));
if(version!=='8.1.2'||license!=='BSD-3-Clause')throw Error('请重新核对 WaveSurfer 的版本和许可。');
const {outputFiles:[output]}=await build({
  stdin:{contents:"export {calculateBarRenderConfig,calculateBarSegments} from 'wavesurfer.js/dist/renderer-utils.js'",
    resolveDir:fileURLToPath(new URL('.',import.meta.url))},
  write:false,bundle:true,format:'esm',minify:true,target:'es2021',legalComments:'eof',
  banner:{js:'/*! wavesurfer.js '+version+' | renderer-utils | see wavesurfer-LICENSE.txt */'}
});
await writeFile(new URL('wavesurfer-LICENSE.txt',dist),
  'wavesurfer.js '+version+' ('+license+')\nhttps://github.com/katspaugh/wavesurfer.js\n\n'+await readFile(new URL('LICENSE',pkg),'utf8'));
await writeFile(new URL('wavesurfer.mjs',dist),output.contents);
console.log('wavesurfer.js',version,output.contents.byteLength,'字节');

// 固定发布包版本与许可，避免把上游未发布分支的许可误标在实际产物上。
const at=path=>readFile(new URL('node_modules/'+path,import.meta.url),'utf8');
const pitchy=JSON.parse(await at('pitchy/package.json')),fft=JSON.parse(await at('fft.js/package.json'));
const fftNotice=(await at('fft.js/README.md')).split('#### LICENSE')[1]?.trim();
if(pitchy.version!=='4.1.0'||fft.version!=='4.0.4'||pitchy.license!=='MIT'||fft.license!=='MIT'||
  !fftNotice?.includes('Copyright Fedor Indutny'))throw Error('请重新核对 pitchy 与 fft.js 版本和许可。');
const {outputFiles:[pitch]}=await build({
  stdin:{contents:"export {PitchDetector} from 'pitchy'",resolveDir:fileURLToPath(new URL('.',import.meta.url))},
  write:false,bundle:true,format:'esm',minify:true,target:'es2021',legalComments:'eof',
  banner:{js:'/*! pitchy '+pitchy.version+' + fft.js '+fft.version+' | MIT | see pitchy-LICENSE.txt */'}
});
await writeFile(new URL('pitchy-LICENSE.txt',dist),
  'pitchy '+pitchy.version+' (MIT)\nhttps://github.com/ianprime0509/pitchy\n\n'+(await at('pitchy/LICENSE')).trim()+
  '\n\nfft.js '+fft.version+' (MIT)\nhttps://github.com/indutny/fft.js\n\n'+fftNotice+'\n');
await writeFile(new URL('pitchy.mjs',dist),pitch.contents);
console.log('pitchy',pitchy.version,'fft.js',fft.version,pitch.contents.byteLength,'字节');
