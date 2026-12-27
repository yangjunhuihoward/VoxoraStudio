import { useEffect, useRef, useState } from 'react';
import { Button, ProgressBar } from '@fluentui/react-components';
import { projectCall, type ModelMaintenanceAction, type ModelUpdateOffer, type QuickInstallStep } from '../projectClient';
import { ManagementDialog, ManagementFeedback, activeJob, useManagement } from './AiManagement';
import type { Translate } from '../ui';

const seenKey = 'voxora-studio.quick-install-reviewed-v1';
const openEvent = 'voxora:open-quick-install';
export function openQuickInstall() {
  // Defer until the Fluent menu has closed and restored focus.
  window.setTimeout(() => window.dispatchEvent(new Event(openEvent)), 0);
}

export function QuickInstall({ tr }: { tr: Translate }) {
  const management = useManagement();
  const plan = management.status?.quick_install;
  const [open, setOpen] = useState(false);
  const [reviewing, setReviewing] = useState(false);
  const [began, setBegan] = useState<number>();
  const prompted = useRef(false);
  const submitting = useRef(false);
  const queued = useRef(false);
  const [active, setActive] = useState<string>();
  const next = plan?.steps.find(step => !step.ready && !step.removed);
  const target = plan?.steps.find(step => step.model === active) ?? next;
  const job = target ? management.status?.installations[`model-maintenance/${target.model}`] : undefined;
  const busy = activeJob(job);
  const acquiring = busy && job?.action === 'acquire';
  const elapsed = began === undefined ? 0 : (Date.now() - began) / 1000;
  const completed = job?.completed_bytes ?? 0;
  const total = job?.total_bytes ?? 0;
  const speed = elapsed > 0 && acquiring && job?.stage === 'downloading' ? completed / elapsed : 0;

  useEffect(() => {
    const show = () => setOpen(true);
    window.addEventListener(openEvent, show);
    return () => window.removeEventListener(openEvent, show);
  }, []);
  useEffect(() => {
    if (plan && !plan.ready && !prompted.current && !localStorage.getItem(seenKey)) {
      prompted.current = true;
      setOpen(true);
    }
  }, [plan]);

  const maintain = (step: QuickInstallStep, action: ModelMaintenanceAction, offer?: ModelUpdateOffer) =>
    management.run(() => projectCall('production_model_maintenance', {
      payload: { model: step.model, revision: step.revision, action, token: offer?.token, approved: !!offer },
    }));

  useEffect(() => {
    if (!queued.current || !reviewing || management.pending || busy || !job || job.action !== 'review' || !target) return;
    setReviewing(false);
    if (job.state !== 'completed' || !job.offer || !plan || job.offer.bytes > plan.download_bytes) {
      queued.current = false;
      submitting.current = false;
      return;
    }
    setBegan(Date.now());
    void maintain(target, 'acquire', job.offer).then(accepted => {
      if (!accepted) {
        queued.current = false;
        submitting.current = false;
      }
    });
  }, [reviewing, management.pending, busy, job, target, plan]);

  useEffect(() => {
    if (!queued.current || !active || !target || !job || busy || reviewing || management.pending) return;
    if (job.state === 'failed') {
      queued.current = false;
      submitting.current = false;
    } else if ((job.action === 'acquire' || job.action === 'verify') && job.state === 'completed' && target.ready) {
      submitting.current = false;
      if (next && next.model !== active && open) void install(next);
      else {
        queued.current = false;
        setActive(undefined);
      }
    }
  }, [active, target, next, job, busy, reviewing, management.pending, open]);

  function close() {
    localStorage.setItem(seenKey, '1');
    queued.current = false;
    if (!acquiring) {
      setReviewing(false);
      submitting.current = false;
    }
    setOpen(false);
  }

  async function install(step = next) {
    if (!step || submitting.current) return;
    submitting.current = true;
    queued.current = true;
    setActive(step.model);
    const accepted = await maintain(step, step.installed ? 'verify' : 'review');
    if (!queued.current) return;
    if (accepted && !step.installed) setReviewing(true);
    if (!accepted) {
      queued.current = false;
      submitting.current = false;
    }
  }

  const mib = (value: number) => `${(value / 1048576).toFixed(1)} MiB`;
  const stageLabels = {
    downloading: tr('Downloading verified artifacts', '正在下载并校验文件'),
    installing: tr('Preparing the independent runtime and model', '正在准备独立运行环境和模型'),
    verifying: tr('Verifying the runtime and model', '正在验证运行环境和模型'),
    copying: tr('Copying files', '正在复制文件'),
    validating: tr('Checking installation plan', '正在检查安装计划'),
  };
  const unavailable = tr('Blocked pending release approval', '发布审核未完成，已阻止安装');
  const detected = tr('Media tool detected', '已检测到媒体工具');
  const kokoro = plan?.steps.find(step => step.model === 'kokoro-82m');
  const deepfilter = plan?.steps.find(step => step.model === 'deepfilternet');
  const visionStatus = (model: string) => {
    const step = plan?.steps.find(item => item.model === model);
    if (step?.ready) return tr('Ready', '已就绪');
    if (step && (!plan?.ffmpeg_detected || !plan?.ffprobe_detected)) {
      return tr('Install the verified FFmpeg and FFprobe kit in AI Manager first', '请先在 AI 管理中安装已验证的 FFmpeg 和 FFprobe 安装包');
    }
    return step ? tr('Local installation kit available', '检测到本地安装包') : unavailable;
  };
  const notices = [
    ['FFmpeg', plan?.ffmpeg_detected ? detected : unavailable],
    ['FFprobe', plan?.ffprobe_detected ? detected : unavailable],
    ['Kokoro-82M v1.0', kokoro?.ready ? tr('Ready', '已就绪') : kokoro
      ? tr('Local installation kit available', '检测到本地安装包')
      : tr('Import the verified local kit in AI Manager', '请在 AI 管理中导入已验证的本地安装包')],
    ['DeepFilterNet3', deepfilter?.ready ? tr('Ready', '已就绪') : deepfilter
      ? tr('Local installation kit available', '检测到本地安装包')
      : tr('Import the verified local kit in AI Manager', '请在 AI 管理中导入已验证的本地安装包')],
    ['OpenCV Subject Tracking', visionStatus('opencv-tracking')],
    ['PySceneDetect', visionStatus('pyscenedetect')],
    ['Silero VAD', plan?.steps.some(step => step.model === 'silero-vad' && step.ready)
      ? tr('Ready', '已就绪') : tr('Available for installation', '可安装')],
  ];
  if (!open) return null;
  return <ManagementDialog title={tr('Quick Install', '快速安装')} close={close} actions={<>
    {busy && acquiring && target && <Button onClick={() => { queued.current = false; submitting.current = false; void maintain(target, 'cancel_acquisition'); }}>
      {tr('Cancel installation', '取消安装')}
    </Button>}
    <Button onClick={close}>{busy || plan?.ready ? tr('Close', '关闭') : tr('Skip', '跳过')}</Button>
    {plan && !plan.ready && !busy && <Button appearance="primary" disabled={management.pending || reviewing ||
      plan.free_bytes < plan.workspace_bytes} onClick={() => void install()}>
      {next?.installed ? tr('Verify installation', '验证安装') :
        job?.state === 'failed' ? tr('Resume or retry', '继续或重试') : tr('Install available components', '安装已获准组件')}
    </Button>}
  </>}>
    <ManagementFeedback management={management} tr={tr} />
    {plan ? <>
      <p>{tr('The approved download contains the isolated Python AI runtime, shared dependencies, Whisper Small and Silero VAD. Optional models are available separately in AI Manager.', '已获准下载包含独立 Python AI 运行环境、共享依赖、Whisper Small 和 Silero VAD。可选模型可在 AI 管理中另行查看。')}</p>
      <p>{tr('Remaining download', '剩余下载量')} {mib(plan.download_bytes)} · {tr('Free space required', '所需可用空间')} {mib(plan.workspace_bytes)}</p>
      <p>{tr('Estimated duration', '预计耗时')} {Math.ceil(plan.download_bytes / 2_000_000 / 60) + 2} {tr('min at 2 MB/s, including an allowance for verification.', '分钟，按 2 MB/s 估算，含验证预留时间。')}</p>
      <p>{tr('Downloads require internet access to GitHub, PyPI and Hugging Face. Verification and Whisper inference run locally.', '下载需要联网访问 GitHub、PyPI 和 Hugging Face。验证和 Whisper 推理在本机运行。')}</p>
      {plan.free_bytes < plan.workspace_bytes && <p role="alert">{tr('More free disk space is needed.', '磁盘可用空间不足。')}</p>}
      {busy && <div role="status">
        <ProgressBar {...(total > 0 ? { value: Math.min(1, completed / total) } : {})} />
        <p>{job?.stage ? stageLabels[job.stage] : tr('Checking installation', '正在检查安装')}</p>
        {total > 0 && <p>{mib(completed)} / {mib(total)}
          {speed > 0 && <> · {mib(speed)}/s · {Math.ceil(Math.max(0, total - completed) / speed)} {tr('s remaining', '秒后完成下载')}</>}</p>}
      </div>}
      {job?.state === 'failed' && <p role="status">{tr('Installation stopped. Verified downloads are kept for retry.', '安装已停止。已校验的下载文件会保留，可继续重试。')}</p>}
      {plan.ready && <p role="status">{tr('Whisper Small, Silero VAD and their shared Python runtime are Ready.', 'Whisper Small、Silero VAD 和共用 Python 运行环境已就绪。')}</p>}
      <ul>{notices.map(([name, message]) => <li key={name}>{name} · {message}</li>)}</ul>
    </> : <p>{tr('Quick Install is unavailable. Check the local backend and AI Manager.', '快速安装暂不可用，请检查本地 Core 和 AI 管理。')}</p>}
  </ManagementDialog>;
}
