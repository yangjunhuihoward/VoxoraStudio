import { useEffect, useState } from 'react';
import { Button } from '@fluentui/react-components';
import { recordingPermission, type RecordingDevice, type RecordingPermissionStatus } from '../projectClient';
import type { Translate } from '../ui';

export type RecordingAccessFailure = { source: RecordingDevice | 'screen'; error: string };

function accessMessage(tr: Translate, { source, error }: RecordingAccessFailure) {
  const device = source === 'microphone' ? tr('microphone', '麦克风')
    : source === 'camera' ? tr('camera', '摄像头') : tr('screen', '屏幕');
  if (error === 'NotAllowedError' || error === 'SecurityError') {
    if (source === 'screen') return tr('Screen selection was cancelled or screen sharing was blocked.',
      '屏幕选择已取消，或屏幕共享被阻止。');
    return source === 'microphone' ? tr('Microphone access was denied.', '麦克风访问被拒绝。')
      : tr('Camera access was denied.', '摄像头访问被拒绝。');
  }
  if (error === 'NotFoundError' || error === 'OverconstrainedError') {
    return tr(`The selected ${device} is unavailable. Choose another device or use the system default.`,
      `所选${device}不可用。请选择其他设备或使用系统默认设备。`);
  }
  if (error === 'NotReadableError' || error === 'AbortError') {
    return tr(`The ${device} could not be opened. Check whether another app is using it.`,
      `无法打开${device}。请检查是否被其他应用占用。`);
  }
  if (error === 'InvalidStateError') return tr('Use Retry Permission from the active Voxora Studio window.',
    '请在活动的 Voxora Studio 窗口中选择“重试权限”。');
  return tr(`Access to the ${device} could not be started.`, `无法开始访问${device}。`);
}

function DeviceRecovery({ tr, device, status, denied, busy, onStatus }: {
  tr: Translate; device: RecordingDevice; status?: RecordingPermissionStatus; denied: boolean;
  busy: boolean; onStatus: (status: RecordingPermissionStatus) => void;
}) {
  const [pending, setPending] = useState(false);
  const [message, setMessage] = useState<'reset' | 'reset_error' | 'settings_error'>();
  const microphone = device === 'microphone';
  const label = microphone ? tr('Microphone', '麦克风') : tr('Camera', '摄像头');

  async function act(action: 'reset_denial' | 'open_windows_settings') {
    setPending(true);
    setMessage(undefined);
    try {
      const result = await recordingPermission(device, action);
      if (action === 'reset_denial') { onStatus(result); setMessage('reset'); }
    } catch {
      setMessage(action === 'reset_denial' ? 'reset_error' : 'settings_error');
    } finally { setPending(false); }
  }

  return <div className="module-stack">
    {status?.profile_denied && <p>{tr(`Voxora Studio’s WebView profile saved a ${label.toLowerCase()} denial.`,
      `Voxora Studio 的 WebView 已保存${label}拒绝记录。`)}</p>}
    {(status?.windows_blocked || (denied && !status?.profile_denied)) && <p>
      {status?.windows_blocked ? tr(`Windows reports that ${label.toLowerCase()} access is blocked.`,
        `Windows 报告${label}访问被阻止。`) : null}{' '}
      {microphone ? tr('In Windows Privacy & security → Microphone, check Microphone access and Let desktop apps access your microphone.',
        '在 Windows“隐私和安全性 → 麦克风”中，检查“麦克风访问权限”和“允许桌面应用访问麦克风”。')
        : tr('In Windows Privacy & security → Camera, check Camera access and Let desktop apps access your camera.',
          '在 Windows“隐私和安全性 → 摄像头”中，检查“摄像头访问权限”和“允许桌面应用访问摄像头”。')}
    </p>}
    <div className="action-row">
      {status?.profile_denied && <Button disabled={busy || pending} onClick={() => void act('reset_denial')}>
        {microphone ? tr('Reset Microphone Denial', '重置麦克风拒绝') : tr('Reset Camera Denial', '重置摄像头拒绝')}
      </Button>}
      {(denied || status?.windows_blocked) && <Button disabled={busy || pending}
        aria-label={tr(`Open Windows Privacy Settings for ${label.toLowerCase()}`, `打开 Windows 的${label}隐私设置`)}
        onClick={() => void act('open_windows_settings')}>{tr('Open Windows Privacy Settings', '打开 Windows 隐私设置')}</Button>}
    </div>
    {message === 'reset' && <p role="status">{tr('The saved denial was cleared. Select Retry Permission and respond to the prompt.',
      '已清除保存的拒绝记录。请选择“重试权限”，并在提示中作出选择。')}</p>}
    {message === 'reset_error' && <p role="alert">{tr('The WebView permission could not be reset. Check for a WebView2 Runtime update.',
      '无法重置 WebView 权限。请检查 WebView2 运行时更新。')}</p>}
    {message === 'settings_error' && <p role="alert">{tr('Windows Settings could not open. Open Privacy & security from the Start menu.',
      '无法打开 Windows 设置。请从“开始”菜单打开“隐私和安全性”。')}</p>}
  </div>;
}

export function RecordingPermissionRecovery({ tr, desktop, devices, visible, busy, failure, retry }: {
  tr: Translate; desktop: boolean; devices: RecordingDevice[]; visible: boolean; busy: boolean;
  failure?: RecordingAccessFailure; retry: (source?: RecordingAccessFailure['source']) => void;
}) {
  const [statuses, setStatuses] = useState<Partial<Record<RecordingDevice, RecordingPermissionStatus>>>({});
  const [reset, setReset] = useState<RecordingDevice>();
  const inspectCamera = devices.includes('camera');
  useEffect(() => {
    if (!desktop || !visible) return;
    let cancelled = false;
    const inspect = () => {
      const list: RecordingDevice[] = inspectCamera ? ['microphone', 'camera'] : ['microphone'];
      for (const device of list) void recordingPermission(device, 'inspect').then(status => {
        if (!cancelled) setStatuses(previous => ({ ...previous, [device]: status }));
      }, () => {});
    };
    inspect();
    window.addEventListener('focus', inspect);
    return () => { cancelled = true; window.removeEventListener('focus', inspect); };
  }, [desktop, visible, inspectCamera, failure]);

  const denial = failure?.error === 'NotAllowedError' || failure?.error === 'SecurityError';
  const affected = devices.filter(device => reset === device || statuses[device]?.profile_denied || statuses[device]?.windows_blocked
    || (denial && failure?.source === device));
  if (!failure && !affected.length) return null;
  return <div className="module-stack" aria-label={tr('Recording permission recovery', '录制权限恢复')}>
    {failure && <p role="alert" className="form-error">{accessMessage(tr, failure)}</p>}
    {!desktop && denial && failure?.source !== 'screen' && <p>
      {tr('Check the microphone or camera permission for this site in your browser, then retry.',
        '请检查浏览器中此网站的麦克风或摄像头权限，然后重试。')}</p>}
    {desktop && affected.map(device => <DeviceRecovery key={device} tr={tr} device={device}
      status={statuses[device]} denied={Boolean(denial && failure?.source === device)} busy={busy}
      onStatus={status => { setReset(device); setStatuses(previous => ({ ...previous, [device]: status })); }} />)}
    <Button className="justify-self-start" disabled={busy} onClick={() => {
      const source = failure?.source ?? reset ?? affected[0];
      setReset(undefined);
      retry(source);
    }}>
      {tr('Retry Permission', '重试权限')}</Button>
  </div>;
}
