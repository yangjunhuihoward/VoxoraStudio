import {useLayoutEffect,useRef,type RefObject} from 'react';
import {currentCue,pages} from './subtitlePages';
import type {Line} from './voiceOverScript';

export function VoiceCaptions({player,rows,font,color,bg,visible}:{
 player:RefObject<HTMLVideoElement|null>;rows:Line[];font:number;color:string;bg:string;visible:boolean;
}){
 const root=useRef<HTMLDivElement>(null);
 useLayoutEffect(()=>{
  const panel=root.current!,media=player.current;
  panel.replaceChildren();
  if(!media||!visible)return;
  let frame=0,live=true;
  const ctx=document.createElement('canvas').getContext('2d')!;
  let active:Line|undefined,items:ReturnType<typeof pages>=[],shown:typeof items[number]|undefined;
  const render=()=>{
   if(!live||media!==player.current)return;
   const ms=media.currentTime*1000;
   const row=media.ended||media.readyState<1?undefined:currentCue(rows,ms);
   if(active!==row){
    active=row;
    const style=getComputedStyle(panel);
    const width=panel.clientWidth-parseFloat(style.paddingLeft)-parseFloat(style.paddingRight)-3;
    ctx.font=style.fontWeight+' '+style.fontSize+' '+style.fontFamily;
    ctx.letterSpacing=style.letterSpacing==='normal'?'0px':style.letterSpacing;
    items=row?pages(row,width,s=>ctx.measureText(s).width):[];
   }
   const page=currentCue(items,ms);
   if(page===shown)return;
   shown=page;
   panel.replaceChildren(...(page?.lines??[]).map(text=>{
    const line=document.createElement('span');
    line.textContent=text;
    return line;
   }));
  };
  const layout=()=>{active=undefined;items=[];render()};
  const tick=()=>{
   cancelAnimationFrame(frame);render();
   if(live&&!media.paused&&!media.ended)frame=requestAnimationFrame(tick);
  };
  const events=['play','playing','pause','seeking','seeked','loadedmetadata','timeupdate','ratechange','ended','emptied'];
  for(const event of events)media.addEventListener(event,tick);
  const observer=new ResizeObserver(layout);
  observer.observe(panel);
  document.fonts.addEventListener('loadingdone',layout);
  window.addEventListener('resize',layout);
  tick();
  return ()=>{
   live=false;cancelAnimationFrame(frame);observer.disconnect();
   for(const event of events)media.removeEventListener(event,tick);
   document.fonts.removeEventListener('loadingdone',layout);
   window.removeEventListener('resize',layout);
  };
 },[player,rows,font,visible]);
 return <div className="vo-prompt" ref={root} style={{fontSize:font,color,background:bg}}/>;
}
