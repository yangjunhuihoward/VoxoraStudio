import { useEffect, useState, useRef } from 'react';
import { Button } from '@fluentui/react-components';
import { useProject } from '../project';
import { exportAction, mediaUrl, projectCall, type ProductionRequest, type Transcript, type VideoInfo } from '../projectClient';
import { projectMessage } from '../projectMessages';
import { SelectField, type Translate } from '../ui';
import { WorkspaceTabs } from '../WorkspaceTabs';
import { languageChoices, modelLanguage } from '../LanguageSelection';
import { videoDocument, videoSubtitles } from '../videoWorkflow';
import { pending, TaskStatus, useProjectAudio } from './FileProductionComponents';
import { VideoPlayer, useVideoValue, clock } from './VideoPlayer';
import { sttSourceLabel, useFileTextModel } from './FileTextModels';
import { useProduction, useProductionDraft } from './ProductionJobs';
import { useSavedVoices } from './VoiceProfiles';
import { selectionFor } from './WorkflowAI';
import { AudioPlayback } from './AudioPlayback';
import './local-video.css';
import {VoiceOver} from './VoiceOver';

const tabs = {
  text: ['Video to Text','视频转文字'], detach: ['Detach Audio','分离音频'],
  convert: ['Voice Conversion','声音转换'], voiceover:['Voice-over Studio','配音工作室'],
} as const;
export type VideoPage = keyof typeof tabs;
const converters: Record<string,string> = {
  'chatterbox-multilingual-v3':'Chatterbox VC',
};
type Props = {tr: Translate; visible: boolean; owns: boolean};

export function VideoTabs({tr,tab,setTab}:{tr:Translate;tab:VideoPage;setTab:(value:VideoPage)=>void}){
  return <WorkspaceTabs items={(Object.keys(tabs) as VideoPage[]).map(id => ({id,label:tr(tabs[id][0],tabs[id][1])}))}
      value={tab} onChange={setTab} label={tr('Video workflows','视频工作流程')} panel="file-video"/>
}
export function LocalVideoStudio({tr, visible, owns,tab}: Props & {tab:VideoPage}) {
  const {native} = useProject();
  const project = owns ? native.active?.info.id : undefined;
  return <div className="module-stack local-video">
    <div id={'file-video-'+tab} role="tabpanel" aria-labelledby={'file-video-tab-'+tab}>
      {project ? tab==='voiceover'? <VoiceOver key={project} project={project} tr={tr} visible={visible}/> : <Workspace key={project} {...{project,tab,tr,visible}}/> :
        <p role="status">{native.problem ? projectMessage(tr,native.problem) : tr('Open the desktop workspace to process video.','请打开桌面工作区以处理视频。')}</p>}
    </div>
  </div>;
}

function Workspace({project,tab,tr,visible}: Omit<Props,'owns'> & {project:string;tab:VideoPage}) {
  const {native} = useProject();
  const {media,draft} = native.active!;
  const access = useProduction(visible,'video','video');
  const voices = useSavedVoices(true,visible && tab==='convert');
  const stt = useFileTextModel('transcribe');
  const playerRef=useRef<HTMLVideoElement>(null);
  const list=useRef<HTMLDivElement>(null);
  const manual=useRef(0);
  const [time,setTime]=useState(0);
  const [editing,setEditing]=useVideoValue(project,'editing',false);
  const [voice,setVoice] = useVideoValue(project,'voice','');
  const [converter,setConverter] = useVideoValue(project,'converter',Object.keys(converters)[0]);
  const [modelId,setModelId] = useVideoValue(project,'modelId','');
  const [track,setTrack] = useVideoValue(project,'track','0');
  const [format,setFormat] = useVideoValue(project,'format','wav');
  const [subtitle,setSubtitle] = useVideoValue<'SRT'|'VTT'>(project,'subtitle','SRT');
  const [sending,setSending] = useState(false);
  const [error,setError] = useState<unknown>();
  const [original,setOriginal] = useVideoValue(project,'original',false);
  const [metadata,setMetadata] = useState<{id:string;info:VideoInfo}>();
  const asset = native.selected?.mime.startsWith('video/') ? native.selected : undefined;
  const id = asset?.availability==='ready' ? asset.id : undefined;
  const info = metadata?.id === id ? metadata?.info : undefined;
  useEffect(()=>{
    setTime(0);setError(undefined);
    if(!id) return;
    let alive=true;
    void projectCall('video_info',{project,asset:id}).then(info=>{if(alive)setMetadata({id,info})},
      problem=>{if(alive)setError(problem)});
    return ()=>{alive=false};
  },[id,project]);
  const rows = access.tracked.filter(({task})=>id && task.requested_identity?.parameters.source_video_asset===id);
  const active = rows.find(({task})=>pending(task));
  const loading = useProductionDraft(visible && !active,rows,true);
  const busy = !!(sending || active || native.busy || loading);
  const action = (row:typeof rows[number])=>row.task.operation==='prototype:transcribe'?'text':row.task.requested_identity?.parameters.action;
  const outputs = (key:string)=>rows.find(row=>{
    if(action(row)!==key || row.task.state!=='completed' || row.history.outdated_inputs)return false;
    const params=row.task.requested_identity?.parameters;
    if(key==='detach')return params?.audio_format===format&&Number(params.audio_track)===Number(track);
    if(key==='convert'||key==='convert_preview'||key==='reference')
      return params?.voice_id===voice&&params.converter===converter&&Number(params.audio_track)===Number(track);
    return true;
  });
  const result = outputs(tab);
  const output = (row:typeof result,index=0)=>row?.history.runs.at(-1)?.outputs[index]?.asset_id ?? undefined;
  const preview = outputs('convert_preview');
  const reference = outputs('reference');
  const latest = rows.find(row=>action(row)===tab || action(row)===tab+'_preview' || tab==='convert' && action(row)==='reference');
  const processed = output(result);
  const video = !original && processed || id;
  const audio = output(result,1);
  const waveform = useProjectAudio(project,audio,visible && tab==='detach');
  const models = stt.models.filter(m=>m.installed && m.ready && m.engine_id!=='openai-responses');
  const model = models.find(m=>m.id===(modelId || stt.model?.id)) ?? models[0];
  const selection = selectionFor(stt.engines.find(e=>e.id===model?.engine_id),model,'stt');
  const language = draft.settings.video_source_language ?? 'auto';
  const lang = language==='auto' ? model?.default_source_language ?? 'auto' : modelLanguage(model?.languages??undefined,language);
  const {source,corrected} = access;
  const text = corrected ?? source;
  const captions = text && videoSubtitles(text.segments,subtitle);
  const segments=text?.segments??[];
  const current=segments.findIndex(r=>r.start_ms!=null&&r.end_ms!=null&&time*1000>=r.start_ms&&time*1000<r.end_ms);
  useEffect(()=>{
    if(editing||current<0||Date.now()<manual.current||!list.current)return;
    const area=list.current, row=area.children[current] as HTMLElement;
    if(row && (row.offsetTop<area.scrollTop||row.offsetTop+row.offsetHeight>area.scrollTop+area.clientHeight))
      area.scrollTop=row.offsetTop-area.clientHeight/3;
  },[current,editing]);
  function edit(index:number,value:string) {
    if(!source || !id)return;
    const next=segments.map((r,i)=>i===index?{...r,text:value}:r);
    const updated:Transcript = {id:corrected?.id??crypto.randomUUID(),stage:'corrected',language:source.language,asset_id:id,
      revision_id:corrected?.revision_id??null,input_revision_id:source.revision_id,timing_revision_id:source.revision_id,
      document_text:next.map(r=>r.text).join('\n'),timing_mode:'source',segments:next};
    native.edit(prev=>({...prev,transcripts:[...prev.transcripts.filter(item=>item.id!==updated.id),updated]}));
  }
  async function run(tool?:ProductionRequest['tool'],short=false) {
    if(!id||busy) return;
    setSending(true); setError(undefined); setOriginal(false);
    try {
      if(native.dirty && !await native.save()) return;
      const payload:ProductionRequest = {asset_id:id,request_id:crypto.randomUUID(),video_workflow:true,
        ...(tool ? {operation:'video_tool',tool,tool_preview:short,audio_track:Number(track),audio_format:format,
          ...(tool==='convert'||tool==='reference'?{voice_id:voice,converter}:{})}
          : {operation:'transcribe',selection,language:lang??'auto',replace_transcript:!!text})};
      access.remember(await projectCall('production_job',{project,payload}));
    } catch(e){setError(e)} finally{setSending(false)}
  }
  const base = asset?.name.replace(/\.[^.]+$/,'')??'Video';
  const chinese = tr('en','zh')==='zh';
  async function save(kind:'save_video'|'save_audio'|'save_subtitles'){
    try {
      setError(undefined);
      if(kind==='save_subtitles' && captions) await exportAction({kind,project,chinese,content:captions,name:base+'.'+subtitle.toLowerCase()});
      else if(kind==='save_video' && output(result)) await exportAction({kind,project,chinese,asset:output(result)!,name:base+'_'+(tab==='detach'?'silent':tab)+'.mp4'});
      else if(kind==='save_audio' && audio) await exportAction({kind,project,chinese,asset:audio,name:base+'_audio.'+
        (tab==='detach'?String(result?.task.requested_identity?.parameters.audio_format):'wav')});
    } catch(e){setError(e)}
  }
  const inputs = media.filter(m=>m.mime.startsWith('video/') && (m.id===id || m.ownership==='linked' || !/^(silent|replace|convert)\.mp4$/i.test(m.name)));
  const converterReady = stt.data?.models.some(m=>m.engine_id===converter && m.ready && m.installed);
  const disabled = busy || !id || !info;
  const player = (asset:string|undefined,label:string)=>asset && <label>{label}<audio controls preload="metadata" src={mediaUrl(project,asset)}/></label>;
  const status = active??latest;
  return <div className="module-stack">
    <div className="lv-grid">
      <VideoPlayer key={String(id)+String(video)} tr={tr} project={project} asset={asset} inputs={inputs} video={video}
        locked={busy} visible={visible} rows={segments} time={time} onTime={setTime} player={playerRef}
        choose={value=>{setOriginal(true);setTrack('0');native.setSetting('active_asset_id',value)}}
        load={drop=>{setOriginal(true);setTrack('0');void native.mediaAction('linked',undefined,'video',drop)}}/>
      <section className={'lv-card lv-'+tab}>
        <strong>{tab==='text'?tr('Transcription','转录'):tr(tabs[tab][0],tabs[tab][1])}</strong>
        {processed && <SelectField label={tr('Video version','视频版本')} options={['source','result']} value={original?'source':'result'}
          optionLabel={v=>v==='source'?tr('Original','原始'):tab==='detach'?tr('Silent','静音'):tr('Converted','转换后')}
          onChange={v=>setOriginal(v==='source')}/>}
        {tab==='detach' && <Button disabled={!processed} onClick={()=>void save('save_video')}>{tr('Save Silent Video','保存静音视频')}</Button>}
        {info && !info.audio && <p role="alert">{tr('This video has no audio tracks.','视频没有音轨。')}</p>}
        {info && info.track_count>1 && (tab==='detach'||tab==='convert') && <SelectField label={tr('Audio track','音轨')}
          options={Array.from({length:info.track_count},(_,i)=>String(i))} value={track} optionLabel={v=>String(Number(v)+1)} onChange={setTrack} disabled={busy}/>}
        {tab==='text' && <>
          <div className="lv-pair"><SelectField label={tr('Local STT','本地语音识别')} value={model?.id??''} options={models.map(m=>m.id)} disabled={busy} onChange={setModelId}/>
          <SelectField label={tr('Source Language','源语言')} value={language} disabled={busy}
            options={['auto',...languageChoices(model?.languages??undefined,[])]} optionLabel={v=>sttSourceLabel(tr,v,model?.default_source_language)}
            onChange={v=>native.setSetting('video_source_language',v)}/></div>
          {!model && <small role="status">{tr('Choose a ready local speech recognition model in AI Manager.','请在 AI 管理器中选择已就绪的本地语音识别模型。')}</small>}
          <Button appearance="primary" disabled={disabled||!info?.audio||!selection||!lang} onClick={()=>void run()}>{tr('Transcribe Video','转录视频')}</Button>
          <div className="lv-heading"><strong>{tr('Transcript','转录文本')}</strong>
            <Button disabled={!text} onClick={()=>void navigator.clipboard.writeText(videoDocument(text)).catch(setError)}>{tr('Copy','复制')}</Button>
            <Button disabled={!text||busy} onClick={()=>setEditing(!editing)}>{editing?tr('Done','完成'):tr('Edit','编辑')}</Button>
          </div>
          <div className="lv-list" ref={list} onWheel={()=>manual.current=Date.now()+6000} onPointerDown={()=>manual.current=Date.now()+6000}>
            {segments.map((r,i)=><div key={r.id} className={i===current?'speaking':''}>
              <button disabled={r.start_ms==null} onClick={()=>{if(playerRef.current&&r.start_ms!=null){playerRef.current.currentTime=r.start_ms/1000;setTime(r.start_ms/1000)}}}>
                {r.start_ms==null?'—':clock(r.start_ms/1000)}</button>
              {editing?<textarea aria-label={tr('Transcript','转录文本')+' '+(i+1)} value={r.text} disabled={busy} onChange={e=>edit(i,e.target.value)}/>:<span>{r.text}</span>}
            </div>)}
          </div>
          <div className="lv-save">
            <Button disabled={!text} onClick={()=>void exportAction({kind:'save_text',project,chinese,content:videoDocument(text),name:base+'.txt'}).catch(setError)}>{tr('Save Text','保存文本')}</Button>
            <SelectField label={tr('Subtitle format','字幕格式')} value={subtitle} options={['SRT','VTT']} onChange={v=>setSubtitle(v as typeof subtitle)}/>
            <Button disabled={!captions} onClick={()=>void save('save_subtitles')}>{tr('Save Subtitles','保存字幕')}</Button>
          </div>
        </>}
        {tab==='detach' && audio && <div>
          <AudioPlayback key={audio} tr={tr} visible={visible} compact url={mediaUrl(project,audio)} audio={waveform.audio}
            label={tr('Audio playback','音频播放')} seekLabel={tr('Seek audio','音频定位')}/>
          {waveform.problem!=null && <p role="alert">{projectMessage(tr,waveform.problem)}</p>}
        </div>}
        {tab==='detach' && <>
          <SelectField label={tr('Audio format','音频格式')} value={format} options={['wav','mp3','aac','flac']} optionLabel={v=>v.toUpperCase()} disabled={busy} onChange={setFormat}/>
          <div className="action-row">
            <Button appearance="primary" disabled={disabled||!info?.audio} onClick={()=>void run('detach')}>{tr('Detach Audio','分离音频')}</Button>
            <Button disabled={!audio} onClick={()=>void save('save_audio')}>{tr('Save Audio','保存音频')}</Button>
          </div>
        </>}
        {tab==='convert' && <>
          <SelectField label={tr('Voice Profile','声音档案')} disabled={busy} value={voice}
            options={voices.voices.map(v=>v.id)} optionLabel={v=>voices.voices.find(x=>x.id===v)?.name??''} onChange={setVoice}/>
          <div className="action-row">
            <Button disabled={busy} onClick={async()=>{const v=await voices.browse();if(v)setVoice(v)}}>{tr('Browse…','浏览…')}</Button>
            <Button disabled={disabled||!voice} onClick={()=>void run('reference')}>{tr('Reference voice','参考声音')}</Button>
          </div>
          {voices.problem!=null && <p role="alert">{projectMessage(tr,voices.problem)}</p>}
          {reference?.task.requested_identity?.parameters.voice_id===voice && player(output(reference),tr('Reference','参考'))}
          <SelectField label={tr('Conversion Model','声音转换模型')} options={Object.keys(converters)} optionLabel={v=>converters[v]} value={converter} onChange={setConverter} disabled={busy}/>
          {!converterReady && <small role="status">{tr('Check this model’s readiness in AI Manager.','请在 AI 管理器中检查此模型是否就绪。')}</small>}
          <small>{tr('Use isolated narration. Music and background sounds may be altered.','建议使用纯旁白。音乐和背景音可能会改变。')}</small>
          <div className="action-row">
            <Button disabled={disabled||!voice||!info?.audio||!converterReady} onClick={()=>void run('convert',true)}>{tr('Preview Voice','试听声音')}</Button>
            <Button appearance="primary" disabled={disabled||!voice||!info?.audio||!converterReady} onClick={()=>void run('convert')}>{tr('Convert Voice','转换声音')}</Button>
          </div>
          {preview?.task.requested_identity?.parameters.voice_id===voice && preview.task.requested_identity.parameters.converter===converter && <>
            {player(output(preview),tr('Original','原始'))}{player(output(preview,1),tr('Converted','转换后'))}
          </>}
          {result && <small>{tr('Last conversion','上次转换')} · {converters[String(result.task.requested_identity?.parameters.converter)]} · {voices.voices.find(v=>v.id===result.task.requested_identity?.parameters.voice_id)?.name}</small>}
          <div className="action-row">
            <Button disabled={!output(result)} onClick={()=>void save('save_video')}>{tr('Save Video','保存视频')}</Button>
            <Button disabled={!audio} onClick={()=>void save('save_audio')}>{tr('Save Audio','保存音频')}</Button>
          </div>
        </>}
      </section>
    </div>
    {status && <TaskStatus tr={tr} task={status.task} refresh={access.refresh}/>}
    {(error??native.problem)!=null && <p role="alert">{projectMessage(tr,error??native.problem)}</p>}
  </div>;
}
