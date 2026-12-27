import { useState } from 'react';
import { Button } from '@fluentui/react-components';
import { exportAction, mediaUrl, projectCall, selectProjectMedia, type VisionAction } from '../projectClient';
import { projectMessage } from '../projectMessages';
import { formatTime } from '../timedText';
import type { Translate } from '../ui';
import { EditorViewport } from '../workspace';
import { pending, TaskStatus } from './FileProductionComponents';
import type { useProduction } from './ProductionJobs';

const names: Record<string, string> = {
  'paddleocr-pp-ocrv5': 'PaddleOCR', pyscenedetect: 'PySceneDetect', 'opencv-tracking': 'OpenCV',
};
const timecode = (seconds: number) => formatTime(Math.round(seconds * 1000), 'VTT');

export function SupportingVision({ tr, project, source, access, available }: {
  tr: Translate; project: string; source?: string; access: ReturnType<typeof useProduction>; available: boolean;
}) {
  const [busy, setBusy] = useState(false);
  const [image, setImage] = useState<string>();
  const [error, setError] = useState<unknown>();
  const labels = {
    scenes: tr('Detect scenes', '检测场景'), ocr: tr('Recognize on-screen text', '识别屏幕文字'),
    vertical: tr('Create vertical 9:16 video', '创建竖屏 9:16 视频'),
  };
  const rows = access.tracked.filter(({ task }) => task.operation === 'prototype:supporting_vision');
  const relevant = rows.filter(({ history, task }) => {
    const input = history.inputs[0]?.asset_id ?? task.requested_identity?.parameters.source_video_asset;
    return input && (input === source || input === image ||
      (!image && task.requested_identity?.parameters.input_type === 'image'));
  });
  async function run(action: VisionAction, pick = false) {
    if (busy || rows.some(({ task }) => pending(task))) return;
    setBusy(true);
    setError(undefined);
    try {
      const selected = pick ? await selectProjectMedia(project, 'linked', undefined, 'image') : null;
      const asset = pick ? selected?.asset : source;
      if (!asset) return;
      if (pick) setImage(asset);
      access.remember(await projectCall('production_job', { project, payload: {
        request_id: crypto.randomUUID(), operation: 'supporting_vision', vision_action: action,
        asset_id: asset, video_workflow: true,
      } }));
    } catch (failure) { setError(failure); }
    finally { setBusy(false); }
  }
  const disabled = !available || busy || rows.some(({ task }) => pending(task));
  return <details className="module-stack">
    <summary>{tr('Video and image tools', '视频和图像工具')}</summary>
    <div className="action-row" aria-label={tr('Automatic tool selection', '自动选择工具')}>
      {(Object.keys(labels) as VisionAction[]).map(action =>
        <Button key={action} disabled={disabled || !source} onClick={() => void run(action)}>{labels[action]}</Button>)}
      <Button disabled={disabled} onClick={() => void run('ocr', true)}>{tr('Recognize text in an image…', '识别图像文字…')}</Button>
    </div>
    {error !== undefined && <p role="alert">{projectMessage(tr, error)}</p>}
    {relevant.map(({ task, history }) => {
      const action = task.requested_identity?.parameters.action as VisionAction | undefined;
      const result = history.supporting_vision;
      const output = history.runs.at(-1)?.outputs[0]?.asset_id;
      return <div key={task.id} className="module-stack">
        <TaskStatus tr={tr} task={task} name={action ? labels[action] : undefined} refresh={access.refresh} />
        {result && <ul>{result.tools.map(tool => <li key={tool.id}>{names[tool.id] ?? tool.id} · {
          tool.reason === 'required' ? tr('Used automatically', '已自动使用') :
            tool.reason === 'unavailable' ? tr('Skipped because the runtime is unavailable', '运行时不可用，已跳过') :
              tr('Skipped because this operation does not need it', '此操作无需使用，已跳过')}</li>)}</ul>}
        {!!result?.scenes?.length && <EditorViewport label={tr('Scene boundaries', '场景边界')}>
          <ol aria-label={tr('Scene boundaries', '场景边界')}>
            {result.scenes.map(scene => <li key={scene.start}>{timecode(scene.start)} – {timecode(scene.end)}</li>)}
          </ol>
        </EditorViewport>}
        {result?.truncated_at != null && <p role="status">{tr(
          `OCR reached its result limit at ${timecode(result.truncated_at)}. Analyze shorter clips for complete coverage.`,
          `文字识别在 ${timecode(result.truncated_at)} 达到结果上限。请分析较短的片段以获得完整结果。`)}</p>}
        {result?.text && <EditorViewport label={tr('Recognized text', '识别到的文字')}>
          {result.text.length ? <ul aria-label={tr('Recognized text', '识别到的文字')}>
            {result.text.map((row, index) => <li key={index} title={tr(
              `Bounds [x, y, width, height] ${row.box.join(', ')} · ${Math.round(row.confidence * 100)}%`,
              `位置 [x, y, 宽, 高] ${row.box.join(', ')} · ${Math.round(row.confidence * 100)}%`)}>
              {timecode(row.time)} · {row.text}
            </li>)}
          </ul> : <p>{tr('No readable text found.', '未找到可识别的文字。')}</p>}
        </EditorViewport>}
        {output && result?.tracking_frames && <>
          <video controls preload="metadata" width="240" src={mediaUrl(project, output)}
            aria-label={tr('Vertical crop preview', '竖屏裁剪预览')} />
          <Button onClick={() => void exportAction({ kind: 'save_video', project, asset: output, name: 'vertical-9x16',
            chinese: tr('en', 'zh') === 'zh' }).catch(setError)}>{tr('Save vertical video…', '保存竖屏视频…')}</Button>
        </>}
      </div>;
    })}
  </details>;
}
