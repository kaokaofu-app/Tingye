"use client";

import { Fragment,memo,useEffect,useLayoutEffect,useMemo,useRef,useState,useSyncExternalStore } from "react";
import { materialName, materialRange } from "../../../public/exam-sections.mjs";
import {bindPracticeVolume} from "../../../public/audio-level.mjs";
import {allowEdit,lockEvent,practiceLocked} from "@/lib/practice-lock";
import {PaperContext,usePaperContext} from "@/lib/review-tools";
import type {Attempt,Desk,Paper} from "@/lib/local-paper";
const Link="a";
import {
  ArrowLeft,
  CheckCircle2,
  Clock,
  ListChecks,
  RotateCcw,
  Send,
  Trophy,
  X,
} from "lucide-react";

import {
  gradeExam,
  sectionsOf,
  type BankQuestion,
  type ExamBank,
  type ExamMeta,
  type QuestionExplain,
  type ScoreBreakdown,
  type SectionDef,
} from "@/lib/bank";

import { QuestionCard, type ReviewState } from "@/components/practice/question-card";
import { TranslationCard, WritingCard } from "@/components/practice/paper-parts";
import { ClozePanel, MatchingPanel, ReadingPanel } from "@/components/practice/passages";
import { useSheetPosition } from "./use-sheet-position";
import { usePaperSession } from "./use-paper-session";
import { cn } from "@/lib/utils";

type Answers = Record<string, string>;

function fmtTime(sec: number): string {
  const s = Math.max(0, sec);
  const h = Math.floor(s / 3600);
  const m = Math.floor((s % 3600) / 60);
  const r = s % 60;
  const pad = (n: number) => String(n).padStart(2, "0");
  return h > 0 ? `${h}:${pad(m)}:${pad(r)}` : `${pad(m)}:${pad(r)}`;
}

function createClock(attempt:Attempt){
  // 系统时钟回拨或时区调整不应改变当前用时。
  let offset=attempt.readElapsedMs(),anchor=performance.now(),paused=practiceLocked();
  const milliseconds=()=>offset+(attempt.result||paused?0:Math.max(0,Math.floor(performance.now()-anchor)));
  function sync(){
    const other=attempt.readElapsedMs();
    if(other>milliseconds()){offset=other;anchor=performance.now();}
  }
  function persist(){
    if(!attempt.result && attempt.current()){sync();return attempt.saveElapsed(milliseconds());}
    return false;
  }
  const listeners=new Set<()=>void>();
  let timer=0;
  // 模考期间只累计模考用时，解锁后沿用暂停前的整卷用时。
  function pause(next:boolean){
    if(paused===next||attempt.result)return;
    offset=milliseconds();anchor=performance.now();paused=next;
    if(paused)persist();else sync();
    listeners.forEach(fn=>fn());
  }
  return {milliseconds,seconds:()=>Math.floor(milliseconds()/1000),sync,persist,pause,
    subscribe(listener:()=>void){
      listeners.add(listener);
      if(!timer && !attempt.result)timer=window.setInterval(()=>listeners.forEach(fn=>fn()),500);
      return ()=>{listeners.delete(listener);if(!listeners.size){clearInterval(timer);timer=0;}};
    }};
}
type PaperClock=ReturnType<typeof createClock>;
function Elapsed({clock}:{clock:PaperClock}){
  // 只有时间文字订阅秒数；题目、音频和长文章不随着跳秒重新渲染。
  return <>{fmtTime(useSyncExternalStore(clock.subscribe,clock.seconds))}</>;
}

function MissingRecording({paper}:{paper:Paper}){
  const [alternatives,setAlternatives]=useState<{id:string,title:string}[]>([]);
  useEffect(()=>{
    if(paper.listening.materialPaper)return;
    // 目录只是替代入口，获取目录不应阻塞这份试卷的阅读或交卷。
    const abort=new AbortController();
    fetch('/api/library?view=summary',{signal:abort.signal}).then(r=>r.ok?r.json():[]).then((rows:{id:string;title:string}[])=>{
      if(!abort.signal.aborted)setAlternatives(rows.filter(r=>r.id.startsWith(paper.id.slice(0,-1))&&r.id.endsWith('-full'))
        .map(r=>({id:r.id.slice(0,-5),title:r.title})));
    }).catch(()=>{});
    return ()=>abort.abort();
  },[paper]);
  return <section className="rounded-2xl border border-border p-4"><h2>听力原声</h2>
    <p>{paper.listening.materialPaper?'本卷配套录音暂时无法载入，其他部分可以继续作答。':'本卷尚未核实对应录音。'}</p>
    <div className="review-tools">{paper.listening.materialPaper
      ? <a href={location.href} onClick={e=>{e.preventDefault();location.reload()}}>重新载入录音</a>
      : alternatives.map(row=><a key={row.id} href={'?paper='+row.id+'#q1'}>{row.title}</a>)}</div></section>;
}

function PaperRecording({src}:{src:string}){
  const {desk,graded}=usePaperContext();
  const attempt=desk.attempt;
  const audio=useRef<HTMLAudioElement>(null);
  const [failed,setFailed]=useState(false);
  const [restored,setRestored]=useState(0);
  // 从写作、阅读或成绩页进入不应产生原声流量。只有要续听时，才预取时长以核对上次位置。
  const [resume]=useState(()=>!graded && attempt.readAudio()>0);
  useLayoutEffect(()=>{
    // 原生控件第一次可操作前就设置音量，重新交卷渲染时释放旧监听器。
    if(audio.current)return bindPracticeVolume(audio.current);
  },[]);
  useEffect(()=>{
    const element=audio.current;
    if(!element)return;
    let lastSaved=-1,moved=false;
    const restore=()=>{
      const saved=attempt.readAudio()/1000;
      if(!graded&&!moved&&saved>0&&saved<element.duration-1){
        element.currentTime=saved;
        lastSaved=Math.floor(saved);
        setRestored(saved);
      }
    };
    const started=()=>{
      if(!allowEdit()||!attempt.current()){element.pause();return;}
      moved=true;
      setRestored(0);
      const position=attempt.readPosition();
      if(!graded&&(!position.startsWith('q')||Number(position.slice(1))>25))attempt.remember('q1');
    };
    const save=()=>{
      if(!moved||graded||!Number.isFinite(element.currentTime))return;
      const ms=element.ended?0:Math.round(element.currentTime*1000);
      if(attempt.saveAudio(ms))lastSaved=Math.floor(ms/1000);
    };
    const checkpoint=()=>{if(!element.paused&&Math.abs(element.currentTime-lastSaved)>=5)save();};
    // 恢复播放头，不主动播放。仅记录本页实际操作过的音频，防止后台标签覆盖进度。
    if(element.readyState>=1)restore();
    element.addEventListener('loadedmetadata',restore);
    element.addEventListener('play',started);
    element.addEventListener('timeupdate',checkpoint);
    element.addEventListener('pause',save);
    element.addEventListener('ended',save);
    window.addEventListener('pagehide',save);
    return ()=>{
      save();element.pause();
      element.removeEventListener('loadedmetadata',restore);
      element.removeEventListener('play',started);
      element.removeEventListener('timeupdate',checkpoint);
      element.removeEventListener('pause',save);
      element.removeEventListener('ended',save);
      window.removeEventListener('pagehide',save);
    };
  },[attempt,graded]);
  return <div className="paper-recording"><span>{restored?'续听 '+fmtTime(Math.floor(restored)):'整卷原声'}</span>
    <audio ref={audio} aria-label="整卷听力原声" controls preload={resume?'metadata':'none'} className="w-full" src={src}
      onError={()=>setFailed(true)} onLoadedMetadata={()=>setFailed(false)}/>
    {failed&&<button type="button" onClick={()=>audio.current?.load()}>重试录音</button>}
  </div>;
}

export default function QuizRunner({desk,onCommit,focusOnOpen}:{desk:Desk;onCommit:()=>void;focusOnOpen:boolean}) {
  const {bank,extra,meta,attempt}=desk;
  const graded=Boolean(attempt.result);
  const clock=useMemo(()=>createClock(attempt),[attempt]);
  const {answers,drafts,flagged,changeDraft,pick,toggleFlag,saveMessage,setNotice,
    dirty,issues,resolveDraft,blocked,hasPending}=usePaperSession(attempt,clock,onCommit);
  const [sheetOpen,setSheetOpen]=useState(false);
  const mobileSheet=useRef<HTMLDialogElement>(null);
  const paperColumn=useRef<HTMLDivElement>(null);
  const toolbar=useRef<HTMLDivElement>(null);
  useLayoutEffect(()=>{
    const bar=toolbar.current;
    if(!bar)return;
    // 横竖屏切换和错误提示都会改变顶栏高度，题号定位使用实际尺寸。
    const size=()=>bar.parentElement?.style.setProperty('--paper-toolbar',bar.offsetHeight+'px');
    size();
    const observer=new ResizeObserver(size);
    observer.observe(bar);
    return ()=>observer.disconnect();
  },[]);
  useLayoutEffect(()=>{
    const requested=location.hash.slice(1);
    const anchor=/^(?:q\d+|review-q\d+|part-(?:writing|translation)|report)$/.test(requested)?
      document.getElementById(requested):null;
    const target=anchor||(!focusOnOpen&&document.getElementById(attempt.readPosition()));
    if(target)target.scrollIntoView({block:'start',behavior:'instant'});
    else if(focusOnOpen){
      window.scrollTo({top:0,behavior:'instant'});
    }
  },[focusOnOpen,attempt]);
  useEffect(()=>{
    if(!sheetOpen)return;
    const dialog=mobileSheet.current,wide=window.matchMedia('(min-width:64rem)');
    const resize=()=>{if(wide.matches)setSheetOpen(false);};
    dialog?.showModal();wide.addEventListener('change',resize);
    return ()=>{wide.removeEventListener('change',resize);dialog?.close();};
  },[sheetOpen]);
  const sections = useMemo(() => (bank ? sectionsOf(bank) : []), [bank]);

  const review = useMemo(() => {
    if (!bank || !graded) return null;
    const m = new Map<number, ReviewState>();
    for (const q of bank.questions) {
      const my = answers[String(q.no)];
      m.set(q.no, { my, correct: !!my && my.toUpperCase() === q.answer.toUpperCase() });
    }
    return m;
  }, [bank, graded, answers]);

  const breakdown = useMemo<ScoreBreakdown | null>(
    () => (bank && graded ? gradeExam(bank, answers) : null),
    [bank, graded, answers]
  );

  const answeredCount = bank ? bank.questions.filter((q) => answers[String(q.no)]).length : 0;
  const total = bank?.questions.length ?? 0;

  const confirmation=useRef<HTMLDialogElement>(null);
  useLayoutEffect(()=>{
    const pause=()=>{
      const locked=practiceLocked();
      clock.pause(locked);
      if(locked){
        setSheetOpen(false);
        confirmation.current?.close();
      }
    };
    pause();
    document.addEventListener(lockEvent,pause);
    return ()=>document.removeEventListener(lockEvent,pause);
  },[clock]);
  function submit(){
    setSheetOpen(false);
    if(!graded&&!blocked&&!hasPending()&&allowEdit())confirmation.current?.showModal();
  }
  function redo(){setSheetOpen(false);if(graded&&!blocked&&allowEdit())confirmation.current?.showModal();}
  const committing=useRef(false);
  async function confirmAction(){
    if(committing.current)return;
    if(blocked||hasPending()||!allowEdit())return;
    committing.current=true;
    const ok=await attempt.exclusive(()=>{
      if(hasPending())return false;
      return graded?attempt.redo():attempt.finish(clock.milliseconds());
    });
    if(ok){
      history.replaceState(null,'',location.pathname+location.search);
      onCommit();
    }
    else {committing.current=false;if(!practiceLocked())setNotice('保存失败，本轮作答仍在。请检查浏览器存储空间后重试。');}
  }
  const unanswered=bank.questions.find(q=>!answers[q.no]);
  const emptyDrafts=[!drafts.writing.trim()&&'写作',!drafts.translation.trim()&&'翻译'].filter(Boolean);
  const jumpTo=(id:string)=>{
    setSheetOpen(false);
    confirmation.current?.close();
    location.hash=id;
    document.getElementById(id)?.scrollIntoView({block:'start'});
  };
  const audioSrc=desk.recording?.audio.src||null;
  return (
    <PaperContext.Provider value={{desk,graded,drafts,answers,changeDraft,issues,resolveDraft,blocked}}>
    <div className="exam-workspace">
      <dialog ref={confirmation} className="confirm-box" aria-labelledby="confirm-title">
        <form method="dialog">
          <h2 id="confirm-title">{graded?'重新作答这套试卷？':'确认提交整套试卷？'}</h2>
          {graded?<p>新一轮将从空白答卷开始。历史成绩摘要和错题本保留，上一轮的逐题详情将不再展示。</p>:
            <>
              <p>已答 {answeredCount} / {total} 道客观题。交卷后可对照原文和答案。</p>
              {(unanswered||emptyDrafts.length>0||flagged.length>0)&&
                <section className="check-before-submit" aria-label="交卷前检查">
                  {unanswered&&<button type="button" onClick={()=>jumpTo('q'+unanswered.no)}>
                    还有 {total-answeredCount} 道未答，去第 {unanswered.no} 题 <span>›</span></button>}
                  {emptyDrafts.length>0&&<button type="button" onClick={()=>jumpTo(drafts.writing.trim()?'part-translation':'part-writing')}>
                    {emptyDrafts.join('、')}尚未填写 <span>›</span></button>}
                  {flagged.length>0&&<button type="button" onClick={()=>jumpTo('q'+flagged[0])}>
                    查看 {flagged.length} 道标记题 <span>›</span></button>}
                </section>}
            </>}
          <div><button autoFocus>取消</button><button onClick={confirmAction} disabled={blocked||!!dirty}>{graded?'开始重做':'确认交卷'}</button></div>
        </form>
      </dialog>
      {/* 顶栏 */}
      <div ref={toolbar} className="paper-toolbar sticky top-16 z-30 -mx-4 mb-4 border-b border-border bg-white/85 px-4 py-2 backdrop-blur dark:bg-[#191510]/85">
        <div className="container mx-auto flex max-w-7xl items-center gap-3">
          <Link href="/#papers" className="paper-back rounded-lg p-1.5 text-muted hover:text-foreground" aria-label="返回题库" title="返回题库">
            <ArrowLeft className="h-5 w-5" />
          </Link>
          <div className="min-w-0 flex-1">
            <h1 className="truncate text-sm font-semibold text-foreground">
              {meta.level === "cet4" ? "四级" : "六级"} · {meta.title}
              {meta.readingOnly ? "（阅读部分）" : ""}
            </h1>
            <p className="text-xs text-muted">
              {graded?'已交卷':'已答'} {answeredCount}/{total}
              {flagged.length > 0 ? ` · 标记 ${flagged.length}` : ""}
              <span className="time-mobile"> · <Elapsed clock={clock}/></span>
            </p>
          </div>
          <span className="hidden items-center gap-1 text-sm text-muted sm:flex">
            <Clock className="h-4 w-4" /> <Elapsed clock={clock}/>
          </span>
          <button type="button" aria-haspopup="dialog" onClick={() => setSheetOpen(true)}
            className="paper-sheet-trigger rounded-lg border border-border px-3 py-1.5 text-sm text-foreground lg:hidden">
            答题卡
          </button>
          {graded && (
            <button
              type="button"
              onClick={redo}
              disabled={blocked}
              className="hidden lg:flex items-center gap-1 rounded-lg border border-border px-3 py-1.5 text-sm text-foreground"
            >
              <RotateCcw className="h-4 w-4" /> 重做
            </button>
          )}
          {!graded && (
            <button
              type="button"
              onClick={submit}
              disabled={blocked||!!dirty}
              className="btn-press hidden items-center gap-1 rounded-lg bg-primary px-3 py-1.5 text-sm font-medium text-primary-foreground hover:bg-primary-hover lg:flex"
            >
              <Send className="h-4 w-4" /> 交卷
            </button>
          )}
        </div>
        <div className="paper-notice" role="status">{saveMessage}
          {dirty&&!blocked&&<button type="button" onClick={()=>jumpTo('part-'+dirty)}>查看草稿</button>}
          {blocked&&<button type="button" onClick={()=>location.reload()}>重新载入</button>}
        </div>
      </div>

      <nav aria-label="试卷部分" className="desk-jumps">
        {graded&&<a className="desk-anchor" href="#report">成绩</a>}
        <a className="desk-anchor" href="#part-writing">写作</a>
        {bank.questions.some(q=>q.part==='listening')&&<a className="desk-anchor" href="#q1">听力</a>}
        <a className="desk-anchor" href="#q26">阅读</a>
        <a className="desk-anchor" href="#part-translation">翻译</a>
        {graded&&<a className="desk-anchor" href={desk.link('reading',null,'reference')}>对照原卷与解析</a>}
      </nav>
      <div className="container mx-auto flex max-w-7xl gap-6 px-4">
        <div ref={paperColumn} className="min-w-0 flex-1 space-y-8">
          {breakdown && (
            <ScorePanel
              meta={meta}
              breakdown={breakdown}
              bank={bank}
              answers={answers}
              elapsed={clock.seconds()}
              onRedo={redo}
            />
          )}

          {extra?.writing ? <WritingCard data={extra.writing} /> : null}
          {!desk.recording&&<MissingRecording paper={desk.paper}/>}

          {sections.map((s) => (
            <SectionBlock
              key={s.key}
              section={s}
              bank={bank}
              answers={answers}
              onPick={pick}
              review={review}
              flagged={flagged}
              onToggleFlag={toggleFlag}
              audioSrc={s.key === "listening" ? audioSrc : null}
              graded={graded}
              explains={extra?.explain}
            />
          ))}

          {extra?.translation ? <TranslationCard data={extra.translation} /> : null}

          {!graded && (
            <div className="paper-submit">
              <p className="text-sm text-muted">
                已答 {answeredCount}/{total} 题。交卷后可以查看得分、逐题解析，错题会自动进入错题本。
              </p>
              <button
                type="button"
                onClick={submit}
                disabled={blocked||!!dirty}
                className="btn-press flex items-center gap-2 rounded-xl bg-primary px-6 py-2.5 font-medium text-primary-foreground hover:bg-primary-hover"
              >
                <Send className="h-4 w-4" /> 交卷并查看结果
              </button>
            </div>
          )}
        </div>

        {/* 桌面答题卡 */}
        <aside className="hidden w-72 shrink-0 lg:block">
          <AnswerSheet
            paperColumn={paperColumn}
            desktop
            bank={bank}
            sections={sections}
            answers={answers}
            flagged={flagged}
            review={review}
            clock={clock}
            onSubmit={submit}
            onRedo={redo}
            graded={graded}
          />
        </aside>
      </div>

      {/* 移动端答题卡抽屉 */}
      {sheetOpen && (
        <dialog ref={mobileSheet} className="paper-drawer" aria-label="移动答题卡" onCancel={()=>setSheetOpen(false)} onClick={e=>{if(e.target===e.currentTarget)setSheetOpen(false)}}>
          <div onClick={e=>{if((e.target as Element).closest("a"))setSheetOpen(false)}} className="drawer-panel w-80 max-w-[85%] overflow-y-auto bg-background p-4">
            <div className="mb-3 flex items-center justify-between">
              <span className="font-semibold text-foreground">答题卡</span>
              <button type="button" autoFocus aria-label="关闭答题卡" onClick={() => setSheetOpen(false)} className="p-1 text-muted">
                <X className="h-5 w-5" />
              </button>
            </div>
            <AnswerSheet
              paperColumn={paperColumn}
              bank={bank}
              sections={sections}
              answers={answers}
              flagged={flagged}
              review={review}
              clock={clock}
              onSubmit={submit}
              onRedo={redo}
              graded={graded}
            />
          </div>
        </dialog>
      )}
    </div></PaperContext.Provider>
  );
}

/* ------------------------------------------------------------------ */

function PassageLookup({number}:{number:number}){
  const {desk,graded,blocked}=usePaperContext();
  if(!graded||blocked)return null;
  return <a className="passage-lookup" href={desk.link('reading',number,'lookup')}>原文查词</a>;
}

// 作文输入只更新编辑区，不重复排版整套听力和阅读。
const SectionBlock=memo(function SectionBlock({
  section,
  bank,
  answers,
  onPick,
  review,
  flagged,
  onToggleFlag,
  audioSrc,
  graded,
  explains,
}: {
  section: SectionDef;
  bank: ExamBank;
  answers: Answers;
  onPick: (no: number, letter: string) => Promise<boolean>;
  review: Map<number, ReviewState> | null;
  flagged: number[];
  onToggleFlag: (no: number) => void;
  audioSrc: string | null;
  graded: boolean;
  explains?: Record<string, QuestionExplain>;
}) {
  const qs = bank.questions.filter((q) => q.no >= section.from && q.no <= section.to);
  if (!qs.length) return null;

  return (
    <section className="space-y-3" data-part={section.key} data-first-question={qs[0].no}>
      <div className="flex flex-wrap items-baseline justify-between gap-2 border-b border-border pb-2">
        <h2 className="text-lg font-bold text-foreground">{section.label}</h2>
        {graded && qs[0].part==='reading' && <PassageLookup number={qs[0].no}/>}
        <span className="text-xs text-muted">
          第 {section.from}-{section.to} 题
        </span>
      </div>
      {section.hint && <p className="text-xs text-muted">{section.hint}</p>}
      {section.key !== "listening" && qs[0].instructions && <p className="question-instructions" lang="en">{qs[0].instructions}</p>}

      {audioSrc && (
        <PaperRecording src={audioSrc}/>
      )}

      {section.key === "cloze" && bank.passages.cloze && (
        <ClozePanel passage={bank.passages.cloze} answers={answers} onPick={onPick} review={review}
          flagged={flagged} onToggleFlag={onToggleFlag}/>
      )}

      {section.key === "matching" && bank.passages.matching && (
        <MatchingPanel
          passage={bank.passages.matching}
          questions={qs}
          answers={answers}
          onPick={onPick}
          review={review}
          flagged={flagged}
          onToggleFlag={onToggleFlag}
        />
      )}

      {/* 听力：按题组说明分组 */}
      {section.key === "listening" && (
        <ListeningGroups
          questions={qs}
          answers={answers}
          onPick={onPick}
          review={review}
          flagged={flagged}
          onToggleFlag={onToggleFlag}
          explains={explains}
        />
      )}

      {/* 仔细阅读：逐题 */}
      {(section.key === "passage1" || section.key === "passage2") && bank.passages[section.key] && (
        <ReadingPanel title={section.short} text={bank.passages[section.key]!.text}
          questions={qs} answers={answers} onPick={onPick} review={review}
          flagged={flagged} onToggleFlag={onToggleFlag} explains={explains}/>
      )}

      {/* 选词填空：交卷后逐空展示正解 */}
      {section.key === "cloze" && graded && (
        <div className="space-y-2">
          {qs.map((q) => (
            <QuestionCard
              key={q.no}
              anchorId={`review-q${q.no}`}
              q={q}
              value={answers[String(q.no)]}
              review={review?.get(q.no) ?? null}
              explain={explains?.[String(q.no)] ?? null}
            />
          ))}
        </div>
      )}
    </section>
  );
});

function ListeningGroups({
  questions,
  answers,
  onPick,
  review,
  flagged,
  onToggleFlag,
  explains,
}: {
  questions: BankQuestion[];
  answers: Answers;
  onPick: (no: number, letter: string) => void;
  review: Map<number, ReviewState> | null;
  flagged: number[];
  onToggleFlag: (no: number) => void;
  explains?: Record<string, QuestionExplain>;
}) {
  const groups: { note: string; items: BankQuestion[] }[] = [];
  for (const q of questions) {
    const note = q.groupNote ?? "";
    const last = groups[groups.length - 1];
    if (last && last.note === note) last.items.push(q);
    else groups.push({ note, items: [q] });
  }

  return (
    <div className="space-y-4">
      {groups.map((g, i) => (
        <div key={i} className="space-y-3">
          {g.note && (
            <p className="rounded-xl bg-primary-soft/60 px-3 py-2 text-xs text-primary-strong">
              {g.note.replace(/\.$/, "")}
            </p>
          )}
          {g.items.map((q) => (
            <Fragment key={q.no}>
            {q.material?.from === q.no && (
              <h3 className="listening-material"><span>{materialName(q.material)}</span><small>{materialRange(q.material)}</small></h3>
            )}
            {q.instructions && <p className="question-instructions" lang="en">{q.instructions}</p>}
            <QuestionCard
              key={q.no}
              q={q}
              value={answers[String(q.no)]}
              onChange={onPick}
              review={review?.get(q.no) ?? null}
              flagged={flagged.includes(q.no)}
              onToggleFlag={onToggleFlag}
              explain={explains?.[String(q.no)] ?? null}
            />
            </Fragment>
          ))}
        </div>
      ))}
    </div>
  );
}

function AnswerSheet({
  paperColumn,
  desktop=false,
  bank,
  sections,
  answers,
  flagged,
  review,
  clock,
  onSubmit,
  onRedo,
  graded,
}: {
  paperColumn: React.RefObject<HTMLDivElement|null>;
  desktop?: boolean;
  bank: ExamBank;
  sections: SectionDef[];
  answers: Answers;
  flagged: number[];
  review: Map<number, ReviewState> | null;
  clock: PaperClock;
  onSubmit: () => void;
  onRedo: () => void;
  graded: boolean;
}) {
  const answered = bank.questions.filter((q) => answers[String(q.no)]).length;
  const pct = bank.questions.length ? Math.round((answered / bank.questions.length) * 100) : 0;
  const {blocked,issues,drafts}=usePaperContext();
  const disabled=blocked||!!Object.keys(issues).length;
  const sheetRef=useRef<HTMLDivElement>(null);
  const current=useSheetPosition(paperColumn,sheetRef,desktop);

  return (
    <div ref={sheetRef} role={desktop?'region':undefined} aria-label={desktop?'答题卡题号导航':undefined}
      tabIndex={desktop?0:undefined}
      className={cn("answer-sheet space-y-4",desktop&&"desktop-answer-sheet")}>
      <div>
        <div className="mb-1 flex items-center justify-between text-sm">
          <span className="font-semibold text-foreground">{desktop ? "答题卡" : "已答题数"}</span>
          <span className="text-muted">
            {answered}/{bank.questions.length}
          </span>
        </div>
        <div className="h-2 overflow-hidden rounded-full bg-[#fff1d6] dark:bg-[#3a3122]">
          <div className="h-full rounded-full bg-primary transition-all" style={{ width: `${pct}%` }} />
        </div>
        <p className="mt-1 flex items-center gap-1 text-xs text-muted">
          <Clock className="h-3 w-3" /> 用时 <Elapsed clock={clock}/>
        </p>
        <nav className="sheet-tools" aria-label="试卷快速定位">
          {graded&&<a href="#report">成绩</a>}
          <a href="#part-writing">写作{drafts.writing.trim()?' ✓':''}</a>
          <a href="#part-translation">翻译{drafts.translation.trim()?' ✓':''}</a>
          {!!flagged.length&&<a href={'#q'+flagged[0]}>标记 {flagged.length}</a>}
        </nav>
      </div>

      {sections.map((s) => {
        const qs = bank.questions.filter((q) => q.no >= s.from && q.no <= s.to);
        if (!qs.length) return null;
        return (
          <div key={s.key}>
            <p className="mb-1.5 text-xs font-medium text-muted">{s.short}</p>
            <div className="grid grid-cols-7 gap-1.5">
              {qs.map((q) => {
                const st = review?.get(q.no);
                const done = !!answers[String(q.no)];
                return (
                  <a
                    key={q.no}
                    href={`#q${q.no}`}
                    data-flagged={flagged.includes(q.no)}
                    data-state={st?st.correct?'correct':done?'wrong':'blank':done?'selected':'blank'}
                    aria-label={q.no+' 题，'+(st?st.correct?'答对':done?'答错':'未答':done?'已答':'未答')+
                      (flagged.includes(q.no)?'，已标记':'')}
                    aria-current={current===q.no?'location':undefined}
                    className={cn(
                      "flex h-7 items-center justify-center rounded-md text-xs font-medium transition-colors",
                      st
                        ? st.correct
                          ? "bg-success/15 text-success"
                          : done
                            ? "bg-danger/15 text-danger"
                            : "bg-[#fff1d6] text-muted dark:bg-[#3a3122]"
                        : done
                          ? "bg-primary text-primary-foreground"
                          : "bg-[#fff1d6] text-muted hover:bg-primary-soft dark:bg-[#3a3122]",
                      flagged.includes(q.no) && "ring-2 ring-[#ffcd68]"
                    )}
                  >
                    {q.no}
                  </a>
                );
              })}
            </div>
          </div>
        );
      })}

      {!graded ? (
        <button
          type="button"
          onClick={onSubmit}
          disabled={disabled}
          className="btn-press flex w-full items-center justify-center gap-2 rounded-xl bg-primary px-4 py-2.5 font-medium text-primary-foreground hover:bg-primary-hover"
        >
          <Send className="h-4 w-4" /> 交卷
        </button>
      ) : (
        <button
          type="button"
          onClick={onRedo}
          disabled={disabled}
          className="flex w-full items-center justify-center gap-2 rounded-xl border border-border px-4 py-2.5 font-medium text-foreground hover:bg-[#fffaf0] dark:hover:bg-[#2b2418]"
        >
          <RotateCcw className="h-4 w-4" /> 重新作答
        </button>
      )}
      {!graded&&<p className="flex items-start gap-1.5 text-xs text-muted">
        <ListChecks className="mt-0.5 h-3.5 w-3.5 shrink-0" />
        {disabled?'请先处理页面顶部的保存提示。':'作答保存在本机浏览器，回来可从上次作答的题目继续。'}
      </p>}
    </div>
  );
}

function ScorePanel({
  meta,
  breakdown,
  bank,
  answers,
  elapsed,
  onRedo,
}: {
  meta: ExamMeta;
  breakdown: ScoreBreakdown;
  bank: ExamBank;
  answers: Answers;
  elapsed: number;
  onRedo: () => void;
}) {
  const wrong = bank.questions.filter((q) => {
    const my = answers[String(q.no)];
    return !my || my.toUpperCase() !== q.answer.toUpperCase();
  });
  const rate = breakdown.total ? Math.round((breakdown.correct / breakdown.total) * 100) : 0;
  const {desk,blocked}=usePaperContext();
  const {attempt}=desk;
  const saved=attempt.result;
  const changed=saved&&(saved.right!==breakdown.correct||saved.right+saved.wrong!==breakdown.answered||
    saved.blank!==breakdown.total-breakdown.answered);
  const date=(ms:number)=>ms&&ms<=8640000000000000?new Date(ms).toLocaleString('zh-CN',{year:'numeric',month:'numeric',day:'numeric',hour:'2-digit',minute:'2-digit'}):'时间未记录';
  const firstWrong=wrong.find(q=>answers[q.no])??wrong[0];
  const reviewLink=(q:BankQuestion)=>q.part==='listening'&&desk.recording?desk.link('listening',q.no,'evidence'):
    (q.kind==='cloze'?'#review-q':'#q')+q.no;

  return (
    <section id="report" aria-label="本次成绩" className="paper-score animate-fade-in-up space-y-4">
      {changed&&<p role="status" className="text-sm text-muted">
        交卷记录为答对 {saved.right} 题、答错 {saved.wrong} 题、未答 {saved.blank} 题。
        下方按当前题库重新核对，历史成绩保留原值。
      </p>}
      <div className="flex flex-wrap items-center gap-4">
        <Trophy className="h-8 w-8 text-primary-strong" />
        <div>
          <h2 className="text-sm text-muted">第 {attempt.round+1} 次作答 · {date(attempt.result.submittedAt)}</h2>
          <p className="text-2xl font-bold text-foreground">
            {breakdown.score}
            <span className="text-base font-normal text-muted"> / {breakdown.max} 分</span>
          </p>
          <p className="text-xs text-muted">客观题估分 · {bank.questions.length===30?'仅含阅读':'听力与阅读'}，仅供练习参考</p>
        </div>
        <div className="ml-auto grid grid-cols-3 gap-4 text-center">
          <Stat label="正确率" value={`${rate}%`} />
          <Stat label="答对" value={`${breakdown.correct}/${breakdown.total}`} />
          <Stat label="用时" value={fmtTime(elapsed)} />
        </div>
      </div>

      <div className="score-sections">
        {breakdown.bySection.map((s) => (
          <a key={s.key} href={'#q'+sectionsOf(bank).find(part=>part.key===s.key)?.from}
            className="rounded-xl border border-border bg-white p-3 dark:bg-[#211c14]">
            <p className="text-xs text-muted">{s.label}</p>
            <p className="text-lg font-semibold text-foreground">
              {s.correct}
              <span className="text-sm font-normal text-muted">/{s.total}</span>
            </p>
            <p className="text-xs text-muted">
              {s.score} / {s.max} 分
            </p>
          </a>
        ))}
      </div>

      <div className="score-actions">
        <span className="flex items-center gap-1 text-sm text-foreground">
          <CheckCircle2 className="h-4 w-4 text-success" />
          {wrong.length?'答错 '+(breakdown.answered-breakdown.correct)+' 题 · 未答 '+(breakdown.total-breakdown.answered)+' 题':'客观题全部答对'}
        </span>
        {firstWrong&&<a className="start-review" href={reviewLink(firstWrong)}>
          从第 {firstWrong.no} 题开始订正
        </a>}
        <Link href="/#mistakes" className="text-sm font-medium text-primary-strong hover:underline">
          去错题本查看 →
        </Link>
        <button type="button" onClick={onRedo} disabled={blocked} className="ml-auto text-sm text-muted hover:text-foreground">
          重做本卷
        </button>
      </div>

      {wrong.length > 0 && (
        <details className="rounded-xl border border-border bg-white p-3 dark:bg-[#211c14]">
          <summary className="cursor-pointer text-sm font-medium text-foreground">
            本次答错/未答的 {wrong.length} 题
          </summary>
          <div className="mt-3 flex flex-wrap gap-2">
            {wrong.map((q) => (
              <a
                key={q.no}
                href={reviewLink(q)}
                className="rounded-md bg-danger/10 px-2 py-1 text-xs text-danger hover:bg-danger/20"
              >
                {q.no}（你的：{answers[String(q.no)] ?? "未答"} / 正确：{q.answer}）{q.part==='listening'&&desk.recording?'听原句':''}
              </a>
            ))}
          </div>
        </details>
      )}
      {attempt.history.length>0&&<details className="score-history">
        <summary>历史成绩 · {attempt.history.length} 次</summary>
        <ol>{[...attempt.history].reverse().map(row=>
          <li key={row.round}>
            <strong>第 {row.round+1} 次</strong>
            <span>{date(row.submittedAt)}</span>
            <span>答对 {row.right}/{row.right+row.wrong+row.blank}</span>
            <span>用时 {fmtTime(Math.floor(row.elapsedMs/1000))}</span>
          </li>
        )}</ol>
      </details>}
    </section>
  );
}

function Stat({ label, value }: { label: string; value: string }) {
  return (
    <div>
      <p className="text-xs text-muted">{label}</p>
      <p className="text-lg font-semibold text-foreground">{value}</p>
    </div>
  );
}
