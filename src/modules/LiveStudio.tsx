import { useEffect, useRef, useState, type RefObject } from 'react';
import { Button, Checkbox, Dialog, DialogActions, DialogBody, DialogContent, DialogSurface, DialogTitle,
  ProgressBar } from '@fluentui/react-components';
import { Mic20Regular, Save20Regular } from '@fluentui/react-icons';
import { useBackend } from '../backendDiagnostics';
import { exportAction, projectCall, mediaUrl, type Capture } from '../projectClient';
import { projectMessage } from '../projectMessages';
import { SelectField, type Translate } from '../ui';
import {fileDocument} from '../fileDocuments';
import {LivePlayer,type RangeMs} from './LivePlayer';
import {pending} from './FileProductionComponents';
import './live-trim.css';
import { useUnifiedRecording, type Sources } from '../recording/useUnifiedRecording';
import { AudioPlayback } from './AudioPlayback';
import { TextPanel } from './FileTextEditors';
import { useProjectAudio } from './FileProductionComponents';
import { RecordingPermissionRecovery } from './RecordingPermissionRecovery';

export type LiveTransfer = { project: string; capture: string; mediaType: 'audio' | 'video' };
const sourceLabels: Record<keyof Sources, readonly [string, string]> = {
  screen: ['Screen', '录制屏幕'], camera: ['Camera', '录制摄像头'],
  microphone: ['Microphone', '录制麦克风'], system: ['System Audio', '录制系统音频'],
};
const messages: Record<string, readonly [string, string]> = {
  capture_choose_source: ['Windows did not find a display to record.', 'Windows 未找到可录制的显示器。'],
  capture_wrong_surface: ['The selected source doesn’t match the capture mode. Try again with a whole screen or an application window as selected.',
    '请选择要录制的整个显示器。'],
  recording_system_audio_unavailable: ['System audio could not start. Select an available output device in Windows Sound and try again.',
    '无法开始录制系统音频。请在 Windows 声音设置中选择可用的输出设备，然后重试。'],
  recording_system_audio_changed: ['The Windows audio output changed or disconnected. Check the output device before starting another recording.',
    'Windows 音频输出已更改或断开连接。请检查输出设备，然后重新录制。'],
  recording_system_audio_format: ['This Windows output format could not be recorded. Try another output device or change its format in Windows Sound.',
    '无法录制此 Windows 输出格式。请尝试其他输出设备，或在 Windows 声音设置中更改格式。'],
  recording_audio_limit: ['This recording reached the WAV size limit. Start a new recording to continue.',
    '录制已达到 WAV 文件大小上限。请开始新的录制以继续。'],
  recording_hide_failed: ['Voxora Studio could not minimize. Check that the window can be minimized and try again.',
    '无法最小化 Voxora Studio。请确认窗口可以最小化，然后重试。'],
  capture_ended: ['A capture source disconnected or sharing stopped. Any completed part is retained.', '捕获来源已断开或停止共享。已完成的部分将保留。'],
  recording_backpressure: ['The recording drive could not keep up. Recording stopped and the captured portion was retained.', '录制磁盘写入速度不足。录制已停止，并保留已捕获的部分。'],
  native_screen_unavailable: ['Native screen capture requires an FFmpeg build with Windows Graphics Capture.', '原生屏幕捕获需要支持 Windows 图形捕获的 FFmpeg。'],
  native_screen_start_failed: ['Windows did not deliver frames for this source. Check that it is visible and select it again.',
    'Windows 未提供此来源的画面。请确认窗口可见并重新选择。'],
};

function signal(stream: MediaStream | undefined, draw: (samples: Float32Array) => void) {
  if (!stream?.getAudioTracks().length) return;
  const context = new AudioContext();
  const input = context.createMediaStreamSource(new MediaStream(stream.getAudioTracks()));
  const analyser = context.createAnalyser();
  analyser.fftSize = 512;
  input.connect(analyser);
  void context.resume().catch(() => {});
  const samples = new Float32Array(analyser.fftSize);
  const timer = setInterval(() => { analyser.getFloatTimeDomainData(samples); draw(samples); }, 60);
  return () => { clearInterval(timer); input.disconnect(); void context.close().catch(() => {}); };
}

function SignalPreview({ stream, canvas }: { stream?: MediaStream; canvas: RefObject<HTMLCanvasElement | null> }) {
  useEffect(() => {
    if (!stream) return;
    const surface = canvas.current;
    const ctx = surface?.getContext('2d');
    if (!surface || !ctx) return;
    try {
      return signal(stream, samples => {
        const { width, height } = surface;
        ctx.clearRect(0, 0, width, height); ctx.strokeStyle = '#0067c0'; ctx.lineWidth = 2; ctx.beginPath();
        samples.forEach((value, index) => {
          const y = height / 2 - value * height / 2;
          if (index === 0) ctx.moveTo(0, y); else ctx.lineTo(index * width / (samples.length - 1), y);
        });
        ctx.stroke();
      });
    } catch { return; }
  }, [stream, canvas]);
  return <canvas ref={canvas} className="live-signal" width={1000} height={80} aria-hidden="true" />;
}

function LiveVideo({ stream, label }: { stream?: MediaStream; label: string }) {
  const player = useRef<HTMLVideoElement>(null);
  useEffect(() => {
    const target = player.current;
    if (!target) return;
    target.srcObject = stream ?? null;
    return () => { target.srcObject = null; };
  }, [stream]);
  return <video ref={player} muted autoPlay playsInline aria-label={label} />;
}

export function LiveStudio({ tr, visible, onTransfer }: { tr: Translate; visible: boolean; onTransfer: (take: LiveTransfer) => void }) {
  const canvas = useRef<HTMLCanvasElement>(null);
  const signalCanvas = useRef<HTMLCanvasElement>(null);
  const live = useUnifiedRecording(visible, canvas, tr('en', 'zh') === 'zh');
  const { native, sources, project, recording, phase, active, inputs } = live;
  const [level, setLevel] = useState(0);
  const [saving, setSaving] = useState(false);
  const [exportError, setExportError] = useState<unknown>();
  const [saved, setSaved] = useState('');
  const [discard, setDiscard] = useState<true | Capture>();
  const [range,setRange]=useState<RangeMs>();
  const [progress,setProgress]=useState(0);
  const [elapsed,setElapsed]=useState(0);
  const cancel=useRef(false);
  const last=useRef<{key:string;id:string}|undefined>(undefined);
  const viewId = recording?.id;
  const position = useRef(0);
  const [restored,restore] = useState<string>();
  useEffect(()=>{
    let current = true;
    setRange(undefined); last.current=undefined; position.current=0; restore(undefined);
    if(viewId)void fileDocument<{range?:RangeMs;position?:number}>('view.'+viewId).then(value=>{
      if(!current)return;
      position.current=value?.position??0;
      setRange(value?.range);
    }).catch(setExportError).finally(()=>{if(current)restore(viewId)});
    return ()=>{current=false};
  },[viewId]);
  function persistView(selection:RangeMs|undefined,seconds=position.current){
    position.current=seconds;
    if(viewId&&restored===viewId)void fileDocument('view.'+viewId,{range:selection,position:seconds}).catch(setExportError);
  }
  const locked = active || live.opening || saving;
  const video = recording?.mime === 'video/mp4';
  const playback = recording && project ? mediaUrl(project, recording.id) : undefined;
  const { audio, problem: waveformProblem } = useProjectAudio(project, video ? undefined : recording?.id, visible);
  const pip = sources.screen && sources.camera;
  const signalStream = inputs.microphone;
  const supported = typeof MediaRecorder === 'function' && !!navigator.mediaDevices;
  const ffmpeg = useBackend().data?.hardware.runtimes.ffmpeg_on_path === true;
  const disabled = !native.available || !project || !supported || locked || !!native.busy || !!live.captures.length ||
    !Object.values(sources).some(Boolean) || !live.screenReady || (sources.screen || sources.camera) && !ffmpeg;

  useEffect(() => {
    if (!visible || native.busy || native.captureActive || native.problem) return;
    if (native.workspace !== 'live:unified') void native.activateWorkspace('live:unified');
    else if (!project) void native.beginWorking('live', 'Unified Live recording session');
  }, [visible, native.workspace, native.available, native.busy, native.captureActive, native.problem, project]);
  useEffect(() => {
    setLevel(0);
    try {
      return signal(inputs.microphone, samples => setLevel(Math.min(1, Math.sqrt(samples.reduce((sum, value) => sum + value ** 2, 0) / samples.length) * 4)));
    } catch { return; }
  }, [inputs.microphone]);
  useEffect(() => { setSaved(''); setExportError(undefined); setDiscard(undefined); }, [recording?.id]);

  async function save(send=false) {
    if (!recording || !project || saving) return;
    cancel.current=false;
    setSaving(true); setExportError(undefined);setSaved('');setProgress(0);setElapsed(0);
    const began=Date.now();
    const interval=setInterval(()=>setElapsed(Math.floor((Date.now()-began)/1000)),500);
    let asset=recording.id;
    try {
      if(video&&range){
        const key=JSON.stringify([project,asset,...range]);
        if(last.current?.key===key)asset=last.current.id;
        else{
          const task=await projectCall('production_job',{project,payload:{
            request_id:crypto.randomUUID(),operation:'video_tool',video_workflow:true,tool:'live_trim',asset_id:asset,trim_ms:range}});
          let requested=false;
          for(;;){
            if(cancel.current&&!requested){requested=true;await projectCall('cancel_task',{task:task.id})}
            const h=await projectCall('task_history',{task:task.id,offset:0});
            setProgress(h.task.progress??0);
            if(!pending(h.task)){
              const id=h.runs.at(-1)?.outputs?.[0]?.asset_id;
              if(h.task.state==='cancelled'||cancel.current)return;
              if(h.task.state!=='completed'||!id)throw h.task.error_code||'worker_failed';
              last.current={key,id};asset=id;break;
            }
            await new Promise(resolve=>setTimeout(resolve,250));
          }
        }
      }
      if(send){onTransfer({project,capture:asset,mediaType:video?'video':'audio'});return}
      const result = await exportAction({ kind: video ? 'save_video' : 'save_audio', project, asset,
        name: range?recording.name.replace(/\.mp4$/i,'')+'-trimmed.mp4':recording.name, chinese: tr('en', 'zh') === 'zh' });
      if (result.file) setSaved(result.file);
    } catch (error) { setExportError(error); }
    finally { clearInterval(interval);setSaving(false); }
  }
  const device = (kind: 'camera' | 'microphone') => {
    const choices = live.devices.filter(item => item.kind === (kind === 'camera' ? 'videoinput' : 'audioinput') && item.deviceId);
    return <SelectField label={kind === 'camera' ? tr('Camera', '摄像头') : tr('Microphone', '麦克风')}
      disabled={locked} value={kind === 'camera' ? live.camera : live.mic} options={['', ...choices.map(item => item.deviceId)]}
      optionLabel={id => id ? choices.find(item => item.deviceId === id)?.label || tr(`Device ${choices.findIndex(item => item.deviceId === id) + 1}`, `设备 ${choices.findIndex(item => item.deviceId === id) + 1}`)
        : tr('System default', '系统默认')}
      onChange={kind === 'camera' ? live.chooseCamera : live.chooseMic} />;
  };
  const timer = new Date(Math.floor(live.seconds) * 1000).toISOString().slice(11, 19);
  const phaseLabels = { idle: tr('Ready', '就绪'), preparing: tr('Preparing…', '正在准备…'), recording: tr('Recording', '正在录制'),
    paused: tr('Paused', '已暂停'), finalizing: tr('Finalizing recording…', '正在完成录制…'), completed: tr('Recording complete', '录制完成'),
    failed: tr('Recording could not finish', '录制未能完成') };
  const previewVideo = sources.screen && inputs.display ? inputs.display : sources.camera ? inputs.camera : undefined;
  const showPlayback = !!playback && !active && !previewVideo && !signalStream;

  const box=(key:keyof Sources)=><Checkbox label={tr(...sourceLabels[key])} checked={sources[key]} disabled={locked} onChange={(_,value)=>live.toggle(key,value.checked===true)}/>;
  return <div className="file-text-workspace live-studio">
    <TextPanel title={tr('Recording Sources', '录制来源')}>
      <div className="live-source-options">
        {box('screen')}
        {sources.screen && live.monitors.length > 1 && <div className="module-stack live-screen-source">
          <SelectField label={tr('Monitor', '显示器')} value={live.monitor?.id ?? ''} disabled={locked}
            options={live.monitors.map(item => item.id)} optionLabel={id => {
              const display = live.monitors.find(item => item.id === id);
              return display ? `${tr('Display', '显示器')} ${display.title}${display.primary ? tr(' (Primary)', '（主显示器）') : ''}` : '';
            }} onChange={live.chooseMonitor} />
        </div>}
        {box('camera')}
        {sources.camera && <div className="module-stack live-camera-source">{device('camera')}
          <Button disabled={locked || !navigator.mediaDevices?.getUserMedia} onClick={() => void live.previewDevice('camera')}>{tr('Preview Camera', '预览摄像头')}</Button>
        </div>}
        {box('microphone')}
        {sources.microphone && <div className="module-stack live-microphone-source">{device('microphone')}
          <Button icon={<Mic20Regular />} disabled={locked || !navigator.mediaDevices?.getUserMedia} onClick={() => void live.previewDevice('microphone')}>
            {tr('Test Microphone', '测试麦克风')}</Button>
          <ProgressBar value={level} aria-label={tr('Microphone input level', '麦克风输入电平')} />
        </div>}
        {box('system')}
        {!active && <Button className="lt-start" appearance="primary" icon={<span className="lt-red"/>} disabled={disabled} onClick={() => void live.start()}>{tr('Start Recording','开始录制')}</Button>}
      </div>
      {sources.screen && sources.system && live.monitors.length === 0 && !live.screenReady && <small>{tr(
        'Screen recording with system audio requires native Windows screen capture.',
        '同时录制屏幕和系统音频需要 Windows 原生屏幕捕获。')}</small>}
      {pip && live.previewUnavailable && <small role="status">{tr(
        'Floating camera preview is unavailable. The camera is still included in the recording.',
        '浮动摄像头预览不可用。录制仍会包含摄像头画面。')}</small>}
      <RecordingPermissionRecovery tr={tr} visible={visible} desktop={native.desktop} busy={locked} failure={live.failure}
        devices={[...(sources.microphone ? ['microphone' as const] : []), ...(sources.camera ? ['camera' as const] : [])]}
        retry={source => void (source === 'screen' ? live.start() : live.previewDevice(source ?? 'microphone'))} />
    </TextPanel>
    <TextPanel title={tr('Recording Preview', '录制预览')} action={<div className="action-row live-actions">
       {recording&&phase==='completed'?<span className="lt-done" role="status">✓ {phaseLabels.completed} · {video?'MP4':'WAV'}</span>:
       <><output aria-label={tr('Recording duration', '录制时长')}>{timer}</output><small role="status">{phaseLabels[phase]}</small></>}
       {(phase==='recording'||phase==='paused')&&<>
         <Button onClick={live.pauseOrResume}>{phase==='paused'?tr('Resume','继续'):tr('Pause Recording','暂停录制')}</Button>
         <Button appearance="primary" onClick={()=>void live.stop()}>{tr('Stop','停止')}</Button></>}
      </div>}>
      <div className="live-preview" hidden={showPlayback}>
        <canvas ref={canvas} hidden={!pip || !inputs.display || !inputs.camera} aria-label={tr('Picture-in-picture preview', '画中画预览')} />
        {(!pip || !inputs.display || !inputs.camera) && previewVideo && <LiveVideo stream={previewVideo} label={tr('Live video preview', '实时视频预览')} />}
        {!previewVideo && !(sources.screen || sources.camera) && signalStream && <SignalPreview stream={signalStream} canvas={signalCanvas} />}
        {live.target && <p className="live-empty">{tr('Windows captures the selected source directly. Review the screen in the completed recording.',
          'Windows 直接捕获所选来源。请在完成后查看屏幕录制。')}</p>}
        {!live.target && !previewVideo && !signalStream && <p className="live-empty">{Object.values(sources).some(Boolean) ?
          tr('Test an enabled device to preview it.', '请测试已启用的设备以预览。') :
          tr('Enable at least one recording source to begin.', '请至少启用一个录制来源。')}</p>}
      </div>
      {showPlayback && playback && recording && <div className={video?"live-preview lt-player":"module-stack live-preview"}>
        {video ? restored===viewId&&<LivePlayer key={playback} url={playback} tr={tr} range={range}
            initial={position.current} savePosition={seconds=>persistView(range,seconds)}
            change={next=>{setRange(next);persistView(next)}} locked={locked}/> :
          <AudioPlayback key={playback} tr={tr} visible={visible} url={playback} audio={audio} compact
            label={tr('Recorded audio', '录制音频')} seekLabel={tr('Seek recording', '定位录音')} />}
        <small hidden={video}>{['WAV', 'PCM', audio && `${audio.sample_rate / 1000} kHz`].filter(Boolean).join(' · ')}</small>
        {waveformProblem !== undefined && <small role="status">{projectMessage(tr, waveformProblem)}</small>}
      </div>}
      {!native.desktop && <small>{tr('Recording and native saving require the Windows desktop application.', '录制和本机保存需要 Windows 桌面应用。')}</small>}
      {native.desktop && (sources.screen || sources.camera) && !ffmpeg && <small>{projectMessage(tr, 'media_tools_missing')}</small>}
      {sources.screen && !showPlayback && <small>{live.controls?.toolbar_safe && !live.browserScreen
        ? tr('While minimized, use the recording bar or system tray to stop.', '最小化后，请使用浮动录制栏或系统托盘停止录制。')
        : tr('While minimized, use the system tray to stop.', '最小化后，请使用系统托盘停止录制。')}</small>}
      {live.controls?.conflicts.length ? <small role="alert">{tr('These shortcuts are already in use:', '以下快捷键已被占用：')}{' '}
        {live.controls.conflicts.map(key => `Ctrl + Shift + F${key}`).join(', ')}</small> : null}
      {live.controls?.tray_failed && <small role="alert">{tr('The system tray recording controls could not start.', '无法启动系统托盘录制控件。')}</small>}
      {phase === 'finalizing' && <ProgressBar aria-label={tr('Finalizing recording', '正在完成录制')} />}
      {live.problem !== undefined && <p role="alert">{typeof live.problem === 'string' && messages[live.problem] ? tr(...messages[live.problem]) : projectMessage(tr, live.problem)}</p>}
      {native.problem !== undefined && <p role="alert">{projectMessage(tr, native.problem)}</p>}
      {!project && native.problem !== undefined && <Button onClick={() => void native.activateWorkspace('live:unified')}>{tr('Retry opening Live Studio', '重试打开录制工作室')}</Button>}
      {recording && project && <div className="action-row lt-bottom">
        <Button disabled={locked} onClick={() => setDiscard(true)}>{tr('Discard', '放弃')}</Button>
        <Button disabled={locked} onClick={() => void save(true)}>
          {tr('Send to Media Studio', '发送到媒体工作室')}</Button>
        <Button appearance="primary" icon={<Save20Regular />} disabled={locked} onClick={() => void save()}>
          {video ? range?tr('Save Trimmed Copy','保存裁剪副本'):tr('Save Video','保存视频') : tr('Save Audio...', '保存音频…')}</Button>
      </div>}
      {saving&&range&&<div className="action-row lt-export">
        <ProgressBar value={progress} />{Math.round(progress*100)}% · {elapsed}s
        <Button onClick={()=>{cancel.current=true}}>{tr('Cancel','取消')}</Button>
      </div>}
      {saved && <small className="voice-path" role="status">{tr('Saved to', '已保存至')} {saved}</small>}
      {exportError !== undefined && <p role="alert">{projectMessage(tr, exportError)}</p>}
      {live.captures.map(capture => <div key={capture.id} className="file-text-header">
        <span>{tr('Interrupted recording', '中断的录制')} · {capture.name}</span>
        <div className="action-row">
          <Button disabled={locked} onClick={() => void live.recover(capture, false)}>{tr('Recover Recording', '恢复录制')}</Button>
          <Button disabled={locked} onClick={() => setDiscard(capture)}>{tr('Discard', '放弃')}</Button>
        </div>
      </div>)}
      {discard && <div role="alert" className="action-row">
        <span>{tr('Discard this recording from Live Studio?', '要从录制工作室放弃此录制吗？')}</span>
        <Button onClick={() => setDiscard(undefined)}>{tr('Keep Recording', '保留录制')}</Button>
        <Button appearance="primary" disabled={locked} onClick={() => {
          if (discard === true) void live.discardRecording(); else void live.recover(discard, true);
          setDiscard(undefined);
        }}>{tr('Confirm Discard', '确认放弃')}</Button>
      </div>}
    </TextPanel>
  </div>;
}

