import {correspondingTime} from './dubTime';
import type {DubForecast} from '../projectClient';
import {technicalSpeech,speechRules} from './technicalSpeech';
import {identity,distinctTakes,candidateRows,selected} from './dubAlignment';
import {pauseKind,subtitlePaste,readScript,reconcile,reserved,pressure} from './narrationDraft';
import {VoiceCaptions} from './VoiceCaptions';
import {subtitleRows} from './subtitlePages';
import {useEffect,useMemo,useRef,useState} from 'react';
import {Button} from '@fluentui/react-components';
import {ArrowUpload20Regular,ArrowDownload20Regular,Play20Filled,SoundWaveCircle24Regular} from '@fluentui/react-icons';
import {fileDocument} from '../fileDocuments';
import {type Session,type Line,type Take,empty,uuid} from './voiceOverScript';
import {useSavedVoices} from './VoiceProfiles';
import {useProject} from '../project';
import {pickScript,projectCall,exportAction,type VideoInfo} from '../projectClient';
import {projectMessage} from '../projectMessages';
import {type Translate} from '../ui';
import {useProduction,useProductionDraft} from './ProductionJobs';
import {pending} from './FileProductionComponents';
import {useFileTextModel} from './FileTextModels';
import {selectionFor} from './WorkflowAI';
import {VideoPlayer,useVideoValue,clock} from './VideoPlayer';
import './voice-over.css';

type Props={project:string;visible:boolean;tr:Translate};
export function VoiceOver(props:Props){
 const {native}=useProject();
 const id=native.selected?.id??'empty';
 return <Studio key={props.project+'.'+id} {...props}/>
}

function Studio({project,visible,tr}:Props){
 const {native}=useProject();
 const asset=native.selected;
 const id=asset?.availability==='ready'?asset.id:undefined;
 const key=project+'.'+(id??'empty');
 const [data,show]=useState<Session>(empty);
 const latest=useRef(data);
 const [ready,setReady]=useState(false);
 const [error,fail]=useState('');
 const [info,setInfo]=useState<VideoInfo>();
 const end=Math.round((info?.video_end??0)*1000);
 const [time,onTime]=useState(0);
 const v=useRef<HTMLVideoElement>(null);
 const [font,setFont]=useVideoValue(project,'size',21);
 const [color,setColor]=useVideoValue(project,'ink','#000000');
 const [bg,setBg]=useVideoValue(project,'paper','#ffffff');

 const [importing,setImporting]=useState(false);
 const importingNow=useRef(false);
 const [working,setWorking]=useState(false);
 const file=useRef<HTMLInputElement>(null);
 const access=useProduction(visible,'video','video');
 const jobs=access.tracked.filter(x=>id&&x.task.requested_identity?.parameters.source_video_asset===id);
 const job=jobs.find(j=>pending(j.task));
 const loading=useProductionDraft(visible&&!job,jobs,true);
 const available=!!id&&!!end&&ready&&!importing&&!working&&!native.busy&&!job&&!loading;
 const {rows}=data;
 const frames=Math.round((info?.video_end??0)*48000);
 const input=useRef<HTMLTextAreaElement>(null);
 const [draft,setDraft]=useState('');
 const [notice,notify]=useState('');
 const [generated,playResult]=useState(false);
 const [editorDirty,dirty]=useState(false);
 const message=(e:unknown)=>fail(e instanceof Error?e.message:projectMessage(tr,e));
 const chinese=tr('en','zh')==='zh';
 const busy=!!job||loading||importing||working||!!native.busy||!ready;
 useEffect(()=>{
  let alive=true;cancel.current=false;
  void fileDocument<Session>(key).then(saved=>{
   const s=saved??empty();
   if(!alive)return;
   latest.current=s;show(s);setReady(true);
   setDraft(s.draft??s.editorText??s.rows.map(r=>r.text).join('\n\n'));dirty(s.draft!==undefined);
   playResult(!!s.finalVoice&&!!s.mix);
  }).catch(message);
  if(id)void projectCall('video_info',{project,asset:id}).then(setInfo,message);
  return ()=>{alive=false;cancel.current=true};
 },[]);
 const tts=useFileTextModel('audio');
 const {voices}=useSavedVoices(true,visible);
 const [options,setOptions]=useState<{voices:string[];languages:Record<string,string[]>}>();
 useEffect(()=>{void projectCall('dub_options',{project}).then(setOptions,message)},[project]);
 const engines=tts.models.filter(m=>options?.languages[m.engine_id]&&m.installed&&m.ready&&m.package_selectable!==false&&tts.engines.some(e=>e.id===m.engine_id&&e.execution!=='cloud_api'&&e.execution!=='custom_endpoint'));
 const [engine,chooseEngine]=useVideoValue(key,'engine','');
 const [choice,setChoice]=useVideoValue(key,'voice','');
 const modelRow=engine?engines.find(m=>m.id===engine):engines.find(m=>m.engine_id==='kokoro-82m')??engines[0];
 const standard=modelRow?.engine_id==='kokoro-82m';
 const detected=/[\u3400-\u9fff]/.test(draft)?'zh':'en';
 const choices=standard?(options?.voices??[]).map(id=>({id,name:id.slice(3,4).toUpperCase()+id.slice(4)+' · '+(id.startsWith('z')?'zh':'en')})):voices.filter(v=>v.reference_ready);
 const voice=choices.find(c=>c.id===(choice|| (standard?'am_michael':'')));
 const language=standard?(voice?.id.startsWith('z')?'zh':'en'):detected;
 const selection=selectionFor(tts.engines.find(e=>e.id===modelRow?.engine_id),modelRow,standard?'tts':'voice_cloning');
 const profile=standard?undefined:voice?.id;
 const [reference,setReference]=useState<{profile:string;hash:string}>();
 useEffect(()=>{
  if(!profile||!visible)return;
  let live=true;
  void projectCall('dub_options',{project,profile}).then(o=>{
   if(live&&o.reference)setReference({profile,hash:o.reference});
  },message);
  return ()=>{live=false}
 },[profile,visible,project]);
 const hash=profile&&reference?.profile===profile?reference.hash:undefined;
 const signature=JSON.stringify([selection,voice?.id,language,...(profile?[hash]:[])]);
 const [unplayable,setUnplayable]=useState<string>();
 const result=!!id&&!!data.mix&&data.mix!==unplayable&&!data.diagnostic&&!!voice&&!!selection&&data.finalVoice===signature&&!editorDirty;
 const mix=result&&generated;
 const captions=useMemo(()=>subtitleRows(data,editorDirty&&end?reconcile(draft,rows,end):rows,mix,result),
  [data,rows,editorDirty,draft,end,mix,result]);
 const save=async(change:Partial<Session>)=>{
  const s={...latest.current,...change};
  latest.current=s;show(s);await fileDocument(key,s);
 };
 const invalidate=()=>{playResult(false);notify('');fail('')};
 const plainReplacement=useRef(false);
 function paste(event:React.ClipboardEvent<HTMLTextAreaElement>){
  const el=event.currentTarget;
  const raw=event.clipboardData.getData('text/plain');
  const whole=el.selectionStart===0&&el.selectionEnd===el.value.length;
  try{
   const imported=subtitlePaste(raw,end);
   if(!imported){
    plainReplacement.current=whole&&!!raw;
    return;
   }
   event.preventDefault();
   if(whole)void acceptScript(raw,imported).catch(message);
   else{
    const value=imported.map(r=>r.text).join('\n\n');
    el.setRangeText(value,el.selectionStart,el.selectionEnd,'end');
    edit(el.value);
   }
  }catch(e){event.preventDefault();message(e)}
 }
 function edit(value:string){
  invalidate();setDraft(value);dirty(true);
  if(plainReplacement.current){
   plainReplacement.current=false;
   void save({draft:value,rows:[],undo:[...data.undo,rows]}).catch(message);
  }else void save({draft:value}).catch(message);
 }
 async function load(f:File){
  if(!/\.(srt|txt|vtt|json)$/i.test(f.name))throw Error(tr('Choose TXT, SRT, VTT or JSON','请选择 TXT 或 SRT'));
  const bytes=new Uint8Array(await f.arrayBuffer());
  const raw=new TextDecoder(bytes[0]===255&&bytes[1]===254?'utf-16le':bytes[0]===254&&bytes[1]===255?'utf-16be':'utf-8',{fatal:true}).decode(bytes);
  const lines=readScript(raw,/\.(srt|vtt|json)$/i.test(f.name),end);
  await acceptScript(raw,lines);
 }
 async function acceptScript(raw:string,lines:Line[]){
  const editorText=lines.every(r=>r.estimated)?raw.replace(/^\uFEFF/,'').replace(/\r\n?/g,'\n'):lines.map(r=>r.text).join('\n\n');
  if(importingNow.current||working)return;
  importingNow.current=true;
  setImporting(true);
  try{
   const previous=latest.current;
   await fileDocument(key+'.archive.'+previous.revision,previous);
   invalidate();setDraft(editorText);dirty(false);
   await save({revision:uuid(),takes:[],mix:undefined,wav:undefined,placements:undefined,warp:undefined,holds:undefined,editorText,original:lines,rows:lines,imports:[...previous.imports,raw],draft:undefined,finalVoice:undefined,undo:[...previous.undo,previous.rows]});
  }finally{
   importingNow.current=false;
   setImporting(false);
  }
 }
 const [progress,report]=useState('');
 const [seconds,elapsedSeconds]=useState(0);
 useEffect(()=>{
  if(!working)return;
  const start=performance.now();elapsedSeconds(0);
  const timer=setInterval(()=>elapsedSeconds((performance.now()-start)/1000),500);
  return ()=>clearInterval(timer)
 },[working]);
 const cancel=useRef(false);
 async function generate(){
  if(importingNow.current||!id||!available||!voice||!selection||!modelRow)return;
  setWorking(true);cancel.current=false;fail('');notify('');v.current?.pause();report(tr('Preparing','准备中'));
  const start=performance.now();
  const revision=uuid();
  const check=()=>{if(cancel.current)throw Error(tr('Cancelled','已取消'))};
  try{
   if(profile&&(!hash||(await projectCall('dub_options',{project,profile})).reference!==hash))throw Error(tr('Re-select the voice profile.','请重新选择声音档案。'));
   if(standard&&language!==detected||!options?.languages[modelRow.engine_id].includes(language))throw Error(tr('Select a voice compatible with the script language.','请选择与脚本语言匹配的声音。'));
   if(native.dirty&&!await native.save())throw Error(tr('Could not save project','无法保存项目'));
   const lines=(editorDirty?reconcile(draft,rows,end):rows).map(r=>{
    const input=(!r.speechRule&&r.spoken)||r.text;
    const spoken=technicalSpeech(input,language,modelRow.engine_id);
    return {...r,spoken,speechRule:speechRules};
   });
   if(!lines.length||lines.length>5000||lines.some(r=>!r.text.trim()||Math.max(r.text.length,r.spoken.length)>1500))throw Error(tr('Check blank or oversized paragraphs (1,500 characters per cue).','检查空白或过长段落（每段最多 1500 字符）。'));
   const text=(r:Line)=>r.spoken||r.text;
   const takes=distinctTakes(data.takes,uuid);
   const cache=(r:Line)=>takes.filter(t=>t.voice===signature&&!t.review&&!t.removed&&!t.pending&&t.text===r.text&&t.spoken===text(r)&&t.tempo===1&&t.samples>0);
   const aliases:Take[]=[];
   const restored=lines.map(r=>{
    const options=cache(r);
    let t=options.find(t=>t.line===r.id&&identity(t)===r.selected)??options.find(t=>t.line===r.id&&!t.locked&&!t.placed);
    if(!t){
     const same=options.find(x=>!x.locked&&!x.placed&&!x.lead&&!x.tail);
     if(same){t={...same,uid:uuid(),line:r.id,offset:0,auto:0};aliases.push(t)}
    }
    const old=selected(data,r);
    if(old?.locked&&!t)throw Error(tr('Locked speech differs from script or voice','已锁定的语音与脚本或声音不匹配'));
    return {...r,selected:t?identity(t):undefined};
   });
   // Archive the old selection and placements before advancing the active version.
   if(data.mix||data.takes.length)await fileDocument(key+'.archive.'+data.revision,data);
   check();
   await save({editorText:draft,original:rows.length?data.original:lines,rows:restored,takes:[...takes,...aliases],revision,draft:undefined,finalVoice:undefined,undo:editorDirty?[...data.undo,rows]:data.undo});
   dirty(false);
   const missing=restored.filter(r=>!r.selected);
   const keyBytes=await crypto.subtle.digest('SHA-256',new TextEncoder().encode(JSON.stringify([signature,speechRules])));
   const voiceKey=Array.from(new Uint8Array(keyBytes),b=>b.toString(16).padStart(2,'0')).join('');
   let forecast:DubForecast|undefined;
   try{
    const lengths=new Map([...takes,...aliases].map(t=>[identity(t),t.samples]));
    const prediction=await projectCall('dub_align',{project,payload:{total:frames,protected:data.protected??[],voice_key:voiceKey,
     windows:restored.map(r=>({start:r.start*48,end:r.end*48,text:r.text,spoken:text(r),estimated:!!r.estimated,known:r.selected?lengths.get(r.selected):0}))}});
    if(!Array.isArray(prediction))forecast=prediction.forecast;
   }catch{/* Optional priors never block measured scheduling. */}
   if(standard)Object.assign(selection.parameters,language==='zh'?{mandarin_voice:voice.id}:{standard_voice:voice.id});
  const run=async(lines:Line[],rate:number)=>{
   if(cancel.current)throw Error(tr('Cancelled','已取消'));
   const task=await projectCall('production_job',{project,payload:{request_id:uuid(),operation:'video_tool',tool:'dub',video_workflow:true,
    asset_id:id,language,selection,voice_id:standard?undefined:voice.id,dub_key:voiceKey,dub_display:lines.map(r=>r.text),dub_lines:lines.map(text),dub_rate:rate}});
   access.remember(task);
   for(;;){
    if(cancel.current){await projectCall('cancel_task',{task:task.id});throw Error(tr('Cancelled','已取消'))}
    const h=await projectCall('task_history',{task:task.id,offset:0});
    check();
    if(!pending(h.task)){
     if(h.task.state!=='completed')throw Error(h.task.error_code||tr('Local synthesis failed','本地合成失败'));
     const outputs=h.runs.at(-1)?.outputs;
     return Promise.all(lines.map(async(r,i)=>{
      const asset=outputs?.[i]?.asset_id;if(!asset)throw Error('Missing WAV');
      const {samples}=await projectCall('dub_peaks',{project,asset,start:0,span:0});
      if(!samples)throw Error('Empty WAV');
      return {asset,uid:uuid(),line:r.id,text:r.text,spoken:text(r),speechRule:speechRules,name:'AI · '+voice.name+' · '+rate+'%',samples,voice:signature,offset:0,lead:0,tail:0,tempo:1,rate,auto:0} as Take;
     }))
    }
    await new Promise(resolve=>setTimeout(resolve,400));
   }
  };
   const synth=async(queue:Line[],rate:number)=>{
    for(let i=0;i<queue.length;i+=6){
     check();
     const batch=queue.slice(i,i+6);
     const done=queue.length===missing.length?lines.length-queue.length+i:i;
     const count=queue.length===missing.length?lines.length:queue.length;
     report(tr('Speech','语音')+' '+done+'/'+count+' · '+Math.floor(80*done/count)+'%'+(i?' ~'+clock((performance.now()-start)*(queue.length-i)/i/1000):''));
     const fresh=await run(batch,rate);
     const now=latest.current;
     await save({takes:[...now.takes,...fresh],rows:now.rows.map(r=>{
      const t=fresh.find(t=>t.line===r.id);return t?{...r,selected:identity(t)}:r
     })});
    }
   };
   await synth(missing,standard?(forecast?.speed??100):100);
   // Preserve old placements when feasible. Ambiguous pre-lock offsets are
   // advisory on a second attempt. Never change the archived takes or SRT.
   let releaseLegacy=false,shorten=1,slowdown=true;
   async function align(tempo=1,allow_holds=false){
    check();report(tr('Synchronizing','同步')+' · 85%');
    const s=latest.current;
    const groups=candidateRows(s,true,releaseLegacy);
    if(groups.length!==lines.length)throw Error(tr('Missing speech','缺少语音'));
    const plan=await projectCall('dub_align',{project,payload:{adaptive:true,allow_holds,shorten,slowdown,reserve:forecast?.portions,video:id,tempo,total:frames,rows:groups.map((g,i)=>({...g.request,text:g.r.text,estimated:!!g.r.estimated,pause:pauseKind(g.r,groups[i+1]?.r)})),protected:s.protected??[]}});
    check();
    if(!Array.isArray(plan))throw Error('Invalid synchronization result');
    return {groups,plan,tempo}
   }
   let fallback=false;
   for(;;){
   let fit=await align();
   if(!fit.plan.length&&fit.groups.some(g=>g.legacy)){
    releaseLegacy=true;
    fit=await align();
   }
   if(!fit.plan.length&&!fallback){
    const excess=fit.groups.reduce((sum,g)=>sum+g.list[0].samples,0)/Math.max(1,frames-reserved(data.protected??[]));
    if(excess>1&&excess<=1.025&&fit.groups.every(g=>(g.list[0].rate??100)<=110))fit=await align(1.03);
    if(!fit.plan.length){
     try{
      fit=await align(1,true);
      if(!fit.plan.length&&excess>1.06&&excess<=1.1&&fit.groups.every(g=>(g.list[0].rate??100)<=110))
       fit=await align(1.04,true);
     }catch{check()}
    }
   }
   if(!fit.plan.length){
    let cursor=0;
    for(const g of fit.groups){
     const at=g.request.fixed;
     if(at===null)continue;
     const length=g.list[0].samples-48*(g.list[0].lead+g.list[0].tail);
     if(at<cursor||at+length>frames)
      throw Error(tr('Incompatible locked positions. Original takes retained.','锁定位置冲突。已保留原音频。'));
     cursor=at+length;
    }
   }
   const budget=Math.max(1,frames-reserved(data.protected??[]));
   const duration=()=>fit.groups.reduce((n,g)=>n+g.list[0].samples,0);
   if(!fit.plan.length&&standard){
    let speed=Math.min(115,Math.max(103,Math.ceil(duration()/budget*101)));
    while(!fit.plan.length){
     const shortages=pressure(fit.groups,frames,data.protected??[]);
     const constrained=new Set(shortages.flatMap(g=>g.indices));
     const affected=fit.groups.filter((g,i)=>(!constrained.size||constrained.has(i))&&!g.pinned&&!g.r.chosen&&(g.list[0].rate??100)<speed&&(constrained.size>0||g.list[0].samples>(g.r.end-g.r.start)*48));
     if(!affected.length)break;
     const prev=duration();
     await synth(affected.map(g=>g.r),speed);
     fit=await align();
     if(speed===115||duration()>=prev-48)break;
     speed=Math.min(115,speed+Math.max(2,Math.ceil(speed*(duration()/budget-1))));
    }
   }
   if(!fit.plan.length){
    const limit=Math.min(1.15,...fit.groups.map(g=>120/(g.list[0].rate??100)));
    let tempo=Math.min(limit,Math.max(1.02,Math.ceil(duration()/budget*101)/100));
    while(tempo>1){
     fit=await align(tempo);
     if(fit.plan.length||tempo>=limit)break;
     tempo=Math.min(limit,tempo+.025);
    }
   }
   const {groups,plan,tempo}=fit;
   if(!plan.length){
    const region=pressure(groups,frames,data.protected??[])[0];
    if(region){
     const ranked=region.indices.map(i=>groups[i]).sort((a,b)=>b.list[0].samples-a.list[0].samples);
     const culprit=ranked[0].r;
     const pos=draft.indexOf(culprit.text);
     if(pos>=0)requestAnimationFrame(()=>{input.current?.focus();input.current?.setSelectionRange(pos,pos+culprit.text.length)});
     const deficit=Math.max(0,region.used/tempo-region.space)/48000;
     if(deficit>.01)throw Error(tr('Shorten this section by about ','请将本段缩短约 ')+deficit.toFixed(2)+' s');
    }
    throw Error(tr('Speech cannot fit the protected interval. Check the script timing.','受保护区间内无法放入语音。请检查脚本时间。'));
   }
   const narration=plan.map((p,i)=>{
    const {list,r,pinned}=groups[i],t=list[p.choice];
    if(!t||p.end<=p.start||p.start<(plan[i-1]?.end??0))throw Error('Invalid schedule');
    return {asset:t.asset,subtitle:r.text,start:r.start,end:r.end,adaptive:true,ai_start:p.start,offset:0,lead:p.lead??t.lead,tail:p.tail??t.tail,tempo:pinned?1:(p.tempo??tempo),expected_frames:p.end-p.start}
   });
   const holds=plan[0].holds??[];
   const warp=plan[0].warp??[];
   const total=warp.at(-1)?.[1]??frames+holds.reduce((sum,h)=>sum+h[1],0);
   const diagnostics={forecast,original:frames,total,holds,analysis:plan[0].analysis,pacing:plan[0].pacing,decisions:plan[0].decisions,raw:groups.map((g,i)=>g.list[plan[i].choice].samples),candidates:plan[0].candidates??0,
    strategy:warp.length?'audio-driven':holds.length?'static':fallback?'audio-fallback':tempo>1?'tempo':'schedule',
    measured:narration.map(c=>c.expected_frames),rates:groups.map((g,i)=>g.list[plan[i].choice].rate??100),tempo,
    silence:[...plan.map((p,i)=>p.start-(plan[i-1]?.end??0)),total-plan[plan.length-1].end],conflicts:0};
   await save({placements:narration,holds,warp,diagnostics});
   check();report(tr('Assembling','合成')+' · 95%');
   const task=await projectCall('production_job',{project,payload:{request_id:uuid(),asset_id:id,video_workflow:true,operation:'video_tool',tool:'voiceover',mix_revision:revision,take_ids:plan.map((p,i)=>identity(groups[i].list[p.choice])),dub_holds:holds,dub_warp:warp,narration,volume:.85}});
   access.remember(task);
   for(;;){
    if(cancel.current){await projectCall('cancel_task',{task:task.id});check()}
    const h=await projectCall('task_history',{task:task.id,offset:0});
    check();
    if(!pending(h.task)){
     const out=h.runs.at(-1)?.outputs;
     if(h.task.state==='failed'&&warp.length&&shorten){shorten=0;break}
     if(h.task.state==='failed'&&slowdown&&narration.some(c=>c.tempo<1)){
      slowdown=false;break
     }
     if(h.task.state!=='completed'&&h.task.state!=='cancelled'&&holds.length&&!fallback){
      fallback=true;
      break
     }
     if(h.task.state!=='completed'||!out?.[0]?.asset_id)throw Error(h.task.error_code||tr('Video assembly failed','视频生成失败'));
     await save({diagnostics:{...diagnostics,elapsedMs:performance.now()-start},mix:out[0].asset_id,wav:out[1]?.asset_id??undefined,finalVoice:signature,diagnostic:false});
     check();playResult(true);
     notify(releaseLegacy?tr('Video ready · previous offsets archived','视频已生成 · 已保存原偏移量'):tr('Video ready','视频已生成'));return
    }
    await new Promise(resolve=>setTimeout(resolve,500));
   }
   }
  }catch(e){
   const attempted=latest.current;
   if(result && attempted.revision===revision && !attempted.finalVoice){
    // Keep the last playable cut and preserve any new takes from this attempt.
    try{
     await fileDocument(key+'.archive.'+revision,attempted);
     if(latest.current===attempted)await save({...data,takes:attempted.takes});
    }catch(writeError){message(writeError);return}
   }
   message(e);
  }finally{setWorking(false);report('')}
 }
 const base=asset?.name.replace(/\.[^.]+$/,'')??'Video';
 async function download(){
  if(!result)return;
  try{
   const out=await exportAction({kind:'save_video',name:base+'_narrated.mp4',asset:data.mix!,project,chinese});
   if(out.file||out.directory)await save({exports:[...data.exports,new Date().toISOString()+' · mp4']});
  }catch(e){message(e)}
 }

 const settings=<>
  <label>{tr('Font size','字号')}<input type="number" value={font} min={12} max={40} onChange={e=>setFont(Math.max(12,Math.min(40,+e.target.value)))}/></label>
  <label>{tr('Text color','文字颜色')}<input type="color" value={color} onChange={e=>setColor(e.target.value)}/></label>
  <label>{tr('Background','背景')}<input type="color" value={bg} onChange={e=>setBg(e.target.value)}/></label>
 </>;
 const title=tr('Voice-over Studio','配音工作室');
 const importLabel=tr('Import Script','导入脚本');
 return <div className="vo">
  <div className="lv-grid">
   <VideoPlayer {...{project,asset,tr,visible,time,onTime}} player={v} video={mix?data.mix:id}
     inputs={native.active!.media.filter(a=>a.mime.startsWith('video/')&&a.ownership==='linked')}
     choose={val=>native.setSetting('active_asset_id',val)} locked={busy} load={token=>void native.mediaAction('linked',undefined,'video',token)} rows={[]}
     narrator={{hasScript:captions.length>0,versions:{mapTime:t=>correspondingTime(t,mix,data.holds,data.warp),generated:mix,available:result,select:playResult,unavailable:()=>{setUnplayable(data.mix);fail(tr('Generated video unavailable. Check the saved media.','生成视频不可用，请检查已保存的媒体。'))}},controls:null,settings,prompt:<VoiceCaptions key={mix?data.mix:id} player={v} rows={captions} {...{font,color,bg,visible}}/>}}/>
   <section className="lv-card vo-right">
    <header><strong><SoundWaveCircle24Regular/>{title}</strong>
     <input type="file" hidden ref={file} accept=".txt,.srt,.vtt,.json" onChange={e=>{
      const f=e.target.files?.[0];e.target.value='';
      if(f)void load(f).catch(message)
     }}/>
     <Button icon={<ArrowUpload20Regular/>} disabled={!available} onClick={()=>{if(native.desktop)void pickScript(false).then(f=>f?load(f):undefined).catch(message);else file.current?.click()}}>{importLabel}</Button>
    </header>
    <textarea aria-label={tr('Script','脚本')} disabled={!available} ref={input} onPaste={paste} value={draft} onChange={e=>edit(e.target.value)}/>
    {(error||notice||rows.some(r=>r.estimated)||editorDirty)&&<small role={error?'alert':'status'}>{error||notice||tr('Estimated timing','估算时间')}</small>}
    <div className="vo-pair">
     <label>{tr('TTS model','语音模型')}<select disabled={busy} value={modelRow?.id??''} onChange={e=>{invalidate();chooseEngine(e.target.value);setChoice('')}}>
      {!modelRow&&<option value="">{tr('Select model','选择模型')}</option>}
      {engines.map(m=><option key={m.id} value={m.id}>{m.id}</option>)}</select></label>
     <label>{tr('Voice / Profile','声音 / 档案')}<select disabled={busy} value={voice?.id??''} onChange={e=>{invalidate();setChoice(e.target.value)}}>
      {!voice&&<option value="">{tr('Select voice','选择声音')}</option>}
      {choices.map(c=><option key={c.id} value={c.id}>{c.name}</option>)}</select></label>
    </div>
    <footer className="vo-pair">
     <Button appearance="primary" icon={working?undefined:<Play20Filled/>} disabled={!working&&(!available||!draft.trim()||!!profile&&!hash||!voice||!selection)}
      onClick={()=>{if(working)cancel.current=true;else void generate()}}>
      {working?progress+' · '+clock(seconds)+' · '+tr('Cancel','取消'):tr('Generate Video','生成视频')}</Button>
     <Button icon={<ArrowDownload20Regular/>} disabled={busy||!result} onClick={()=>void download()}>{tr('Save Video','保存视频')}</Button>
    </footer>
   </section>
  </div>
 </div>
}
