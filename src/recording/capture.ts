import pcmWorklet from './pcmWorklet.js?url&no-inline';

export const captureFrameRate = 30;
export type CameraPosition = 'top-left' | 'top-right' | 'bottom-left' | 'bottom-right';
export type CameraSize = 'small' | 'medium' | 'large';
export type Overlay = { position: CameraPosition; size: CameraSize };

export function release(stream?: MediaStream) {
  stream?.getTracks().forEach(track => track.stop());
}

export function microphoneInput(deviceId: string) {
  return navigator.mediaDevices.getUserMedia({ audio: { deviceId: deviceId ? { exact: deviceId } : undefined,
    sampleRate: { ideal: 48000 }, channelCount: { ideal: 2 }, echoCancellation: false,
    noiseSuppression: false, autoGainControl: false }, video: false });
}

export function cameraInput(deviceId: string) {
  return navigator.mediaDevices.getUserMedia({ audio: false, video: { deviceId: deviceId ? { exact: deviceId } : undefined,
    width: { ideal: 1920 }, height: { ideal: 1080 }, frameRate: { ideal: captureFrameRate, max: captureFrameRate } } });
}

export function displayInput(surface?: 'monitor' | 'window') {
  const constraints = { video: { frameRate: { ideal: captureFrameRate, max: captureFrameRate }, cursor: 'always', displaySurface: surface },
    audio: false, systemAudio: 'exclude' };
  return navigator.mediaDevices.getDisplayMedia(constraints);
}

export function overlayBounds(width: number, height: number, aspect: number, overlay: Overlay) {
  const margin = Math.round(Math.min(width, height) * 0.035);
  const fraction = { small: 0.18, medium: 0.25, large: 0.34 }[overlay.size];
  const w = Math.min(width * fraction, (height - 2 * margin) * aspect);
  const h = w / aspect;
  return { x: overlay.position.endsWith('left') ? margin : width - margin - w,
    y: overlay.position.startsWith('top') ? margin : height - margin - h, w, h };
}

function silentVideo(stream: MediaStream) {
  const player = document.createElement('video');
  player.muted = true;
  player.playsInline = true;
  player.srcObject = stream;
  return player;
}

export function composite(canvas: HTMLCanvasElement, screen: MediaStream, camera: MediaStream, overlay: () => Overlay) {
  const ctx = canvas.getContext('2d', { alpha: false });
  if (!ctx) throw 'recording_encoding';
  const display = silentVideo(screen);
  const picture = silentVideo(camera);
  let timer: ReturnType<typeof setInterval> | undefined;
  let disposed = false;
  const ready = Promise.all([display.play(), picture.play()]).then(() => {
    if (disposed) return;
    canvas.width = display.videoWidth;
    canvas.height = display.videoHeight;
    if (!canvas.width || !canvas.height) throw 'recording_encoding';
    function draw() {
      if (display.readyState < 2 || picture.readyState < 2) return;
      ctx!.drawImage(display, 0, 0, canvas.width, canvas.height);
      const { x, y, w, h } = overlayBounds(canvas.width, canvas.height, picture.videoWidth / picture.videoHeight, overlay());
      ctx!.drawImage(picture, x, y, w, h);
    }
    draw();
    timer = setInterval(draw, 1000 / captureFrameRate);
  });
  return { ready, capture: () => canvas.captureStream(captureFrameRate), dispose: () => {
    disposed = true;
    clearInterval(timer);
    display.pause(); picture.pause(); display.srcObject = null; picture.srcObject = null;
  } };
}

export function audioGraph(tracks: MediaStreamTrack[]) {
  const sampleRate = tracks.length === 1 ? tracks[0].getSettings().sampleRate : 48000;
  const context = new AudioContext(sampleRate ? { sampleRate } : undefined);
  const channels = tracks.length === 1 && tracks[0].getSettings().channelCount === 1 ? 1 : 2;
  const bus = context.createGain();
  bus.channelCount = channels;
  bus.channelCountMode = 'explicit';
  for (const track of tracks) {
    const gain = context.createGain();
    gain.gain.value = tracks.length > 1 ? 0.5 : 1;
    context.createMediaStreamSource(new MediaStream([track])).connect(gain).connect(bus);
  }
  return { context, bus, channels };
}

export async function pcmRecorder(graph: ReturnType<typeof audioGraph>, data: (chunk: Blob) => void) {
  await graph.context.audioWorklet.addModule(pcmWorklet);
  await graph.context.resume();
  const node = new AudioWorkletNode(graph.context, 'voxora-pcm', { channelCount: graph.channels,
    channelCountMode: 'explicit', processorOptions: { channels: graph.channels } });
  graph.bus.connect(node).connect(graph.context.destination);
  let flush: (() => void) | undefined;
  node.port.onmessage = ({ data: message }) => {
    if (message === 'flushed') flush?.();
    else if (message instanceof ArrayBuffer) data(new Blob([message]));
  };
  return { start: () => node.port.postMessage('record'), pause: () => node.port.postMessage('pause'),
    resume: () => node.port.postMessage('record'), stop: () => new Promise<void>((resolve, reject) => {
      const timeout = setTimeout(() => reject('recording_encoding'), 3000);
      flush = () => { clearTimeout(timeout); resolve(); };
      node.port.postMessage('flush');
    }) };
}

export function wavHeader(rate: number, channels: number) {
  const bytes = new ArrayBuffer(44);
  const view = new DataView(bytes);
  const label = (offset: number, value: string) => [...value].forEach((char, index) => view.setUint8(offset + index, char.charCodeAt(0)));
  label(0, 'RIFF'); label(8, 'WAVEfmt '); label(36, 'data');
  view.setUint32(16, 16, true); view.setUint16(20, 1, true); view.setUint16(22, channels, true);
  view.setUint32(24, rate, true); view.setUint32(28, rate * channels * 2, true);
  view.setUint16(32, channels * 2, true); view.setUint16(34, 16, true);
  return new Blob([bytes]);
}

export function videoRecorder(stream: MediaStream, data: (chunk: Blob) => void, failure: () => void, companion = false) {
  const hasAudio = stream.getAudioTracks().length > 0;
  const candidates = hasAudio ? ['video/mp4;codecs=avc1.42001f,mp4a.40.2', 'video/webm;codecs=vp8,opus'] :
    ['video/mp4;codecs=avc1.42001f', 'video/webm;codecs=vp8'];
  const pixels = stream.getVideoTracks()[0].getSettings();
  const bitrate = Math.min(24_000_000, Math.max(3_000_000, Math.round((pixels.width ?? 1920) * (pixels.height ?? 1080) * 4)));
  let recorder: MediaRecorder | undefined;
  let mime: string | undefined;
  for (const candidate of companion ? candidates.slice(1) : candidates) {
    if (!MediaRecorder.isTypeSupported(candidate)) continue;
    try {
      recorder = new MediaRecorder(stream, { mimeType: candidate, videoBitsPerSecond: bitrate, audioBitsPerSecond: 192000 });
      mime = candidate;
      break;
    } catch { /* Try the other supported container if the encoder cannot be created. */ }
  }
  if (!recorder || !mime) throw 'recording_encoding';
  recorder.ondataavailable = event => data(event.data);
  recorder.onerror = failure;
  const active = recorder;
  const stopped = new Promise<void>(resolve => { active.onstop = () => resolve(); });
  return { mime: (active.mimeType || mime).split(';')[0], start: () => active.start(500), pause: () => active.pause(), resume: () => active.resume(),
    stop: async () => {
      if (active.state !== 'inactive') active.stop();
      let timeout: ReturnType<typeof setTimeout> | undefined;
      try {
        await Promise.race([stopped, new Promise<never>((_, reject) => {
          timeout = setTimeout(() => reject('recording_encoding'), 8000);
        })]);
      } finally { clearTimeout(timeout); }
    } };
}
