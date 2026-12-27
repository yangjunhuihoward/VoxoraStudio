import { useEffect, useRef, useState, type ReactNode } from 'react';
import { Button, ProgressBar } from '@fluentui/react-components';
import { Mic24Regular, Video24Regular } from '@fluentui/react-icons';
import { useProject } from '../project';
import { projectCall, type Capture, type Studio } from '../projectClient';
import { Panel, SelectField, type Translate } from '../ui';
import { clockTime, MediaPreviewPanel, WorkspaceSplit } from '../workspace';
import { RecordingPermissionRecovery, type RecordingAccessFailure } from './RecordingPermissionRecovery';

type Mode = 'screen' | 'camera' | 'microphone';
type Phase = 'idle' | 'opening' | 'preview' | 'recording' | 'paused' | 'stopping' | 'review';
const types = {
  microphone: ['audio/webm;codecs=opus', 'audio/mp4', 'audio/ogg'],
  video: ['video/webm;codecs=vp8,opus', 'video/webm', 'video/mp4'],
};
const recordingMessages = {
  NotSupportedError: ['This recording mode is unavailable in the current host.', '当前宿主不支持此录制模式。'],
  capture_active: ['Finish or discard the previous recording first.', '请先完成或放弃前一段录制。'],
  disk_full: ['The recording drive ran out of space. The captured portion is retained when available.', '录制磁盘空间不足。可用的已录制部分会保留。'],
  recording_limit: ['This browser reached its local recording limit. Save the captured portion.', '此浏览器已达到本地录制上限。请保存已录制部分。'],
} as const;

type Take = { project: string; id?: string; mime: string; offset: number; chunks: Blob[]; pending: Promise<void>; problem?: unknown };
function encoded(bytes: Uint8Array) {
  let chars = '';
  for (let start = 0; start < bytes.length; start += 8192) chars += String.fromCharCode(...bytes.subarray(start, start + 8192));
  return btoa(chars);
}
function release(stream?: MediaStream) {
  stream?.getTracks().forEach(track => track.stop());
}

export function RecordingPanel({ tr, studio, visible = true, fixedMode, onSession, onMedia, referencePlayback }: {
  tr: Translate; studio: Studio; visible?: boolean; onSession?: (project: string) => void;
  fixedMode?: Mode;
  onMedia?: (mime: string, project: string, asset?: string, local?: File) => void;
  referencePlayback?: ReactNode;
}) {
  const { native, media } = useProject();
  const [mode, setMode] = useState<Mode>(fixedMode ?? (studio === 'voice' ? 'microphone' : 'screen'));
  const [devices, setDevices] = useState<MediaDeviceInfo[]>([]);
  const [camera, setCamera] = useState('');
  const [microphone, setMicrophone] = useState('');
  const [phase, setPhase] = useState<Phase>('idle');
  const [problem, setProblem] = useState<unknown>();
  const [accessFailure, setAccessFailure] = useState<RecordingAccessFailure>();
  const [preview, setPreview] = useState<MediaStream>();
  const [review, setReview] = useState<File | null>(null);
  const [duration, setDuration] = useState(0);
  const [level, setLevel] = useState(0);
  const [recovered, setRecovered] = useState<Capture[]>([]);
  const [refresh, setRefresh] = useState(0);
  const [discard, setDiscard] = useState(false);
  const player = useRef<HTMLVideoElement>(null);
  const stream = useRef<MediaStream>(undefined);
  const recorder = useRef<MediaRecorder>(undefined);
  const take = useRef<Take>(undefined);
  const clock = useRef({ saved: 0, started: 0 });
  const bound = useRef(false);
  const openingDevices = useRef(false);
  const micTestTimer = useRef<ReturnType<typeof setTimeout>>(undefined);
  const visibleRef = useRef(visible);
  visibleRef.current = visible;
  const ownsSession = !native.active?.info.working || native.active.info.studio === studio;
  const projectId = ownsSession ? native.active?.info.id : undefined;
  const modeOptions = studio === 'voice' ? ['microphone'] : ['screen', 'camera', 'microphone'];
  const modeLabel = (value: string) => value === 'screen' ? tr('Screen + Microphone', '屏幕 + 麦克风')
    : value === 'camera' ? tr('Camera + Microphone', '摄像头 + 麦克风') : tr('Microphone only', '仅麦克风');
  const supported = typeof navigator.mediaDevices?.getUserMedia === 'function' && typeof MediaRecorder === 'function' &&
    (mode !== 'screen' || typeof navigator.mediaDevices.getDisplayMedia === 'function');
  const busy = phase === 'opening' || phase === 'stopping';
  const recording = phase === 'recording' || phase === 'paused';
  const voiceUnavailable = studio === 'voice' && !visible;

  useEffect(() => {
    const enumerate = () => void navigator.mediaDevices?.enumerateDevices().then(setDevices, () => {});
    enumerate();
    navigator.mediaDevices?.addEventListener('devicechange', enumerate);
    return () => navigator.mediaDevices?.removeEventListener('devicechange', enumerate);
  }, []);
  useEffect(() => {
    if (player.current && preview) player.current.srcObject = preview;
    if (!preview?.getAudioTracks().length) return;
    let context: AudioContext | undefined;
    let timer: ReturnType<typeof setInterval> | undefined;
    try {
      context = new AudioContext();
      const analyser = context.createAnalyser();
      analyser.fftSize = 256;
      context.createMediaStreamSource(new MediaStream(preview.getAudioTracks())).connect(analyser);
      const data = new Float32Array(analyser.fftSize);
      timer = setInterval(() => {
        analyser.getFloatTimeDomainData(data);
        setLevel(Math.min(1, Math.sqrt(data.reduce((sum, value) => sum + value ** 2, 0) / data.length) * 5));
      }, 120);
    } catch {}
    return () => { clearInterval(timer); void context?.close().catch(() => {}); };
  }, [preview]);
  useEffect(() => {
    if (phase !== 'recording') return;
    const timer = setInterval(() => setDuration((clock.current.saved + performance.now() - clock.current.started) / 1000), 200);
    return () => clearInterval(timer);
  }, [phase]);
  useEffect(() => {
    if (!native.available || !projectId) { setRecovered([]); return; }
    let active = true;
    void projectCall('captures', { project: projectId }).then(rows => {
      if (active) setRecovered(rows.filter(row => row.id !== take.current?.id));
    }, () => {});
    return () => { active = false; };
  }, [native.available, projectId, refresh]);
  useEffect(() => {
    return () => {
      release(stream.current);
      clearTimeout(micTestTimer.current);
      if (recorder.current && recorder.current.state !== 'inactive') recorder.current.stop();
      if (bound.current) native.protectCapture(false);
    };
  }, []);
  useEffect(() => {
    if (!visible && phase === 'preview') {
      release(stream.current);
      stream.current = undefined;
      setPreview(undefined);
      setPhase('idle');
    }
  }, [visible, phase]);
  useEffect(() => {
    if (studio !== 'voice' || phase !== 'preview') return;
    micTestTimer.current = setTimeout(() => {
      release(stream.current);
      stream.current = undefined;
      setPreview(undefined);
      setPhase('idle');
    }, 10_000);
    return () => clearTimeout(micTestTimer.current);
  }, [phase, studio]);

  function fail(error: unknown) {
    setProblem(error instanceof DOMException ? error.name : error);
  }

  async function connect() {
    if (!supported || busy || recording || openingDevices.current) return null;
    openingDevices.current = true;
    setPhase('opening');
    setProblem(undefined);
    setAccessFailure(undefined);
    release(stream.current);
    const inputs: MediaStream[] = [];
    let source: RecordingAccessFailure['source'] = mode === 'screen' ? 'screen' : 'microphone';
    try {
      if (mode === 'screen') inputs.push(await navigator.mediaDevices.getDisplayMedia({ video: true, audio: false }));
      source = 'microphone';
      inputs.push(await navigator.mediaDevices.getUserMedia({
        audio: microphone ? { deviceId: { exact: microphone } } : true,
        video: false,
      }));
      if (mode === 'camera') {
        source = 'camera';
        inputs.push(await navigator.mediaDevices.getUserMedia({
          audio: false,
          video: camera ? { deviceId: { exact: camera } } : true,
        }));
      }
      if (!visibleRef.current) {
        inputs.forEach(release);
        stream.current = undefined;
        setPreview(undefined);
        setPhase('idle');
        return null;
      }
      const next = new MediaStream(inputs.flatMap(input => input.getTracks()));
      stream.current = next;
      setPreview(next);
      setPhase('preview');
      void navigator.mediaDevices.enumerateDevices().then(setDevices, () => {});
      return next;
    } catch (error) {
      inputs.forEach(release);
      stream.current = undefined;
      setPreview(undefined);
      setPhase('idle');
      setAccessFailure({ source, error: error instanceof DOMException ? error.name : 'unknown' });
      return null;
    } finally {
      openingDevices.current = false;
    }
  }

  function stop() {
    const current = recorder.current;
    if (!current || current.state === 'inactive') return;
    if (current.state === 'recording') clock.current.saved += performance.now() - clock.current.started;
    setDuration(clock.current.saved / 1000);
    setPhase('stopping');
    current.stop();
  }

  async function start() {
    clearTimeout(micTestTimer.current);
    const next = stream.current?.active ? stream.current : await connect();
    if (!next) return;
    setPhase('opening');
    setProblem(undefined);
    try {
      const mimeType = (mode === 'microphone' ? types.microphone : types.video).find(value => MediaRecorder.isTypeSupported(value));
      if (!mimeType) throw new DOMException('Unsupported format', 'NotSupportedError');
      const project = await native.beginWorking(studio, studio === 'voice' ? tr('Voice reference session', '声音参考会话')
        : tr('Live recording session', '实时录制会话'));
      if (!project) { setPhase('preview'); return; }
      onSession?.(project);
      const current = new MediaRecorder(next, { mimeType });
      const mime = mimeType.split(';')[0];
      const result = native.desktop ? await projectCall('begin_capture', { project, mime }) : undefined;
      const owner: Take = { project, id: result?.id, mime, offset: 0, chunks: [], pending: Promise.resolve() };
      take.current = owner;
      bound.current = true;
      native.protectCapture(true);
      recorder.current = current;
      current.ondataavailable = ({ data }) => {
        if (!data.size || owner.problem) return;
        owner.pending = owner.pending.then(async () => {
          if (owner.problem) return;
          if (!owner.id) {
            if (owner.offset + data.size > 64 * 1024 * 1024) throw 'recording_limit';
            owner.chunks.push(data);
            owner.offset += data.size;
            return;
          }
          for (let start = 0; start < data.size; start += 512 * 1024) {
            const bytes = new Uint8Array(await data.slice(start, start + 512 * 1024).arrayBuffer());
            const result = await projectCall('capture_chunk', { project, capture: owner.id, offset: owner.offset, data: encoded(bytes) });
            owner.offset = result.offset;
          }
        }).catch(error => { owner.problem = error; fail(error); stop(); });
      };
      current.onstop = () => {
        release(next);
        stream.current = undefined;
        setPreview(undefined);
        void owner.pending.then(async () => {
          let local: File | undefined;
          if (!owner.id && owner.chunks.length) {
            const suffix = mime.endsWith('mp4') ? (mime.startsWith('audio') ? 'm4a' : 'mp4') : mime.endsWith('ogg') ? 'ogg' : 'webm';
            local = new File(owner.chunks, `recording.${suffix}`, { type: mime });
            setReview(local);
          }
          if (studio === 'voice' && !owner.problem && (owner.offset || local)) await finish(true, local);
          else setPhase('review');
        });
      };
      current.onerror = () => { setProblem('recording_error'); stop(); };
      next.getTracks().forEach(track => track.addEventListener('ended', stop, { once: true }));
      clock.current = { saved: 0, started: performance.now() };
      setDuration(0);
      current.start(500);
      setPhase('recording');
    } catch (error) {
      release(next);
      stream.current = undefined;
      setPreview(undefined);
      native.protectCapture(false);
      bound.current = false;
      setPhase('idle');
      fail(error);
    }
  }

  function pause() {
    const current = recorder.current;
    if (!current) return;
    if (current.state === 'recording') {
      clock.current.saved += performance.now() - clock.current.started;
      current.pause();
      setPhase('paused');
    } else if (current.state === 'paused') {
      clock.current.started = performance.now();
      current.resume();
      setPhase('recording');
    }
  }

  async function publish(project: string, id: string, mime: string) {
    const records = await projectCall('finish_capture', { project, capture: id });
    native.attachMedia(project, records, id);
    onMedia?.(mime, project, id);
  }

  async function finish(keep: boolean, captured?: File) {
    const owner = take.current;
    if (!owner) return;
    setPhase('stopping');
    try {
      if (owner.id) {
        if (keep) await publish(owner.project, owner.id, owner.mime);
        else await projectCall('discard_capture', { project: owner.project, capture: owner.id });
      } else if (keep && (captured || review)) {
        const file = captured ?? review!;
        native.setLocalFile(owner.project, file);
        onMedia?.(owner.mime, owner.project, undefined, file);
      }
      take.current = undefined;
      setRefresh(value => value + 1);
      setReview(null);
      setDiscard(false);
      setPhase('idle');
      native.protectCapture(false);
      bound.current = false;
    } catch (error) {
      fail(error);
      setPhase('review');
    }
  }

  function changeMode(value: Mode) {
    release(stream.current);
    stream.current = undefined;
    setPreview(undefined);
    setMode(value);
    setAccessFailure(undefined);
    setPhase('idle');
  }

  const message = typeof problem === 'string' && Object.hasOwn(recordingMessages, problem)
    ? recordingMessages[problem as keyof typeof recordingMessages] : null;

  return <WorkspaceSplit editor={<Panel title={tr('Recording controls', '录制控件')}
    className={studio === 'voice' ? 'voice-recording-panel' : undefined}>
    <div className="module-stack">
      {studio !== 'voice' && !fixedMode && <SelectField label={tr('Recording mode', '录制模式')} options={modeOptions}
        value={mode} optionLabel={modeLabel} onChange={value => changeMode(value as Mode)}
        disabled={busy || recording || phase === 'review'} />}
      <div className="workflow-pair">
        <SelectField label={tr('Microphone', '麦克风')} value={microphone} options={['', ...devices.filter(device => device.kind === 'audioinput' && device.deviceId).map(device => device.deviceId)]}
          disabled={busy || recording || phase === 'review'} onChange={value => { changeMode(mode); setMicrophone(value); }}
          optionLabel={value => devices.find(device => device.deviceId === value)?.label || tr('System default', '系统默认')} />
        {mode === 'camera' && <SelectField label={tr('Camera', '摄像头')} value={camera}
          options={['', ...devices.filter(device => device.kind === 'videoinput' && device.deviceId).map(device => device.deviceId)]}
          disabled={busy || recording || phase === 'review'} onChange={value => { changeMode(mode); setCamera(value); }}
          optionLabel={value => devices.find(device => device.deviceId === value)?.label || tr('System default', '系统默认')} />}
      </div>
      {mode === 'screen' && <small>{tr('Windows opens a chooser for a screen or window.', 'Windows 将打开屏幕或窗口选择器。')}</small>}
      <div className="action-row">
        <Button icon={studio === 'voice' ? <Mic24Regular /> : <Video24Regular />}
          disabled={voiceUnavailable || !supported || busy || recording || phase === 'review' || (studio === 'voice' && phase === 'preview')}
          onClick={() => void connect()}>{studio === 'voice' ? tr('Test Microphone', '测试麦克风') : tr('Preview devices', '预览设备')}</Button>
        <Button appearance="primary" icon={<Mic24Regular />} disabled={voiceUnavailable || !supported || busy || recording || phase === 'review'}
          onClick={() => void start()}>{tr('Start recording', '开始录制')}</Button>
        {recording && <>
          <Button onClick={pause}>{phase === 'paused' ? tr('Resume', '继续') : tr('Pause', '暂停')}</Button>
          <Button onClick={stop}>{tr('Stop recording', '停止录制')}</Button>
        </>}
        {phase === 'preview' && <Button onClick={() => changeMode(mode)}>{studio === 'voice'
          ? tr('Stop Microphone Test', '停止麦克风测试') : tr('Close device preview', '关闭设备预览')}</Button>}
      </div>
      {studio === 'voice' && phase === 'preview' && <small role="status">{tr('Speak to check the input level. The test stops after 10 seconds.',
        '请说话以检查输入电平。测试将在 10 秒后停止。')}</small>}
      <div className={studio === 'voice' ? 'voice-mic-level' : 'workflow-pair'}>
        <output aria-label={tr('Recording duration', '录制时长')}>{clockTime(duration)}</output>
        <ProgressBar value={preview ? level : 0} aria-label={tr('Microphone level', '麦克风电平')} /></div>
      {phase === 'review' && <div className="action-row">
        <Button appearance="primary" disabled={!take.current?.offset && !review} onClick={() => void finish(true)}>
          {tr('Save recording', '保存录制')}</Button>
        <Button onClick={() => setDiscard(!discard)}>{tr('Discard recording', '放弃录制')}</Button>
        {discard && <Button onClick={() => void finish(false)}>{tr('Confirm discard', '确认放弃')}</Button>}
      </div>}
      {busy && <p role="status">{phase === 'opening' ? tr('Opening recording devices…', '正在打开录制设备…')
        : tr('Saving captured data…', '正在保存录制数据…')}</p>}
      {!supported && <p>{tr('This host cannot open this recording mode.', '此宿主无法打开此录制模式。')}</p>}
      <RecordingPermissionRecovery key={mode} tr={tr} desktop={native.desktop} visible={visible}
        devices={mode === 'camera' ? ['microphone', 'camera'] : ['microphone']} busy={busy || recording || phase === 'review'}
        failure={accessFailure} retry={() => { if (phase !== 'review') void connect(); }} />
      {problem !== undefined && <p className="form-error" role="alert">{message ? tr(message[0], message[1])
        : tr('The recording operation failed. Captured data may be available in the working session.', '录制操作失败，已录制数据可能仍在工作会话中。')}</p>}
      {recovered.length > 0 && projectId && <div className="module-stack">
        <strong>{tr('Recover interrupted recordings', '恢复中断的录制')}</strong>
        {recovered.map(item => <div key={item.id} className="action-row"><small>{item.name}</small>
          <Button onClick={() => void publish(projectId, item.id, item.mime).then(() => setRefresh(value => value + 1), fail)}>
            {tr('Recover captured data', '恢复已录制数据')}</Button></div>)}
      </div>}
    </div>
  </Panel>} preview={referencePlayback ?? (preview?.getVideoTracks().length ? <Panel title={tr('Recording preview', '录制预览')} className="media-preview-panel">
    <div className="media-preview-stage"><video ref={player} muted autoPlay playsInline aria-label={tr('Live device preview', '实时设备预览')} /></div>
  </Panel> : <MediaPreviewPanel title={tr('Recording playback', '录制回放')} file={review ?? (ownsSession ? media : null)} tr={tr}
    compact={mode === 'microphone'} />)} />;
}
