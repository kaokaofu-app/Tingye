// 构建机运行 node deploy/shadow-tools/peaks.mjs [--root 题库目录] [--out 新JSON路径]。
// 离线按课解码，输出永不覆盖旧文件；不改录音，也不把私有音轨打进前端代码。
import {execFile} from 'node:child_process';
import {existsSync} from 'node:fs';
import {writeFile} from 'node:fs/promises';
import {endianness} from 'node:os';
import {join,resolve} from 'node:path';
import {fileURLToPath} from 'node:url';
import {parseArgs,promisify} from 'node:util';
import {createCatalog} from '../../service/library.mjs';
import {peakBytes,peakRate,pitchBytes,pitchRate} from '../../public/shadow-wave.js';

const run=promisify(execFile);
const rate=8000;
export async function trackPeaks(file,duration,pitch=false){
  if(!Number.isFinite(duration)||duration<=0||duration>7200)throw RangeError('录音时长不受支持');
  // 只允许读取磁盘文件，单声道 PCM 直接经管道进入当前进程，不启用音频设备或写临时原声。
  const format=endianness()==='LE'?'s16le':'s16be';
  const {stdout}=await run('ffmpeg',['-nostdin','-v','error','-xerror','-threads','1','-protocol_whitelist','file',
    '-i',file,'-map','0:a:0','-ac','1','-ar',String(rate),'-f',format,'pipe:1'],
    {encoding:'buffer',windowsHide:true,timeout:120000,maxBuffer:Math.ceil(duration+2)*rate*2});
  if(!stdout.length||stdout.length%2!==0||Math.abs(stdout.length/(rate*2)-duration)>1/peakRate){
    throw Error('实际音轨与标注时长不符');
  }
  const pcm=new Int16Array(stdout.buffer,stdout.byteOffset,stdout.length/2);
  const bytes=pitch?pitchBytes(pcm,rate):peakBytes(pcm,rate);
  if(!bytes.some(Boolean))throw Error('音轨没有可用波形');
  return bytes;
}

export async function buildPeaks(root,out,pitch=false){
  const library=await createCatalog(root,true)(!existsSync(join(root,'published-papers')));
  const all=Object.create(null);
  let length=0;
  for(const {id,audio} of library.lessons){
    const asset=library.assets.get(audio.src);
    if(!asset?.file||!asset.size)throw Error('找不到课程原声 '+id);
    const bytes=await trackPeaks(asset.file,audio.duration,pitch);
    all[id]=Buffer.from(bytes).toString('base64');
    length+=bytes.length;
  }
  if(!length)throw Error('没有找到原声');
  await writeFile(out,JSON.stringify(all)+'\n',{flag:'wx'});
  return {tracks:library.lessons.length,bytes:length,...(pitch?{pitchRate}:{peakRate}),out};
}

if(process.argv[1]&&resolve(process.argv[1])===fileURLToPath(import.meta.url)){
  const {values}=parseArgs({options:{root:{type:'string'},out:{type:'string'},pitch:{type:'boolean'}}});
  const root=resolve(values.root||fileURLToPath(new URL('../../',import.meta.url)));
  const out=resolve(values.out||join(root,'service',values.pitch?'shadow-pitch.json':'shadow-peaks.json'));
  console.log(JSON.stringify(await buildPeaks(root,out,values.pitch)));
}
