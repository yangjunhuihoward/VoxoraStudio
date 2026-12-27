export type CameraSample = [number, number, number, number];

type PreviewBridge = {
  invoke: <T>(command: string, args: object) => Promise<T>;
  metadata?: { currentWindow?: { label: string } };
};
const bridge = () => (window as Window & { __TAURI_INTERNALS__?: PreviewBridge }).__TAURI_INTERNALS__;
export const isCameraPreview = () => bridge()?.metadata?.currentWindow?.label === 'camera-preview';
export const cameraRequest = <T = boolean>(action: string, args: object = {}) =>
  bridge()!.invoke<T>('camera_preview', { request: { action, ...args } });

export function cameraLink(token: string, sender: boolean) {
  const channel = new BroadcastChannel(`voxora-camera-${token}`);
  const peer = new RTCPeerConnection({ iceServers: [] });
  const remoteCandidates: RTCIceCandidateInit[] = [];
  let requested = false;
  peer.onicecandidate = ({ candidate }) => {
    if (candidate) channel.postMessage({ sender, candidate: candidate.toJSON() });
  };
  function negotiate(track?: MediaStreamTrack, video?: HTMLVideoElement) {
    if (track) peer.addTrack(track, new MediaStream([track]));
    if (video) peer.ontrack = ({ streams }) => { video.srcObject = streams[0] ?? null; };
    channel.onmessage = async ({ data }) => {
      if (data.sender === sender) return;
      try {
        if (data.request && sender && !requested) {
          requested = true;
          await peer.setLocalDescription(await peer.createOffer());
          channel.postMessage({ sender, description: peer.localDescription?.toJSON() });
        } else if (data.description) {
          await peer.setRemoteDescription(data.description);
          for (const candidate of remoteCandidates.splice(0)) await peer.addIceCandidate(candidate);
          if (!sender) {
            await peer.setLocalDescription(await peer.createAnswer());
            channel.postMessage({ sender, description: peer.localDescription?.toJSON() });
          }
        } else if (data.candidate) {
          if (peer.remoteDescription) await peer.addIceCandidate(data.candidate);
          else remoteCandidates.push(data.candidate);
        }
      } catch { /* A closed connection or unavailable preview does not stop recording. */ }
    };
    if (!sender) channel.postMessage({ sender, request: true });
  }
  return { negotiate, close: () => { channel.close(); peer.close(); } };
}

export async function startCameraPreview(monitor: string, track: MediaStreamTrack, chinese: boolean) {
  const token = crypto.randomUUID();
  const link = cameraLink(token, true);
  const { width, height } = track.getSettings();
  try {
    link.negotiate(track);
    if (await cameraRequest('open', { monitor, token, aspect: width && height ? width / height : 16 / 9, chinese })) {
      return {
        begin: () => cameraRequest('begin'),
        pause: () => cameraRequest('pause'),
        ready: () => cameraRequest('status'),
        finish: async () => {
          try { return await cameraRequest<CameraSample[]>('finish'); }
          finally { link.close(); }
        },
      };
    }
  } catch {
    await cameraRequest('finish').catch(() => {});
  }
  link.close();
}
