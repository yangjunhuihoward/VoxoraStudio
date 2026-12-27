import { useEffect, useRef, useState, type RefObject } from 'react';
import { useProject } from '../project';
import { projectCall, type Asset, type Capture } from '../projectClient';
import type { RecordingAccessFailure } from '../modules/RecordingPermissionRecovery';
import { audioGraph, cameraInput, composite, displayInput, microphoneInput, pcmRecorder, release, videoRecorder, wavHeader, type Overlay } from './capture';
import { nativeRecording, recordingControls, screenSources, type NativeAction, type ScreenSource } from './native';
import { startCameraPreview, type CameraSample } from './cameraPreview';

export type Sources = { screen: boolean; camera: boolean; microphone: boolean; system: boolean };
export type RecordingPhase = 'idle' | 'preparing' | 'recording' | 'paused' | 'finalizing' | 'completed' | 'failed';
type Inputs = Partial<Record<'display' | 'camera' | 'microphone', MediaStream>>;
type Recorder = { start: () => void; pause: () => void; resume: () => void; stop: () => Promise<void> };
type Take = { id: string; project: string; expectAudio: boolean; offset: number; buffered: number; pending: Promise<void>;
  problem?: unknown; recorder?: Recorder; cleanup: () => void;
  screen?: (action: NativeAction, layout?: CameraSample[]) => Promise<boolean>;
  cameraPreview?: Awaited<ReturnType<typeof startCameraPreview>> };

const overlay: Overlay = { position: 'bottom-right', size: 'medium' };

function base64(bytes: Uint8Array) {
  let value = '';
  for (let index = 0; index < bytes.length; index += 8192) value += String.fromCharCode(...bytes.subarray(index, index + 8192));
  return btoa(value);
}

export function useUnifiedRecording(visible: boolean, canvas: RefObject<HTMLCanvasElement | null>, chinese: boolean) {
  const { native } = useProject();
  const project = native.workspace === 'live:unified' ? native.active?.info.id : undefined;
  const [sources, setSources] = useState<Sources>({ screen: true, camera: false, microphone: true, system: false });
  const [inputs, setInputs] = useState<Inputs>({});
  const inputRef = useRef<Inputs>({});
  const [devices, setDevices] = useState<MediaDeviceInfo[]>([]);
  const [camera, setCamera] = useState('');
  const [mic, setMic] = useState('');
  const [phase, setPhase] = useState<RecordingPhase>('idle');
  const [opening, setOpening] = useState(false);
  const [problem, setProblem] = useState<unknown>();
  const [failure, setFailure] = useState<RecordingAccessFailure>();
  const [recording, setRecording] = useState<Asset>();
  const [captures, setCaptures] = useState<Capture[]>([]);
  const [seconds, setSeconds] = useState(0);
  const [monitors, setMonitors] = useState<ScreenSource[] | null>();
  const [monitorId, setMonitorId] = useState('');
  const [previewUnavailable, setPreviewUnavailable] = useState(false);
  const [controls, setControls] = useState<Awaited<ReturnType<typeof recordingControls>>>();
  const clock = useRef({ start: 0, total: 0 });
  const take = useRef<Take>(undefined);
  const operation = useRef(false);
  const phaseRef = useRef<RecordingPhase>('idle');
  const visibleRef = useRef(visible);
  visibleRef.current = visible;
  const micTimer = useRef<ReturnType<typeof setTimeout>>(undefined);
  const mixer = useRef<ReturnType<typeof composite>>(undefined);
  const active = ['preparing', 'recording', 'paused', 'finalizing'].includes(phase);
  const playable = recording?.availability === 'ready';
  const browserScreen = monitors === null && !sources.system;
  const monitor = monitors?.find(source => source.id === monitorId) ?? monitors?.find(source => source.primary) ?? monitors?.[0];
  const target = sources.screen && !browserScreen ? monitor : undefined;
  const screenReady = !sources.screen || !!monitor || browserScreen && !!navigator.mediaDevices?.getDisplayMedia;

  useEffect(() => {
    if (!visible || !sources.screen || !native.available || !native.desktop || active) return;
    let cancelled = false;
    const refresh = () => void screenSources('monitor').then(rows => {
      if (!cancelled) setMonitors(rows ?? null);
    }, error => { if (!cancelled) setProblem(error); });
    refresh();
    window.addEventListener('focus', refresh);
    return () => { cancelled = true; window.removeEventListener('focus', refresh); };
  }, [visible, sources.screen, native.available, native.desktop, active]);

  function transition(next: RecordingPhase) { phaseRef.current = next; setPhase(next); }
  function updateInputs(next: Inputs) { inputRef.current = next; setInputs(next); }
  function closeInputs() { Object.values(inputRef.current).forEach(release); updateInputs({}); clearTimeout(micTimer.current); }
  async function enumerate() {
    try { setDevices(await navigator.mediaDevices.enumerateDevices()); } catch { /* The default device is still available for permission requests. */ }
  }
  useEffect(() => {
    if (!visible) return;
    void enumerate();
    const changed = () => void enumerate();
    navigator.mediaDevices?.addEventListener('devicechange', changed);
    return () => navigator.mediaDevices?.removeEventListener('devicechange', changed);
  }, [visible]);
  useEffect(() => {
    if (!project || !native.available || !visible) return;
    let current = true;
    void projectCall('captures', { project }).then(rows => {
      if (current) setCaptures(rows.filter(item => item.id !== take.current?.id));
    }, () => {});
    return () => { current = false; };
  }, [project, native.available, visible]);
  useEffect(() => {
    if (project && !recording && phaseRef.current === 'idle' && native.selected &&
        ['video/mp4', 'audio/wav'].includes(native.selected.mime)) {
      setRecording(native.selected); transition('completed');
    }
  }, [project, native.selected, recording]);
  useEffect(() => {
    if (!visible && !active) closeInputs();
  }, [visible, active]);
  useEffect(() => () => { Object.values(inputRef.current).forEach(release); clearTimeout(micTimer.current); }, []);
  useEffect(() => {
    if (phase !== 'recording') return;
    const timer = setInterval(() => setSeconds((clock.current.total + performance.now() - clock.current.start) / 1000), 150);
    return () => clearInterval(timer);
  }, [phase]);
  useEffect(() => {
    if (!native.desktop) return;
    void recordingControls({ phase, elapsed_ms: Math.round(seconds * 1000),
      bar_compatible: !sources.screen || !!target, chinese }).then(setControls, () => {});
    const retry = setTimeout(() => void recordingControls().then(setControls, () => {}), 1000);
    return () => clearTimeout(retry);
  }, [phase, native.desktop, chinese, sources.screen, target?.kind]);
  useEffect(() => {
    const preview = take.current?.cameraPreview;
    if (phase !== 'recording' || !preview) return;
    const timer = setTimeout(() => {
      void preview.ready().then(ready => setPreviewUnavailable(!ready), () => {});
    }, 4500);
    return () => clearTimeout(timer);
  }, [phase]);
  useEffect(() => {
    if (phase !== 'recording' || !take.current?.screen) return;
    const poll = setInterval(() => void take.current?.screen?.('status').then(running => {
      if (!running && phaseRef.current === 'recording' && !operation.current) void stop('capture_ended');
    }, problem => { if (phaseRef.current === 'recording' && !operation.current) void stop(problem); }), 1000);
    return () => clearInterval(poll);
  }, [phase]);
  useEffect(() => {
    if (!inputs.display || !inputs.camera || !sources.screen || !sources.camera || !canvas.current) return;
    const combined = composite(canvas.current, inputs.display, inputs.camera, () => overlay);
    mixer.current = combined;
    void combined.ready.catch(() => setProblem('recording_encoding'));
    return () => { combined.dispose(); mixer.current = undefined; };
  }, [inputs.display, inputs.camera, sources.screen, sources.camera, canvas]);

  function watch(key: keyof Inputs, stream: MediaStream) {
    release(inputRef.current[key]);
    updateInputs({ ...inputRef.current, [key]: stream });
    for (const track of stream.getTracks()) track.addEventListener('ended', () => {
      if (inputRef.current[key] !== stream) return;
      if (phaseRef.current === 'recording' || phaseRef.current === 'paused') void stop('capture_ended');
      else if (phaseRef.current !== 'preparing' && phaseRef.current !== 'finalizing') {
        release(stream); updateInputs({ ...inputRef.current, [key]: undefined }); setProblem('capture_ended');
      }
    }, { once: true });
    void enumerate();
    return stream;
  }
  async function open(key: keyof Inputs, callback: () => Promise<MediaStream>) {
    try {
      const stream = await callback();
      if (!visibleRef.current) { release(stream); return; }
      if (!stream.getTracks().length) { release(stream); throw 'capture_ended'; }
      return watch(key, stream);
    } catch (error) {
      if (error instanceof DOMException) setFailure({ source: key === 'display' ? 'screen' : key, error: error.name });
      else setProblem(error);
    }
  }
  function clear(key: keyof Inputs) {
    release(inputRef.current[key]); updateInputs({ ...inputRef.current, [key]: undefined });
  }
  function toggle(source: keyof Sources, on: boolean) {
    if (active || opening) return;
    setSources(previous => ({ ...previous, [source]: on }));
    setProblem(undefined); setFailure(undefined);
    if (source === 'screen') clear('display');
    if (!on && (source === 'camera' || source === 'microphone')) clear(source);
  }
  async function shareDisplay() {
    return open('display', async () => {
      const wanted = sources.screen ? 'monitor' : undefined;
      const stream = await displayInput(wanted);
      const actual = stream.getVideoTracks()[0]?.getSettings().displaySurface;
      if (wanted && actual && actual !== wanted) { release(stream); throw 'capture_wrong_surface'; }
      return stream;
    });
  }
  async function previewDevice(key: keyof Inputs) {
    if (operation.current || active) return;
    operation.current = true; setOpening(true); setProblem(undefined); setFailure(undefined);
    try {
      if (key === 'camera') await open(key, () => cameraInput(camera));
      if (key === 'microphone') {
        clearTimeout(micTimer.current);
        if (await open(key, () => microphoneInput(mic))) micTimer.current = setTimeout(() => {
          if (phaseRef.current !== 'recording' && phaseRef.current !== 'paused' && phaseRef.current !== 'preparing') clear('microphone');
        }, 10_000);
      }
    } catch (error) { setProblem(error); }
    finally { operation.current = false; setOpening(false); }
  }
  async function refreshCaptures(id: string) {
    try { setCaptures(await projectCall('captures', { project: id })); } catch { /* Reopening the studio retries the catalog read. */ }
  }
  function write(owner: Take, chunk: Blob) {
    if (!chunk.size || owner.problem) return;
    owner.buffered += chunk.size;
    if (owner.buffered > 32 * 1024 * 1024) {
      void stop('recording_backpressure');
      return;
    }
    owner.pending = owner.pending.then(async () => {
      if (owner.problem) return;
      for (let start = 0; start < chunk.size; start += 512 * 1024) {
        const bytes = new Uint8Array(await chunk.slice(start, start + 512 * 1024).arrayBuffer());
        const result = await projectCall('capture_chunk', { project: owner.project, capture: owner.id,
          offset: owner.offset, data: base64(bytes) });
        owner.offset = result.offset;
      }
    }).catch(error => { owner.problem = error; void stop(error); }).finally(() => { owner.buffered -= chunk.size; });
  }
  async function publish(id: string, capture: string, expectAudio: boolean, canonical: boolean) {
    const records = await projectCall('finish_capture', { project: id, capture, canonical, expect_audio: expectAudio });
    const result = records.find(asset => asset.id === capture && asset.availability === 'ready');
    if (!result) throw 'media_missing';
    native.attachMedia(id, records, result.id);
    setRecording(result); transition('completed');
  }
  async function start() {
    if (!visibleRef.current || !project || !native.available || native.busy || operation.current || active || !Object.values(sources).some(Boolean)) return;
    if (captures.length) { setProblem('capture_active'); return; }
    if (!screenReady) { setProblem('capture_choose_source'); return; }
    operation.current = true; transition('preparing'); native.protectCapture(true);
    setSeconds(0); setPreviewUnavailable(false);
    clearTimeout(micTimer.current); setProblem(undefined); setFailure(undefined);
    let cleanup = () => {};
    let encoderStarted = false;
    try {
      if (sources.screen && !target && !inputRef.current.display?.active && !await shareDisplay()) {
        transition('idle'); native.protectCapture(false); return;
      }
      if (sources.camera && !inputRef.current.camera?.active && !await open('camera', () => cameraInput(camera))) throw undefined;
      if (sources.microphone && !inputRef.current.microphone?.active && !await open('microphone', () => microphoneInput(mic))) throw undefined;
      const capture = inputRef.current;
      const tracks = sources.microphone ? capture.microphone?.getAudioTracks() ?? [] : [];
      if (tracks.length !== Number(sources.microphone) || tracks.some(track => track.readyState !== 'live')) throw 'capture_ended';
      const video = (!target && sources.screen) || sources.camera;
      let composited: MediaStream | undefined;
      const useGraph = tracks.length && (!video || tracks.length > 1);
      const graph = useGraph ? audioGraph(tracks) : undefined;
      let destination: MediaStreamAudioDestinationNode | undefined;
      cleanup = () => { release(composited); release(destination?.stream); void graph?.context.close().catch(() => {}); };
      let owner: Take | undefined;
      const data = (chunk: Blob) => { if (owner) write(owner, chunk); };
      let recorder: Recorder | undefined;
      let mime: string;
      if (video) {
        if (!target && sources.screen && sources.camera) {
          // The preview canvas is also the encoder's video input.
          for (let attempt = 0; !mixer.current && attempt < 30; attempt++) await new Promise(resolve => setTimeout(resolve, 50));
          const combined = mixer.current;
          if (!combined) throw 'recording_encoding';
          await combined.ready;
          composited = combined.capture();
        }
        const primary = (composited ?? (sources.screen && !target ? capture.display : capture.camera))?.getVideoTracks()[0];
        if (!primary || primary.readyState !== 'live') throw 'capture_ended';
        if (graph) {
          await graph.context.resume();
          destination = graph.context.createMediaStreamDestination(); graph.bus.connect(destination);
        }
        const media = videoRecorder(new MediaStream([primary, ...(destination?.stream.getAudioTracks() ?? tracks)]), data,
          () => void stop('recording_encoding'), !!target);
        recorder = media; mime = media.mime;
      } else if (graph) {
        recorder = await pcmRecorder(graph, data); mime = 'audio/wav';
      } else if (target) mime = 'video/mp4';
      else if (sources.system) mime = 'audio/wav';
      else throw 'capture_ended';
      const { id } = await projectCall('begin_capture', { project, mime });
      const screen = target || sources.system ? (action: NativeAction, layout?: CameraSample[]) =>
        nativeRecording(action, project, id, target, tracks.length > 0, sources.system, overlay, layout) : undefined;
      owner = { id, project, expectAudio: tracks.length > 0 || sources.system, offset: 0, buffered: 0, pending: Promise.resolve(), recorder, cleanup, screen };
      take.current = owner;
      if (screen && !await screen('prepare')) throw 'recording_encoding';
      if (sources.screen && sources.camera) {
        const track = capture.camera?.getVideoTracks()[0];
        if (target && track) owner.cameraPreview = await startCameraPreview(target.id, track, chinese).catch(() => undefined);
        setPreviewUnavailable(!owner.cameraPreview);
      }
      if (sources.screen) await recordingControls(undefined, true);
      if (screen && !await screen('start')) throw 'native_screen_start_failed';
      if (!video && graph) write(owner, wavHeader(graph.context.sampleRate, graph.channels));
      setRecording(undefined);
      recorder?.start();
      encoderStarted = !!recorder;
      if (screen) await screen('sync');
      clock.current = { start: performance.now(), total: 0 };
      await owner.cameraPreview?.begin().catch(() => setPreviewUnavailable(true));
      transition('recording');
    } catch (error) {
      await Promise.allSettled([
        encoderStarted ? take.current?.recorder?.stop() : undefined,
        take.current?.screen?.('stop'),
        take.current?.cameraPreview?.finish(),
      ]);
      cleanup(); closeInputs(); setProblem(error); transition('failed'); native.protectCapture(false);
      take.current = undefined; void refreshCaptures(project);
    } finally { operation.current = false; }
  }
  async function stop(reason?: unknown) {
    const owner = take.current;
    if (!owner || operation.current || !['recording', 'paused'].includes(phaseRef.current)) return;
    if (phaseRef.current === 'recording') clock.current.total += performance.now() - clock.current.start;
    setSeconds(clock.current.total / 1000); transition('finalizing');
    if (reason) setProblem(reason);
    try {
      const [screen, media, preview] = await Promise.allSettled([owner.screen?.('stop'), owner.recorder?.stop(), owner.cameraPreview?.finish()]);
      owner.cleanup(); closeInputs();
      await owner.pending;
      for (const result of [screen, media]) if (result.status === 'rejected') throw result.reason;
      try {
        if (preview.status === 'fulfilled' && preview.value?.length) await owner.screen?.('layout', preview.value);
      } catch { setPreviewUnavailable(true); }
      await publish(owner.project, owner.id, owner.expectAudio, true);
      if (owner.problem) setProblem(owner.problem);
    } catch (error) { setProblem(owner.problem ?? error); transition('failed'); }
    finally { owner.cleanup(); closeInputs(); take.current = undefined; native.protectCapture(false); await refreshCaptures(owner.project); }
  }
  async function pauseOrResume() {
    const owner = take.current;
    if (!owner || operation.current || !['paused', 'recording'].includes(phaseRef.current)) return;
    operation.current = true;
    let error: unknown;
    try {
      if (phaseRef.current === 'recording') {
        owner.recorder?.pause(); clock.current.total += performance.now() - clock.current.start; setSeconds(clock.current.total / 1000); transition('paused');
        await Promise.all([owner.screen?.('pause'), owner.cameraPreview?.pause().catch(() => setPreviewUnavailable(true))]);
      } else if (phaseRef.current === 'paused') {
        if (owner.screen && !await owner.screen('start')) throw 'native_screen_start_failed';
        owner.recorder?.resume();
        if (owner.screen) await owner.screen('sync');
        clock.current.start = performance.now(); transition('recording');
        await owner.cameraPreview?.begin().catch(() => setPreviewUnavailable(true));
      }
    } catch (failure) { error = failure ?? 'recording_encoding'; }
    finally { operation.current = false; }
    if (error) void stop(error);
  }
  useEffect(() => {
    const begin = () => { if (visible && (!sources.screen && !sources.camera || native.available)) void start(); };
    const pause = () => void pauseOrResume();
    const finish = () => void stop();
    window.addEventListener('voxora-recorder-start', begin);
    window.addEventListener('voxora-recorder-pause', pause);
    window.addEventListener('voxora-recorder-stop', finish);
    return () => {
      window.removeEventListener('voxora-recorder-start', begin);
      window.removeEventListener('voxora-recorder-pause', pause);
      window.removeEventListener('voxora-recorder-stop', finish);
    };
  });
  async function recover(capture: Capture, discard: boolean) {
    if (!project || operation.current || active) return;
    operation.current = true; transition('finalizing'); native.protectCapture(true); setProblem(undefined);
    try {
      if (discard) { await projectCall('discard_capture', { project, capture: capture.id }); transition('idle'); }
      else await publish(project, capture.id, false, true);
    } catch (error) { setProblem(error); transition('failed'); }
    finally { operation.current = false; native.protectCapture(false); await refreshCaptures(project); }
  }
  async function discardRecording() {
    if (!recording || !project || active) return;
    try {
      await native.mediaAction('remove', recording);
      if ((await projectCall('media', { project })).some(asset => asset.id === recording.id)) return;
      setRecording(undefined); transition('idle');
    } catch (error) { setProblem(error); }
  }
  return { native, project, sources, inputs, devices, camera, mic, phase, active, opening, failure, problem, recording: playable ? recording : undefined,
    captures, seconds, toggle, previewDevice, start, stop, pauseOrResume, recover, discardRecording, target, controls,
    screenReady, browserScreen, monitor, monitors: monitors ?? [], chooseMonitor: setMonitorId, previewUnavailable,
    chooseCamera: (id: string) => { setCamera(id); clear('camera'); }, chooseMic: (id: string) => { setMic(id); clear('microphone'); } };
}
