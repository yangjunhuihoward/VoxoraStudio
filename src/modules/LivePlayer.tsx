import {useEffect,useRef,useState} from 'react';
import {Button} from '@fluentui/react-components';
import {Cut20Regular,FullScreenMaximize20Regular,Play20Filled,Pause20Filled,Speaker220Regular,SpeakerMute20Regular} from '@fluentui/react-icons';
import {useTransport} from '../workspace';
import type {Translate} from '../ui';

export type RangeMs=[number,number];
const stamp=(ms:number)=>[Math.floor(ms/3600000),Math.floor(ms/60000)%60,Math.floor(ms/1000)%60]
 .map(x=>String(x).padStart(2,'0')).join(':')+'.'+String(ms%1000).padStart(3,'0');

function Boundary({value,label,min,max,change,locked}:{value:number;label:string;min:number;max:number;change:(n:number)=>void;locked:boolean}){
 const [draft,set]=useState<string>();
 const commit=(draft:string|undefined)=>{
  const match=draft?.trim().match(/^(\d+):([0-5]\d):([0-5]\d)(?:\.(\d{1,3}))?$/);
  const n=match?((+match[1]*60 + +match[2])*60 + +match[3])*1000+Number((match[4]??'').padEnd(3,'0')):NaN;
  if(n>=min&&n<=max&&n!==value)change(n);
  set(undefined);
 };
 return <label>{label} <input disabled={locked} value={draft??stamp(value)} onChange={e=>{
   const text=e.currentTarget.value;
   if(/^\d+:[0-5]\d:[0-5]\d\.\d{3}$/.test(text))commit(text);
   else set(text);
  }} onBlur={e=>commit(e.currentTarget.value)}
  onKeyDown={e=>{
   if(e.key==='Enter')e.currentTarget.blur();
   if(e.key==='Escape')set(undefined);
   if(['ArrowUp','ArrowDown'].includes(e.key)){
    e.preventDefault();set(undefined);change(Math.max(min,Math.min(max,value+(e.key==='ArrowUp'?1:-1)*(e.shiftKey?100:1))));
   }
  }}/></label>;
}

// Cache a bounded number of small canvases. Desktop media URLs can be cross-origin.
const strips=new Map<string,HTMLCanvasElement>();
function Film({url,ms}:{url:string;ms:number}){
 const ref=useRef<HTMLCanvasElement>(null);
 const [count,set]=useState(0);
 useEffect(()=>{
  const view=ref.current!;
  const watcher=new ResizeObserver(()=>set(Math.max(1,Math.min(24,Math.ceil(ms/250),Math.ceil(view.clientWidth/100)))));
  watcher.observe(view);return ()=>watcher.disconnect();
 },[ms]);
 useEffect(()=>{
  if(!count)return;
  const view=ref.current!,ctx=view.getContext('2d')!;
  const key=url+'|'+count;
  const cached=strips.get(key);
  if(cached){ctx.drawImage(cached,0,0);return}
  const reader=document.createElement('video');
  reader.muted=true;reader.preload='auto';
  let i=0;
  const seek=()=>{reader.currentTime=ms*(i+.5)/count/1000};
  reader.onloadedmetadata=seek;
  reader.onseeked=()=>{
   const scale=Math.min(160/reader.videoWidth,90/reader.videoHeight);
   const w=reader.videoWidth*scale,h=reader.videoHeight*scale;
   ctx.drawImage(reader,i*160+(160-w)/2,(90-h)/2,w,h);
   if(++i<count)seek();
   else{
    if(strips.size>=6)strips.delete(strips.keys().next().value!);
    const copy=document.createElement('canvas');copy.width=view.width;copy.height=view.height;
    copy.getContext('2d')!.drawImage(view,0,0);strips.set(key,copy);
   }
  };
  reader.src=url;
  return ()=>{reader.onseeked=reader.onloadedmetadata=null;reader.removeAttribute('src');reader.load()};
 },[url,count,ms]);
 return <canvas ref={ref} width={160*count} height={90}/>;
}

export function LivePlayer({url,tr,range,change,locked,initial,savePosition}:{initial:number;savePosition:(seconds:number)=>void;url:string;tr:Translate;range?:RangeMs;change:(value?:RangeMs)=>void;locked:boolean}){
 const {player,playing,duration,attach,position}=useTransport();
 const [speed,setSpeed]=useState(1);
 const [volume,setVolume]=useState(1);
 const [muted,mute]=useState(false);
 const [head,setHead]=useState(0);
 const limit=useRef<number|undefined>(undefined);
 const ms=Math.round(duration*1000);
 const stage=useRef<HTMLDivElement>(null);
 const film=useRef<HTMLDivElement>(null);
 const [start,end]=range??[0,ms];
 const [problem,setProblem]=useState('');
 const pending=useRef<AbortController|null>(null);
 function cancel(){
  pending.current?.abort();pending.current=null;limit.current=undefined;
 }
 function playFrom(from?:number,to?:number){
  if(!player)return;
  cancel();setProblem('');
  const request=new AbortController();
  pending.current=request;
  const {signal}=request;
  const fail=(reason:string)=>{
   if(signal.aborted)return;
   cancel();player.pause();
   setProblem(tr('Playback failed. Try again. ','播放失败，请重试。')+reason);
  };
  const timer=setTimeout(()=>fail(tr('Video did not start.','视频未能启动。')),10000);
  signal.addEventListener('abort',()=>clearTimeout(timer),{once:true});
  player.addEventListener('error',()=>fail(player.error?.message||'MediaError'),{signal});
  const startPlaying=()=>{
   if(signal.aborted||player.seeking)return;
   player.removeEventListener('seeked',startPlaying);
   limit.current=to;
   player.play().then(()=>clearTimeout(timer),e=>fail(String(e)));
  };
  try{
   if(from!==undefined){
    player.pause();
    player.currentTime=from;
    setHead(from);
   }
   if(player.seeking)player.addEventListener('seeked',startPlaying,{signal});
   else startPlaying();
  }catch(e){fail(String(e))}
 }
 function toggle(){
  if(!player)return;
  if(player.paused)playFrom(player.ended||player.duration-player.currentTime<.2?0:undefined);
  else{cancel();player.pause()}
 }
 useEffect(()=>()=>cancel(),[player]);
 function seek(t:number){
  cancel();
  if(player){player.currentTime=Math.max(0,Math.min(ms,t))/1000;setHead(player.currentTime)}
 }
 useEffect(()=>{
  if(!player)return;
  let frame=0;
  function update(){
   if(!player)return;
   if(!player.seeking&&limit.current!==undefined&&player.currentTime>=limit.current){
    const stop=limit.current;cancel();player.pause();player.currentTime=Math.min(stop,player.duration);
   }
   setHead(player.currentTime);
  }
  const tick=()=>{update();if(!player.paused)frame=requestAnimationFrame(tick)};
  tick();player.addEventListener('seeked',update);
  return ()=>{cancelAnimationFrame(frame);player.removeEventListener('seeked',update)};
 },[player,playing,position]);
 function adjust(side:number,t:number){
  if(locked)return;
  const pair:RangeMs=[start,end];
  pair[side]=side?Math.min(ms,Math.max(start+1,t)):Math.max(0,Math.min(end-1,t));
  player?.pause();change(pair);seek(side?pair[side]-1:pair[side]);
 }
 const pct=(t:number)=>Math.min(100,t*100/(ms||1))+'%';
 function time(x:number){
  const box=film.current!.getBoundingClientRect();
  return Math.round(ms*(x-box.left)/box.width);
 }
 const reset=()=>{player?.pause();change([0,ms]);seek(0)};
 const labels=[tr('Start','开始'),tr('End','结束')];
 const sound=muted?tr('Unmute','取消静音'):tr('Mute','静音');
 return <>
  <div className="lt-screen" ref={stage}><video ref={attach} src={url} playsInline preload="auto"
    onLoadedMetadata={e=>{const el=e.currentTarget;if(initial>0&&initial<el.duration)el.currentTime=initial}}
    onPause={e=>savePosition(e.currentTarget.currentTime)}
    onSeeked={e=>{if(e.currentTarget.paused)savePosition(e.currentTarget.currentTime)}} aria-label={tr('Recorded video','录制视频')} onClick={toggle}/></div>
  <input type="range" className="live-video-seek" min={0} max={ms||1} step={1} disabled={!ms}
   style={{backgroundImage:'linear-gradient(to right,#086aca '+pct(head*1000)+',#becddd '+pct(head*1000)+')'}}
   aria-label={tr('Seek video','定位视频')} value={Math.min(ms,Math.round(head*1000))} onChange={e=>seek(+e.target.value)}/>
  <div className="lt-controls">
   <Button shape="circular" appearance="primary" aria-label={playing?tr('Pause','暂停'):tr('Play','播放')} icon={playing?<Pause20Filled/>:<Play20Filled/>}
    onClick={toggle}/>
   <output>{stamp(Math.round(head*1000)).slice(0,-4)} / {stamp(ms).slice(0,-4)}</output>
   <select aria-label={tr('Playback speed','播放速度')} value={speed} onChange={e=>{setSpeed(+e.target.value);if(player)player.playbackRate=+e.target.value}}>
    {[.5,.75,1,1.25,1.5,2].map(n=><option key={n} value={n}>{Number.isInteger(n)?n.toFixed(1):n}×</option>)}
   </select>
   <Button className="lt-right" appearance="subtle" icon={muted||!volume?<SpeakerMute20Regular/>:<Speaker220Regular/>} aria-label={sound}
    onClick={()=>{if(player)player.muted=!muted;mute(!muted)}}/>
   <input aria-label={tr('Volume','音量')} type="range" min={0} max={1} step={.01} value={muted?0:volume}
    onChange={e=>{if(player){player.volume=+e.target.value;player.muted=false}mute(false);setVolume(+e.target.value)}}/>
   <Button appearance="subtle" icon={<FullScreenMaximize20Regular/>} aria-label={tr('Fullscreen','全屏')} onClick={()=>void stage.current?.parentElement?.requestFullscreen()}/>
   <Button icon={<Cut20Regular/>} aria-pressed={!!range} disabled={!ms||locked} onClick={()=>{cancel();change(range?undefined:[0,ms])}}>{tr('Trim Video','裁剪视频')}</Button>
  </div>
  {problem&&<small role="alert">{problem}</small>}
  {range&&ms>0&&<>
   <div className="lt-film" ref={film} onPointerDown={e=>{player?.pause();seek(time(e.clientX))}}>
    <Film url={url} ms={ms}/>
    <div className="lt-keep" style={{left:pct(start),width:pct(end-start)}}/>
    <i style={{left:pct(head*1000)}}/>
    {[start,end].map((v,i)=><button key={i} type="button" role="slider" aria-label={labels[i]} aria-valuemin={i?start+1:0}
     aria-valuemax={i?ms:end-1} aria-valuenow={v} aria-valuetext={stamp(v)} disabled={locked}
     style={{left:pct(v),transform:i?'translateX(-100%)':'none'}} className="lt-grip"
     onPointerDown={e=>{e.stopPropagation();e.currentTarget.setPointerCapture(e.pointerId);adjust(i,v)}}
     onPointerMove={e=>{if(e.currentTarget.hasPointerCapture(e.pointerId))adjust(i,time(e.clientX))}}
     onKeyDown={e=>{
      if(e.key==='ArrowRight'||e.key==='ArrowLeft'){
       e.preventDefault();adjust(i,v+(e.key==='ArrowRight'?1:-1)*(e.shiftKey?100:1))
      }
     }}>Ⅱ</button>)}
   </div>
   <div className="lt-controls lt-timing">
    <Boundary locked={locked} value={start} label={labels[0]} min={0} max={end-1} change={n=>adjust(0,n)}/>
    <Boundary locked={locked} value={end} label={labels[1]} min={start+1} max={ms} change={n=>adjust(1,n)}/>
    <output>{tr('Duration','时长')} {stamp(end-start)}</output>
    <Button className="lt-right" disabled={locked} onClick={()=>playFrom(start/1000,end/1000)}>{tr('Preview Selection','预览选区')}</Button>
    <Button disabled={locked} onClick={reset}>{tr('Reset','重置')}</Button>
   </div>
  </>}
 </>;
}
