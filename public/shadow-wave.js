import {PitchDetector} from './vendor/pitchy.mjs';

// 同一套分桶算法处理题库和本次跟读。每 20 ms 只留一个振幅峰值，不做声纹或发音评分。
export const peakRate=50;
export function peakBytes(samples,rate){
  if(!Number.isInteger(rate)||rate<peakRate)throw RangeError('采样率无效');
  const step=rate/peakRate,scale=samples instanceof Int16Array?255/32768:255;
  const peaks=new Uint8Array(Math.ceil(samples.length/step));
  for(let i=0,at=0;i<peaks.length;i++){
    const stop=Math.min(samples.length,Math.ceil((i+1)*step));
    let peak=0;
    while(at<stop)peak=Math.max(peak,Math.abs(samples[at++]));
    peaks[i]=Math.min(255,Math.round(peak*scale));
  }
  return peaks;
}

// 分篇、拆句和整卷都以原声绝对时间索引。最后不足 20 ms 的部分按真实采样保留。
export function slicePeaks(bytes,start,end){
  if(!(bytes instanceof Uint8Array)||!Number.isFinite(start)||!Number.isFinite(end)||
    start<0||end<=start||end*peakRate>bytes.length+1)return null;
  const first=Math.floor(start*peakRate+1e-7),last=Math.ceil(end*peakRate-1e-7);
  return first<bytes.length?bytes.subarray(first,last):null;
}

// 离线原声与跟读只处理同一种 8 kHz 单声道 PCM。每格取居中 40 ms，间隔 62.5 ms。
// 一个半音占六格，0 专门留给静音、清辅音和不确定片段，避免把缺失值画成降调。
export const pitchRate=16;
export function pitchBytes(samples,rate){
  if(rate!==8000)throw RangeError('语调分析需要 8 kHz 音频');
  const step=rate/pitchRate,frame=new Float32Array(320),scale=samples instanceof Int16Array?1/32768:1;
  const values=new Uint8Array(Math.ceil(samples.length/step));
  const detector=PitchDetector.forFloat32Array(frame.length);
  detector.minVolumeAbsolute=.006;
  for(let i=0;i<values.length;i++){
    const offset=i*step+(step-frame.length)/2;
    if(offset+frame.length>samples.length)break;
    for(let j=0;j<frame.length;j++)frame[j]=samples[offset+j]*scale;
    const [hz,clarity]=detector.findPitch(frame,rate);
    if(clarity>=.82&&hz>=70&&hz<=400)values[i]=Math.round(1+72*Math.log2(hz/64));
  }
  return values;
}

// 按分析帧的中心时间归属句子。同一帧不会同时落在前后两句。
export function slicePitch(bytes,start,end){
  if(!(bytes instanceof Uint8Array)||!Number.isFinite(start)||!Number.isFinite(end)||
    start<0||end<=start||end*pitchRate>bytes.length+1)return null;
  const at=t=>Math.ceil(t*pitchRate-.5);
  const part=bytes.subarray(at(start),at(end));
  return part.length?part:null;
}

// 两人各用自己的中位音高为基线，去掉录音前后的等待。无可靠音高处不补线，
// 跳变超过六个半音处断开，避免把倍频干扰和偶然的单点当成一次升降。
export function pitchContour(values){
  if(!values?.length)return null;
  const adjacent=(a,b)=>a>=10&&a<=192&&b>=10&&b<=192&&Math.abs(a-b)<=36;
  const line=values.map((n,i)=>adjacent(n,values[i-1])||adjacent(n,values[i+1])?n:0);
  const voiced=Array.from(line).filter(Boolean).sort((a,b)=>a-b);
  if(voiced.length<4||voiced.length<line.length*.06)return null;
  const mid=voiced.length>>1,median=(voiced[mid]+voiced[(voiced.length-1)>>1])/2;
  const start=line.findIndex(Boolean);
  let last=line.length-1;
  while(!line[last])last--;
  let path='';
  for(let i=start;i<=last;i++){
    if(!line[i])continue;
    const x=(i-start)*600/(last-start);
    const y=40-Math.min(36,Math.max(-36,(line[i]-median)*.8));
    path+=(adjacent(line[i-1],line[i])?'L':'M')+x.toFixed(1)+' '+y.toFixed(1);
  }
  return {path,from:start/line.length,to:(last+1)/line.length};
}

// 不用音高缺口推断停顿，清辅音同样缺少音高。仅估计可靠发声区间内连续
// 至少 300 ms 的低音量，且跟读时原声的播放倍速会改变学生实际听到的时长。
export function pauseCount(peaks,contour,rate=1){
  if(!peaks?.length||!contour||!(rate>0&&Number.isFinite(rate)))return null;
  const body=peaks.subarray(Math.floor(peaks.length*contour.from),Math.ceil(peaks.length*contour.to));
  const levels=Uint8Array.from(body).sort(),level=levels[Math.floor(.9*levels.length)];
  if(!(level>=6))return null;
  const quiet=Math.min(6,Math.max(1,Math.round(level/16)));
  let run=0,count=0,started=false;
  for(const amplitude of body){
    if(amplitude<=quiet){if(started)run++;continue;}
    if(run>=.3*peakRate*rate)count++;
    run=0;started=true;
  }
  return count;
}
