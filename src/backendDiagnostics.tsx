import { createContext, useContext, useEffect, useState, type ReactNode } from 'react';
import { fetchBackendSnapshot, type BackendSnapshot } from './backendClient';
import { OverflowText, type Translate } from './ui';

const BackendContext = createContext<BackendSnapshot>({ state: 'browser', data: null });

export function BackendProvider({ children }: { children: ReactNode }) {
  // Tauri injects this transport in desktop mode. The browser never contacts a local service.
  const bridge = (window as Window & {
    __TAURI_INTERNALS__?: { invoke: (command: 'backend_snapshot') => Promise<unknown> };
  }).__TAURI_INTERNALS__;
  const [snapshot, setSnapshot] = useState<BackendSnapshot>({ state: bridge ? 'starting' : 'browser', data: null });

  useEffect(() => {
    if (!bridge) return;
    let disposed = false;
    let timer: ReturnType<typeof setTimeout>;
    const refresh = async () => {
      const next = await fetchBackendSnapshot(command => bridge.invoke(command));
      if (disposed) return;
      setSnapshot(next);
      timer = setTimeout(refresh, 1000);
    };
    void refresh();
    return () => { disposed = true; clearTimeout(timer); };
  }, [bridge]);

  return <BackendContext.Provider value={snapshot}>{children}</BackendContext.Provider>;
}

export const useBackend = () => useContext(BackendContext);

export function backendLabel(tr: Translate, state: BackendSnapshot['state']) {
  switch (state) {
    case 'browser': return tr('Browser mode', '浏览器模式');
    case 'starting': return tr('Local backend starting', '本地后端正在启动');
    case 'connected': return tr('Local backend connected', '本地后端已连接');
    case 'disconnected': return tr('Local backend disconnected', '本地后端已断开');
    case 'error': return tr('Local backend error', '本地后端错误');
  }
}

function issue(tr: Translate, detail?: string) {
  switch (detail) {
    case 'python_missing': return tr('Set up the voxora-core development environment.', '请配置 voxora-core 开发环境。');
    case 'launch_failed': return tr('The local core executable could not start. Verify the installation.', '本地核心程序无法启动。请检查安装。');
    case 'bootstrap_failed': return tr('The local core exited during initialization. Check the installation and storage permissions.', '本地核心在初始化期间退出。请检查安装和存储权限。');
    case 'ownership_failed': return tr('Windows could not assign the core to this application session.', 'Windows 无法将后端分配给当前应用会话。');
    case 'readiness_timeout': return tr('The core did not become ready in time. Check the local core log.', '后端启动超时。请查看本地后端日志。');
    default: return tr('See the local core log for startup and connection details.', '请查看本地后端日志以了解启动与连接详情。');
  }
}

const gib = (value: number) => `${(value / 2 ** 30).toLocaleString(undefined, { maximumFractionDigits: 1 })} GiB`;

export function HardwareDetails({ tr }: { tr: Translate }) {
  const snapshot = useBackend();
  const { data, state, detail } = snapshot;
  const unknown = tr('Unknown', '未知');
  if (state === 'browser') return <dl className="detail-list">
    <dt>{tr('Runtime', '运行环境')}</dt><dd>{tr('Web browser', '网页浏览器')}</dd>
    <dt>{tr('Browser language', '浏览器语言')}</dt><dd>{navigator.language}</dd>
    <dt>{tr('Logical processors reported', '报告的逻辑处理器')}</dt><dd>{navigator.hardwareConcurrency || unknown}</dd>
  </dl>;
  if (!data) return <p>{backendLabel(tr, state)} {detail && issue(tr, detail)}</p>;
  const { system, hardware } = data;
  const available = (value: boolean | null | undefined) => value === true ? tr('Detected', '已检测到') :
    value === false ? tr('Unavailable', '不可用') : unknown;
  return <dl className="detail-list">
    <dt>{tr('Core status', '核心状态')}</dt><dd>{backendLabel(tr, state)}</dd>
    <dt>{tr('System', '系统')}</dt><dd>{system.os} {system.os_version} · {system.architecture}</dd>
    <dt>Python</dt><dd>{system.python}</dd>
    <dt>{tr('CPU', '处理器')}</dt><dd>{hardware.cpu ?? unknown}</dd>
    <dt>{tr('Physical / logical cores', '物理核心 / 逻辑处理器')}</dt><dd>{hardware.physical_cores ?? unknown} / {hardware.logical_cores ?? unknown}</dd>
    <dt>{tr('RAM total / available', '总内存 / 可用内存')}</dt><dd>{gib(hardware.ram_total_bytes)} / {gib(hardware.ram_available_bytes)}</dd>
    <dt>GPU</dt><dd>{hardware.gpus === null ? unknown : hardware.gpus.length ?
      hardware.gpus.map(gpu => <div key={`${gpu.vendor_id}:${gpu.name}`}>{gpu.name} · {gib(gpu.dedicated_bytes)} {tr('dedicated', '专用')} / {gib(gpu.shared_bytes)} {tr('shared', '共享')}</div>) :
      tr('No hardware adapter reported', '未报告硬件显卡')}</dd>
    <dt>{tr('NVIDIA driver', 'NVIDIA 驱动')}</dt><dd>{hardware.nvidia_driver ?? unknown}</dd>
    <dt>{tr('FFmpeg on PATH', 'PATH 中的 FFmpeg')}</dt><dd>{available(hardware.runtimes.ffmpeg_on_path)}</dd>
    <dt>{tr('CUDA runtime compatibility', 'CUDA 运行时兼容性')}</dt><dd>{available(hardware.runtimes.cuda_compatible_runtime)}</dd>
  </dl>;
}

const storageLabels = {
  settings: ['Settings', '设置'], projects: ['Projects', '项目'], logs: ['Logs', '日志'],
  processing: ['Processing files', '处理文件'], models: ['Models', '模型'], runtimes: ['Runtimes', '运行时'],
  cache: ['Cache', '缓存'],
} as const;

export function StorageDetails({ tr }: { tr: Translate }) {
  const { state, data } = useBackend();
  return <dl className="detail-list backend-details">
    <dt>{tr('Appearance and terminology', '外观和术语库')}</dt>
    <dd>{state === 'browser' ? tr('Saved in this browser', '保存在此浏览器中') :
      tr('Saved in the local desktop webview profile', '保存在本地桌面 WebView 配置中')}</dd>
    <dt>{tr('Imported media', '导入的媒体')}</dt><dd>{state === 'browser' ? tr('Available during this session', '在当前会话中可用')
      : tr('Managed or linked in saved projects', '在已保存项目中托管或链接')}</dd>
    {data ? <>
      {Object.entries(storageLabels).map(([key, label]) => <div className="detail-entry" key={key}>
        <dt>{tr(label[0], label[1])}</dt>
        <dd><OverflowText value={data.storage.locations[key]} className="storage-path" preserveEnd /></dd>
      </div>)}
      <dt>{tr('Disk free / total', '可用 / 总磁盘空间')}</dt><dd>{gib(data.storage.free_bytes)} / {gib(data.storage.total_bytes)}</dd>
    </> : <><dt>{tr('Core storage', '核心存储')}</dt><dd>{state === 'browser' ?
      tr('Unavailable in the browser', '浏览器中不可用') : backendLabel(tr, state)}</dd></>}
  </dl>;
}
