'use client'

import { Download } from 'lucide-react'
import { downloadReviewText } from '@/lib/review-notes'

// 题目和学生写下的内容都是纯文字。逐行保留选项、录音原句和笔记，不把用户输入解释为链接或图片。
const titles = new Set(['我的复盘','下次做题','录音原句：','原题','原文','写作要求','题目要求'])
export default function ReviewReading({output}:{output:string}) {
  const lines=output.replace(/\r\n?/g,'\n').split('\n')
  return <div className="ty-readback">
    <div className="ty-note-lines">{lines.map((line,i)=>{
      const key=line.trim()
      if(!key)return <div key={i} className="ty-break" aria-hidden />
      if(titles.has(key)||key.startsWith('易错点 · '))return <h3 key={i}>{line}</h3>
      if(/^[A-O][.、] /.test(key))return <div key={i} className="ty-answer-line">
        <span>{key.slice(0,2)}</span><span>{key.slice(3)}</span>
      </div>
      return <div key={i} className={/^(我的选择|参考答案|我的作答)[：:]/.test(key)?'ty-pick':''}>{line}</div>
    })}</div>
    <button type="button" className="ty-download" onClick={()=>downloadReviewText(lines[0]||'复习笔记',output)}>
      <Download size={16} aria-hidden />下载这条笔记
    </button>
  </div>
}
