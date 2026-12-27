import { useEffect,useRef,useState,type RefObject } from 'react';
import {Button,Menu,MenuTrigger,MenuPopover,MenuList,MenuItem,Popover,PopoverTrigger,PopoverSurface} from '@fluentui/react-components';
import {Video24Regular,FolderOpen20Regular,ChevronDown16Regular,Play20Filled,Pause20Filled,FullScreenMaximize20Regular,Speaker220Regular,SpeakerMute20Regular} from '@fluentui/react-icons';
import {projectCall,mediaUrl,pickScript,type Asset,type Segment} from '../projectClient';
import {readCues,timeInMilliseconds} from '../timedText';
import type {Translate} from '../ui';

export function useVideoValue<T>(scope:string,name:string,initial:T){
  const key='voxora.player.1.'+scope+'.'+name;
  const [value,update]=useState<T>(()=>{try{return JSON.parse(localStorage.getItem(key)??'null')??initial}catch{return initial}});
  return [value,(next:T)=>{update(next);try{localStorage.setItem(key,JSON.stringify(next))}catch{/* session state remains available */}}] as const;
}
export function clock(seconds:number){
  const n=Math.max(0,Math.floor(seconds)||0);
  return [ ...(n>=3600?[Math.floor(n/3600)]:[]),Math.floor(n/60)%60,n%60].map(x=>String(x).padStart(2,'0')).join(':');
}
type Caption={start_ms?:number|null;end_ms?:number|null;text:string};
type Track={name:string;rows:Caption[]};
function page(text:string,ratio:number,width:number,size:number){
  const ctx=document.createElement('canvas').getContext('2d');
  if(!ctx||!width)return text;
  ctx.font=size+'px Segoe UI';
  const lines:string[]=[];
  let current='';
  for(const token of text.split(/(\s+)/u)){
    if(ctx.measureText(current+token).width>width && current.trim()){lines.push(current.trim());current=''}
    for(const c of token){
      if(ctx.measureText(current+c).width>width && current){lines.push(current.trim());current=''}
      current+=c;
    }
  }
  if(current.trim())lines.push(current.trim());
  const i=Math.floor(ratio*Math.ceil(lines.length/2))*2;
  return lines.slice(i,i+2).join('\n');
}

export function VideoPlayer({tr,project,asset,inputs,video,choose,load,locked,visible,rows,time,onTime,player,narrator}:{
 narrator?:{hasScript:boolean;versions?:{mapTime?:(seconds:number)=>number;available:boolean;generated:boolean;select:(value:boolean)=>void;unavailable:()=>void};controls:React.ReactNode;prompt:React.ReactNode;settings:React.ReactNode};
 tr:Translate; project:string; asset?:Asset; inputs:Asset[]; video?:string; choose:(id:string|null)=>void; load:(token?:number)=>void;
 locked:boolean; visible:boolean; rows:Segment[]; time:number; onTime:(value:number)=>void; player:RefObject<HTMLVideoElement|null>;
}){
 const versions=narrator?.versions;
 const pending=useRef<{at:number;resume:boolean}|null>(null);
 function compare(next:boolean){
  const v=player.current;
  if(!versions?.available||versions.generated===next||!v)return;
  pending.current??={at:versions.mapTime?.(v.currentTime)??v.currentTime,resume:!v.paused&&!v.ended};
  v.pause();
  setPlaying(false);
  versions.select(next);
 }
 const scope=project+'.'+(asset?.id??'empty');
 const root=useRef<HTMLElement>(null);
 const [speed,setSpeed]=useVideoValue(scope,'rate',1);
 const [volume,setVolume]=useVideoValue(scope,'volume',1);
 const [mute,setMute]=useVideoValue(scope,'mute',false);
 const [cc,setCC]=useVideoValue(scope,'cc',!!narrator);
 const [tracks,setTracks]=useVideoValue<Track[]>(scope,'tracks',[]);
 const [selection,setTrack]=useVideoValue(scope,'track',-1);
 const [detected,setDetected]=useState<{video:string;items:Track[]}>();
 useEffect(()=>{
   if(!video)return;
   let current=true;
   void projectCall('video_tracks',{project,asset:video}).then(files=>{
     if(!current)return;
     const items=files.flatMap(({name,text})=>{
       try{
         const cues=readCues(text,false);
         return cues?.length?[{name,rows:cues.map(c=>({start_ms:timeInMilliseconds(c.start),end_ms:timeInMilliseconds(c.end),text:c.text}))}]:[];
       }catch{return []}
     });
     setDetected({video,items});
   }).catch(()=>{if(current)setDetected(undefined)});
   return ()=>{current=false};
 },[project,video]);
 const available=detected&&detected.video===video?[...tracks,...detected.items]:tracks;
 const track=selection>=0&&selection<=available.length?selection:
   (!rows.length&&!narrator?.hasScript&&available.length>tracks.length?tracks.length+1:0);
 const [size,setSize]=useVideoValue(scope,'size',18);
 const [ink,setInk]=useVideoValue(scope,'ink','#000000');
 const [paper,setPaper]=useVideoValue(scope,'paper','#ffffff');
 const [playing,setPlaying]=useState(false);
 const [duration,setDuration]=useState(0);
 const [width,setWidth]=useState(0);
 const [issue,setIssue]=useState('');
 const [full,setFull]=useState(false);
 const key='voxora.position.'+scope+'.'+video;
 const caption=(available[track-1]?.rows??rows).find(r=>r.start_ms!=null&&r.end_ms!=null&&r.start_ms<=time*1000&&r.end_ms>time*1000);
 const text=caption?page(caption.text,(time*1000-caption.start_ms!)/(caption.end_ms!-caption.start_ms!),width-64,size):'';
 useEffect(()=>{
   if(!playing || !visible)return;
   const timer=setInterval(()=>{if(player.current)onTime(player.current.currentTime)},60);
   return ()=>clearInterval(timer);
 },[playing,visible,onTime,player]);
 const toggle=()=>{const v=player.current;if(v)v.paused?void v.play().catch(()=>setIssue(tr('Playback unavailable','无法播放'))):v.pause()};
 const fullscreen=()=>document.fullscreenElement?document.exitFullscreen():root.current?.requestFullscreen();
 function sync(v:HTMLVideoElement){onTime(v.currentTime);try{localStorage.setItem(key,String(v.currentTime))}catch{/* transient */}}
 useEffect(()=>{
   const el=root.current!;
   const resize=new ResizeObserver(()=>setWidth(el.clientWidth));resize.observe(el);
   const changed=()=>setFull(document.fullscreenElement===el);
   document.addEventListener('fullscreenchange',changed);
   return ()=>{resize.disconnect();document.removeEventListener('fullscreenchange',changed)};
 },[]);
 useEffect(()=>{
   const v=player.current;
   if(!visible)v?.pause();
   return ()=>{if(v){if(v.readyState)sync(v);v.pause()}};
 },[visible,video]);
 useEffect(()=>{
   if(!visible)return;
   function handle(e:KeyboardEvent){
     if(e.ctrlKey||e.altKey||e.metaKey||(e.target as HTMLElement)?.closest('input,textarea,select,button,[role=combobox],[role=menu],[role=dialog],[contenteditable=true]'))return;
     const v=player.current;if(!v)return;
     switch(e.key.toLowerCase()){
       case ' ':toggle();break;
       case 'arrowleft':v.currentTime=Math.max(0,v.currentTime-5);break;
       case 'arrowright':v.currentTime+=5;break;
       case 'm':setMute(!mute);break;
       case 'f':void fullscreen();break;
       default:return;
     }
     e.preventDefault();
   }
   function drop(event:Event){
     const [token,x,y]=(event as CustomEvent<number[]>).detail;
     const rect=root.current!.getBoundingClientRect();
     if(!locked&&x/devicePixelRatio>=rect.left&&x/devicePixelRatio<=rect.right&&y/devicePixelRatio>=rect.top&&y/devicePixelRatio<=rect.bottom)load(token);
   }
   window.addEventListener('keydown',handle);window.addEventListener('voxora-video-drop',drop);
   return ()=>{window.removeEventListener('keydown',handle);window.removeEventListener('voxora-video-drop',drop)};
 });
 useEffect(()=>{const v=player.current;if(v){v.volume=volume;v.muted=mute;v.playbackRate=speed}},[volume,mute,speed,video]);
 async function read(file:File){
   try{
     const cues=readCues(await file.text(),false);
     if(!cues)throw Error();
     const next=[...tracks,{name:file.name,rows:cues.map(c=>({start_ms:timeInMilliseconds(c.start),end_ms:timeInMilliseconds(c.end),text:c.text}))}];
     setTracks(next);setTrack(next.length);setCC(true);setIssue('');
   }catch{setIssue(tr('Check SRT or VTT timing and encoding.','请检查字幕时间和编码。'))}
 }
 return <section className="lv-card lv-player" ref={root}>
  {!full&&<div className="lv-heading"><Video24Regular color="var(--colorBrandForeground1)"/>
   {versions?.generated?<span className="lv-name" title={asset?.name}>{asset?.name}</span>:
   <Menu><MenuTrigger disableButtonEnhancement><Button appearance="transparent" disabled={locked} className="lv-name" title={asset?.name}>
    <span>{asset?.name??tr('Select Video','选择视频')}</span><ChevronDown16Regular/></Button></MenuTrigger>
    <MenuPopover><MenuList>{inputs.map(item=><MenuItem key={item.id} onClick={()=>choose(item.id)}>{item.name}</MenuItem>)}
      <MenuItem disabled={!asset} onClick={()=>choose(null)}>{tr('Clear Video','清除视频')}</MenuItem></MenuList></MenuPopover>
   </Menu>}
   {versions&&<div className="vo-versions">
    <button type="button" aria-pressed={!versions.generated} onClick={()=>compare(false)}>{tr('Original Video','原始视频')}</button>
    <button type="button" disabled={!versions.available} aria-pressed={versions.generated} onClick={()=>compare(true)}>{tr('Generated Video','生成视频')}</button>
   </div>}
   {!versions?.generated&&<Button icon={<FolderOpen20Regular/>} disabled={locked} onClick={()=>load()}>{tr('Import Video','导入视频')}</Button>}</div>}
  <div className="lv-screen" onClick={e=>{e.currentTarget.focus();toggle()}} tabIndex={0}>
   {video?<video ref={player} key={video} src={mediaUrl(project,video)} preload="metadata" playsInline
    onLoadedMetadata={e=>{const v=e.currentTarget;setDuration(v.duration);v.playbackRate=speed;v.muted=mute;v.volume=volume;
     if(v!==player.current)return;
     const transfer=versions?.available?pending.current:null;
     pending.current=null;
     v.currentTime=Math.min(transfer?.at??(Number(localStorage.getItem(key))||0),v.duration);
     onTime(v.currentTime);setIssue('');
     if(versions)setPlaying(false);
     if(transfer?.resume&&visible)void v.play().catch(()=>{if(player.current===v)setPlaying(false)})}}
    onTimeUpdate={e=>sync(e.currentTarget)} onSeeked={e=>sync(e.currentTarget)} onPlay={()=>setPlaying(true)} onPause={()=>setPlaying(false)}
    onError={e=>{
      if(e.currentTarget!==player.current)return;
      pending.current=null;
      if(versions?.generated)versions.unavailable();
      else setIssue(tr('Check video availability and codec support.','请检查视频文件和解码器。'))
    }}/>:
    <div><Video24Regular/><p>{asset?tr('Video unavailable','视频不可用'):tr('Drop a video here or select Import Video','拖放视频或选择导入视频')}</p></div>}
  </div>
  {cc&&(!track&&narrator?narrator.prompt:<div className="lv-caption" style={{fontSize:size,color:ink,background:paper}}>{text}</div>)}
  <input className="lv-seek" type="range" aria-label={tr('Seek video','视频定位')} min={0} max={duration||1} step={.01} value={time}
    disabled={!duration} onChange={e=>{if(player.current){player.current.currentTime=+e.target.value;sync(player.current)}}}/>
  <div className="lv-controls">
   <Button shape="circular" appearance="primary" icon={playing?<Pause20Filled/>:<Play20Filled/>} aria-label={playing?tr('Pause','暂停'):tr('Play','播放')} disabled={!video} onClick={toggle}/>
   <span>{clock(time)} / {clock(duration)}</span>
   {narrator?.controls}
   <select aria-label={tr('Playback speed','播放速度')} value={speed} onChange={e=>setSpeed(+e.target.value)}>
    {[.5,.75,1,1.25,1.5,1.75,2].map(n=><option key={n} value={n}>{n===1?'1.0':n}×</option>)}</select>
   <Button appearance="subtle" icon={mute||!volume?<SpeakerMute20Regular/>:<Speaker220Regular/>} aria-label={tr('Mute','静音')} onClick={()=>setMute(!mute)}/>
   <input aria-label={tr('Volume','音量')} type="range" max="1" min="0" step=".01" value={volume} onChange={e=>{setVolume(+e.target.value);setMute(false)}}/>
   <Button size="small" appearance={cc?'primary':'subtle'} aria-pressed={cc} onClick={()=>setCC(!cc)}>CC</Button>
   <Popover inline><PopoverTrigger disableButtonEnhancement><Button appearance="subtle" aria-label={tr('Subtitle settings','字幕设置')} icon={<ChevronDown16Regular/>}/></PopoverTrigger>
    <PopoverSurface className="lv-settings">
      {narrator&&<><Button onClick={()=>setCC(!cc)}>{tr('Show / hide prompt','显示或隐藏提词')}</Button>{narrator.settings}</>}
      {(!narrator||available.length>0)&&<label>{tr('Track','字幕轨')} <select value={track} onChange={e=>setTrack(+e.target.value)}><option value={0}>{tr('Transcript','转录文本')}</option>
      {available.map((t,i)=><option key={i} value={i+1}>{t.name}</option>)}</select></label>}
      {!narrator&&<>{['SRT','VTT'].map(ext=><label key={ext}>{tr('Import','导入')} {ext}<input type="file" accept={'.'+ext.toLowerCase()} disabled={!video}
        onClick={e=>{if('__TAURI_INTERNALS__' in window){e.preventDefault();void pickScript(true).then(f=>f?read(f):undefined)
          .catch(()=>setIssue(tr('Check SRT or VTT timing and encoding.','请检查字幕时间和编码。')))}}}
        onChange={e=>{const f=e.target.files?.[0];e.target.value='';if(f)void read(f)}}/></label>)}
      <label>{tr('Font size','字号')} <select value={size} onChange={e=>setSize(+e.target.value)}>{[14,16,18,20,24,28].map(n=><option key={n}>{n}</option>)}</select></label>
      <label>{tr('Text color','文字颜色')} <input type="color" value={ink} onChange={e=>setInk(e.target.value)}/></label>
      <label>{tr('Background','背景')} <input type="color" value={paper} onChange={e=>setPaper(e.target.value)}/></label></>}
    </PopoverSurface>
   </Popover>
   <Button appearance="subtle" aria-label={tr('Full screen','全屏')} icon={<FullScreenMaximize20Regular/>} onClick={()=>void fullscreen()}/>
  </div>
  {issue&&<small role="alert">{issue}</small>}
 </section>
}
