"use client";

import {useCallback,useEffect,useLayoutEffect,useMemo,useRef,useState} from "react";
import {ReviewTools} from "@/lib/review-tools";
import { cn } from "@/lib/utils";
import type { BankQuestion, ClozePassage, MatchingPassage, QuestionExplain } from "@/lib/bank";
import { MarkQuestion,QuestionCard,stripNumber, type ReviewState } from "@/components/practice/question-card";

/** PDF 文字层是硬换行抽出来的：合并软换行，压缩多余空格。 */
export function normText(text: string): string {
  return (text || "").replace(/\s*\n\s*/g, " ").replace(/\s{2,}/g, " ").trim();
}

export interface PanelHandlers {
  answers: Record<string, string>;
  onPick: (no: number, letter: string) => Promise<boolean>;
  review?: Map<number, ReviewState> | null;
  flagged:number[];
  onToggleFlag:(no:number)=>void;
}

type Token = { t: "text"; v: string } | { t: "blank"; no: number };

function splitBlanks(text: string): Token[] {
  const re = /_{2,}\s*(\d{1,2})\s*_{2,}/g;
  const parts: Token[] = [];
  let last = 0;
  let m: RegExpExecArray | null;
  while ((m = re.exec(text)) !== null) {
    if (m.index > last) parts.push({ t: "text", v: text.slice(last, m.index) });
    parts.push({ t: "blank", no: Number(m[1]) });
    last = re.lastIndex;
  }
  if (last < text.length) parts.push({ t: "text", v: text.slice(last) });
  return parts;
}

/** 选词填空：原文内联空格 + 词库点选 */
export function ClozePanel({ passage, answers, onPick, review,flagged,onToggleFlag }: { passage: ClozePassage } & PanelHandlers) {
  const [active, setActive] = useState<number | null>(null);
  const wordBank=useRef<HTMLDivElement>(null);
  const tokens = useMemo(() => splitBlanks(normText(passage.text)), [passage.text]);
  const blanks = passage.blanks.length ? passage.blanks : tokens.filter((t) => t.t === "blank").map((t) => (t as { no: number }).no);
  const bankLetters = Object.keys(passage.wordBank).sort();

  const usedBy = new Map<string, number>();
  for (const no of blanks) {
    const letter = answers[String(no)];
    if (letter) usedBy.set(letter, no);
  }

  useLayoutEffect(()=>{
    if(!active||!wordBank.current||!matchMedia('(max-width: 959px),(min-width:1024px) and (max-width:1199px)').matches)return;
    // 小屏点击空格后词库会停在底部，只在它遮住当前空时调整正文。
    const blank=document.getElementById('q'+active)?.getBoundingClientRect();
    const top=(document.querySelector('.paper-toolbar')?.getBoundingClientRect().bottom||0)+16;
    const bottom=wordBank.current.getBoundingClientRect().top-16;
    if(blank&&(blank.bottom>bottom||blank.top<top))window.scrollBy(0,blank.top-(top+bottom-blank.height)/2);
  },[active]);

  async function pickWord(letter: string) {
    const target = active ?? blanks.find((no) => !answers[String(no)]);
    if (target === undefined || usedBy.has(letter)) return;
    if(!await onPick(target,letter))return;
    const rest = blanks.filter((no) => no !== target && !answers[String(no)]);
    setActive(rest.find(no=>no>target)??rest[0]??null);
  }

  return (
    <div className="cloze-panel">
      <div className="cloze-text rounded-2xl border border-border bg-white p-4 text-[15px] leading-8 dark:bg-[#211c14] sm:p-5" lang="en">
        {tokens.map((tk, i) =>
          tk.t === "text" ? (
            <span key={i}>{tk.v}</span>
          ) : (
            <Blanker
              key={i}
              no={tk.no}
              value={answers[String(tk.no)]}
              review={review?.get(tk.no)}
              active={active === tk.no}
              flagged={flagged.includes(tk.no)}
              onClick={async() => {
                if (review){location.hash='review-q'+tk.no;return;}
                if (answers[String(tk.no)]&&!await onPick(tk.no,""))return;
                setActive(active === tk.no ? null : tk.no);
              }}
            />
          )
        )}
      </div>

      <div ref={wordBank} className="paper-word-bank" data-active={!!active} tabIndex={0} role="region" aria-label="选词填空词库">
        <div className="bank-heading">
          <h3 className="text-sm font-semibold text-foreground">{active?'第 '+active+' 空':'词库'}</h3>
          {active&&<MarkQuestion no={active} flagged={flagged.includes(active)} onChange={onToggleFlag}/>}
          <span className="text-xs text-muted">{review?'点原文空格看答案':active?'点已填的空可撤销':usedBy.size===blanks.length?'已填完':'先点空格，再选单词'}</span>
          {active&&<button type="button" className="bank-close" onClick={()=>setActive(null)}>收起</button>}
        </div>
        <div className="bank-grid">
          {bankLetters.map((letter) => {
            const no = usedBy.get(letter);
            const word = passage.wordBank[letter];
            const isAnswer = review ? reviewOfCloze(review, letter, passage, answers) : false;
            return (
              <button
                key={letter}
                type="button"
                disabled={!!review || no !== undefined||usedBy.size===blanks.length}
                title={no?'已用于第 '+no+' 空':undefined}
                onClick={() => pickWord(letter)}
                className={cn(
                  "flex items-center gap-2 rounded-xl border px-3 py-2 text-left text-sm transition-colors",
                  no
                    ? "border-primary/50 bg-primary-soft/60 text-foreground"
                    : "border-border text-foreground hover:border-primary/60 hover:bg-primary-soft/40",
                  isAnswer && "border-success bg-success/10"
                )}
              >
                <span className="inline-flex h-5 w-5 shrink-0 items-center justify-center rounded-full bg-primary text-[11px] font-bold text-primary-foreground">
                  {letter}
                </span>
                <span className="bank-word" lang="en">· {word}</span>
                {no ? <span className="text-xs text-muted">→ {no}</span> : null}
              </button>
            );
          })}
        </div>
      </div>
    </div>
  );
}

function reviewOfCloze(
  review: Map<number, ReviewState>,
  letter: string,
  passage: ClozePassage,
  answers: Record<string, string>
): boolean {
  for (const no of passage.blanks) {
    const st = review.get(no);
    if (st && answers[String(no)] === letter && st.correct) return true;
  }
  return false;
}

function Blanker({
  no,
  value,
  review,
  active,
  flagged,
  onClick,
}: {
  no: number;
  value?: string;
  review?: ReviewState;
  active: boolean;
  flagged: boolean;
  onClick: () => void;
}) {
  const state = review
    ? review.correct
      ? "ok"
      : value
        ? "bad"
        : "empty"
    : value
      ? "filled"
      : "empty";
  return (
    <button
      type="button"
      id={`q${no}`}
      onClick={onClick}
      lang="zh-CN"
      data-flagged={flagged}
      aria-label={(value||no)+'，第 '+no+' 空'+(review?'，查看答案':value?'，点击撤销':'，选词')}
      title={review ? `第 ${no} 空，查看答案` : value?`点击撤销第 ${no} 空`:`点击选择第 ${no} 空`}
      className={cn(
        "mx-1 inline-flex h-7 min-w-11 scroll-mt-24 items-center justify-center rounded-lg border px-2 align-middle text-sm font-semibold transition-colors",
        state === "ok" && "border-success bg-success/15 text-success",
        state === "bad" && "border-danger bg-danger/15 text-danger",
        state === "filled" && "border-primary bg-primary-soft text-primary-strong",
        state === "empty" && "border-dashed border-slate-300 text-muted hover:border-primary dark:border-slate-600",
        active && "ring-2 ring-primary/50"
      )}
    >
      {value ? value : no}
    </button>
  );
}

/** 长篇匹配：段落列表 + 陈述选择段落字母 */
export function MatchingPanel({
  passage,questions,answers,onPick,review,flagged,onToggleFlag,
}: {passage:MatchingPassage;questions:BankQuestion[]} & PanelHandlers){
  const letters=passage.letters.length?passage.letters:Object.keys(passage.paragraphs).sort();
  const reader=usePassage();
  const text=useMemo(()=><>
    {passage.raw&&<p style={{whiteSpace:'pre-line'}}>{passage.raw}</p>}
    {!passage.whole&&letters.map(letter=>(
      <p key={letter} data-paragraph={letter}>
        <span className="paragraph-index">{letter}</span>{normText(passage.paragraphs[letter]??'')}
      </p>
    ))}
  </>,[passage]);
  return (
    <div className="paired-reading" data-collapsed={!reader.open}>
      <PassageText title={'段落原文 · '+letters.length+' 段'} reader={reader}>{text}</PassageText>
      <div className="pair-questions">
        {questions.map(q=>{
          const value=answers[q.no]??'',st=review?.get(q.no);
          return (
            <div key={q.no} id={'q'+q.no} className="matching-question">
              <header>
                <strong>第 {q.no} 题</strong>
                <button type="button" className="show-passage" onClick={()=>reader.show(st?q.answer:value)}>
                  {st&&!passage.whole?'看 '+q.answer+' 段':'看原文'}
                </button>
                {!review&&<MarkQuestion no={q.no} flagged={flagged.includes(q.no)} onChange={onToggleFlag}/>}
              </header>
              <p lang="en">{normText(stripNumber(q.stem))}</p>
              <div className="matching-answer">
                <label>匹配段落
                  <select value={value} aria-label={'第 '+q.no+' 题匹配段落'}
                    disabled={!!review}
                    onChange={e=>onPick(q.no,e.target.value)}>
                    <option value="">未选</option>
                    {letters.map(l=><option key={l} value={l}>{l}</option>)}
                  </select>
                </label>
                {st&&<span className="question-verdict" data-correct={st.correct}>
                  {st.correct?'答对了':(value?'应为 ':'未答 · 应为 ')+q.answer}
                </span>}
              </div>
              {st&&<ReviewTools part="reading" no={q.no}/>}
            </div>
          );
        })}
      </div>
    </div>
  );
}

/** 仔细阅读文章 */
export function ReadingPanel({title,text,questions,answers,onPick,flagged,onToggleFlag,review,explains}:
  {title:string;text:string;questions:BankQuestion[];explains?:Record<string,QuestionExplain>} & PanelHandlers){
  const reader=usePassage();
  const paragraphs=useMemo(()=>text.split(/\n\s*\n/).filter(p=>p.trim()).map((p,i)=>
    <p key={i}>{normText(p)}</p>
  ),[text]);
  const show=useCallback(()=>reader.show(''),[reader.show]);
  return (
    <div className="paired-reading" data-collapsed={!reader.open}>
      <PassageText title={title+' · 原文'} reader={reader}>{paragraphs}</PassageText>
      <div className="pair-questions">
        {questions.map(q=><QuestionCard key={q.no} q={q} value={answers[q.no]}
          onChange={onPick} review={review?.get(q.no)??null} flagged={flagged.includes(q.no)}
          onToggleFlag={onToggleFlag} onShowPassage={show} explain={explains?.[q.no]??null}/>)}
      </div>
    </div>
  );
}

// 大屏原文和问题并排，小屏在题目旁打开同一份原文。关闭时回到原题，记住原文滚动位置。
function usePassage(){
  const [open,setOpen]=useState(true);
  const [selected,setSelected]=useState<string|null>(null);
  const show=useCallback((letter:string)=>setSelected(letter),[]);
  return {open,setOpen,selected,show,close:()=>setSelected(null)};
}
function PassageText({title,reader,children}:{title:string;reader:ReturnType<typeof usePassage>;children:React.ReactNode}){
  const dialog=useRef<HTMLDialogElement>(null);
  const inline=useRef<HTMLDivElement>(null);
  const modal=useRef<HTMLDivElement>(null);
  const lastScroll=useRef(0);
  const {open,setOpen,selected,close}=reader;
  useEffect(()=>{
    const box=dialog.current,reading=modal.current;
    if(!box||!reading||selected===null)return;
    box.showModal();
    const paragraph=[...reading.querySelectorAll<HTMLElement>('[data-paragraph]')].find(el=>el.dataset.paragraph===selected);
    if(paragraph){
      paragraph.dataset.selected='true';
      paragraph.scrollIntoView({block:'start'});
    }else reading.scrollTop=inline.current?.scrollTop??lastScroll.current;
    return ()=>{box.close();};
  },[selected]);
  function dismiss(){
    lastScroll.current=modal.current?.scrollTop??0;
    if(inline.current)inline.current.scrollTop=lastScroll.current;
    close();
  }
  return (
    <div className="passage-panel">
      <button type="button" className="toggle-passage" aria-expanded={open} onClick={()=>setOpen(!open)}>
        <span>{title}</span><span>{open?'收起':'展开'}</span>
      </button>
      <div ref={inline} tabIndex={0} lang="en" role="region" aria-label={title} className="passage-body" hidden={!open}>{children}</div>
      {selected!==null&&<dialog className="passage-dialog" ref={dialog} aria-label={title} onCancel={dismiss}
        onClick={e=>{if(e.target===e.currentTarget)dismiss();}}>
        <header><strong>{title}</strong><button type="button" autoFocus onClick={dismiss}>回到题目</button></header>
        <div ref={modal} role="region" tabIndex={0} aria-label={title} lang="en" className="passage-body">{children}</div>
      </dialog>}
    </div>
  );
}
