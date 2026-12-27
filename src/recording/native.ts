import type { Overlay } from './capture';
import type { CameraSample } from './cameraPreview';

type Bridge = { invoke: (command: string, args: object) => Promise<unknown> };
const bridge = () => (window as Window & { __TAURI_INTERNALS__?: Bridge }).__TAURI_INTERNALS__;
export type ScreenSource = { id: string; title: string; kind: 'window' | 'monitor'; application: string | null; primary: boolean };

export async function screenSources(kind: ScreenSource['kind']) {
  return await bridge()?.invoke('recording_sources', { kind }) as ScreenSource[] | null | undefined;
}

export type NativeAction = 'prepare' | 'start' | 'pause' | 'stop' | 'sync' | 'status' | 'layout';
export async function nativeRecording(action: NativeAction, project: string, capture: string, source: ScreenSource | undefined,
  audio: boolean, system: boolean, overlay: Overlay, layout?: CameraSample[]) {
  return await bridge()?.invoke('recording_native', { request: { action, project, capture, source: source?.id, audio, system, ...overlay, layout } }) === true;
}

type Update = { phase: string; elapsed_ms: number; bar_compatible: boolean; chinese: boolean };
export async function recordingControls(update?: Update, conceal?: boolean) {
  return await bridge()?.invoke('recording_controls', { update, conceal }) as {
    conflicts: number[]; toolbar_safe: boolean; tray_failed: boolean; ready: boolean;
  } | undefined;
}
