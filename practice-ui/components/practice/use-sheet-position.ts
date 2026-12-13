import {useEffect,useRef,useState,type RefObject} from "react";

type Column = RefObject<HTMLDivElement|null>;

export function useSheetPosition(paper:Column, sheet:Column, desktop:boolean) {
  const [current,setCurrent]=useState<number|null>(null);
  const latest=useRef<number|null>(null);
  useEffect(()=>{
    if(!paper.current||!sheet.current)return;
    const column=paper.current,card=sheet.current;
    const wide=window.matchMedia("(min-width: 64rem)");
    const markers=Array.from(column.querySelectorAll<HTMLElement>(
      "[data-first-question],[id^='q'],[id^='review-q'],#part-writing,#part-translation"));
    const toolbar=document.querySelector<HTMLElement>('.paper-toolbar');
    let limits:number[]=[];
    const questionOf=(el:HTMLElement)=>Number(el.dataset.firstQuestion||el.id.match(/q(\d+)$/)?.[1])||null;
    let frame=0;

    function show(number:number|null,force=false){
      if(!force&&latest.current===number)return;
      latest.current=number;
      setCurrent(number);
      if(!number)return;
      const scrollBox=desktop?card:card.closest<HTMLElement>(".drawer-panel");
      const link=card.querySelector<HTMLAnchorElement>(`.grid a[href="#q${number}"]`);
      if(!scrollBox||!link||scrollBox.scrollHeight<=scrollBox.clientHeight)return;
      // 只移动答题卡，避免 scrollIntoView 把用户正在读的正文带走。
      const box=scrollBox.getBoundingClientRect(),item=link.getBoundingClientRect();
      if(item.bottom>box.bottom-8)scrollBox.scrollTop+=item.bottom-box.bottom+8;
      else if(item.top<box.top+8)scrollBox.scrollTop+=item.top-box.top-8;
    }
    function measure(force=false){
      if(desktop!==wide.matches)return;
      // 每题上方的材料提示、吸顶播放器和选词空的偏移并不相同。
      // 只在尺寸变化时读取各锚点的实际偏移，避免滚动时反复计算样式。
      if(force||!limits.length){
        limits=markers.map(el=>parseFloat(getComputedStyle(el).scrollMarginTop)+(el.dataset.firstQuestion?66:2));
      }
      let number:number|null=null,previousTop=-Infinity;
      for(const [i,el] of markers.entries()){
        const top=el.getBoundingClientRect().top;
        if(top>limits[i])break;
        // 同行有多个选词空，点题号跳转时优先保留所选的空。
        if(top>previousTop+2||location.hash==="#"+el.id){
          number=questionOf(el);previousTop=top;
        }
      }
      // 末题以下内容比大屏高度小时，浏览器会截短最后一次锚点滚动。
      const requested=location.hash.match(/^#(?:review-)?q(\d+)$/);
      if(requested&&window.scrollY+innerHeight>=document.documentElement.scrollHeight-2){
        const rect=document.getElementById(location.hash.slice(1))?.getBoundingClientRect();
        if(rect&&rect.top>=0&&rect.top<innerHeight)number=Number(requested[1]);
      }
      show(number,force);
    }
    const schedule=()=>{
      if(!frame)frame=requestAnimationFrame(()=>{frame=0;measure();});
    };
    const resize=()=>measure(true);
    const focus=(event:Event)=>{
      if(desktop!==wide.matches)return;
      const target=(event.target as HTMLElement).closest<HTMLElement>("[id^='q'],[id^='review-q']");
      if(target)show(questionOf(target));
    };
    measure(true);
    const observer=new ResizeObserver(resize);
    if(toolbar)observer.observe(toolbar);
    observer.observe(card);
    window.addEventListener("scroll",schedule,{passive:true});
    window.addEventListener("resize",resize);
    window.addEventListener("hashchange",schedule);
    column.addEventListener("focusin",focus);
    return ()=>{
      observer.disconnect();
      cancelAnimationFrame(frame);
      window.removeEventListener("scroll",schedule);
      window.removeEventListener("resize",resize);
      window.removeEventListener("hashchange",schedule);
      column.removeEventListener("focusin",focus);
    };
  },[paper,sheet,desktop]);
  return current;
}
