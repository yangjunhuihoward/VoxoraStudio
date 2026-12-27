import { useEffect, useState } from 'react';
import { Button, ProgressBar } from '@fluentui/react-components';
import { useProject } from '../project';
import { projectCall, taskStates, type TaskHistory, type TaskRecord, type TaskState } from '../projectClient';
import { projectMessage } from '../projectMessages';
import { DataTable, Panel, ProcessingNotice, SelectField, translateLabel, type Translate } from '../ui';
import { HorizontalSettings } from '../workspace';

const labels = {
  all: ['All statuses', '全部状态'],
  queued: ['Queued', '排队中'],
  running: ['Running', '运行中'],
  completed: ['Completed', '已完成'],
  failed: ['Failed', '失败'],
  cancelled: ['Cancelled', '已取消'],
  interrupted: ['Interrupted', '已中断'],
  cancel_requested: ['Cancellation requested', '已请求取消'],
  retried: ['Retry queued', '重试已排队'],
} as const;

const errorLabels = {
  cancelled: ['Cancelled', '已取消'],
  owner_lost: ['The previous processing session ended.', '上一个处理会话已结束。'],
  worker_failed: ['The processing attempt failed.', '处理尝试失败。'],
  invalid_input: ['The task input was invalid.', '任务输入无效。'],
  output_unavailable: ['The expected output was unavailable.', '预期输出不可用。'],
  timeout: ['The processing attempt timed out.', '处理尝试超时。'],
} as const;

export function TaskManager({ tr }: { tr: Translate }) {
  const { native } = useProject();
  const project = native.active?.info.id ?? null;
  const [status, setStatus] = useState<TaskState | 'all'>('all');
  const [rows, setRows] = useState<TaskRecord[]>([]);
  const [selection, setSelection] = useState<string>();
  const [history, setHistory] = useState<TaskHistory>();
  const [offset, setOffset] = useState(0);
  const [historyOffset, setHistoryOffset] = useState(0);
  const [refresh, setRefresh] = useState(0);
  const [loading, setLoading] = useState(true);
  const [working, setWorking] = useState(false);
  const [problem, setProblem] = useState<unknown>();

  useEffect(() => {
    if (!native.available) return;
    let disposed = false;
    let timer: ReturnType<typeof setTimeout>;
    const load = async () => {
      try {
        const items = await projectCall('tasks', { project, status: status === 'all' ? null : status, offset });
        if (disposed) return;
        setRows(items);
      } catch (error) {
        if (!disposed) setProblem(error);
      } finally {
        if (!disposed) {
          setLoading(false);
          timer = setTimeout(() => void load(), 3000);
        }
      }
    };
    setLoading(true);
    setProblem(undefined);
    void load();
    return () => { disposed = true; clearTimeout(timer); };
  }, [native.available, project, status, offset, refresh]);

  const active = rows.find(row => row.id === selection && (!project || row.project_id === project));
  const activeId = active?.id;
  const updated = active?.updated_at;
  useEffect(() => {
    setHistory(undefined);
    if (!activeId || !native.available) return;
    let disposed = false;
    void projectCall('task_history', { task: activeId, offset: historyOffset }).then(result => {
      if (!disposed) setHistory(result);
    }, error => { if (!disposed) setProblem(error); });
    return () => { disposed = true; };
  }, [activeId, updated, native.available, historyOffset]);

  async function cancel() {
    if (!active || working) return;
    setWorking(true);
    try {
      await projectCall('cancel_task', { task: active.id });
      setRefresh(value => value + 1);
    } catch (error) {
      setProblem(error);
    } finally {
      setWorking(false);
    }
  }

  const stateLabel = (value: string) => Object.hasOwn(labels, value) ? translateLabel(tr, labels[value as keyof typeof labels]) : value;
  const taskError = (value: string) => Object.hasOwn(errorLabels, value) ? translateLabel(tr, errorLabels[value as keyof typeof errorLabels])
    : projectMessage(tr, value);
  const date = (value: string) => new Date(value).toLocaleString(document.documentElement.lang);

  return <>
    <Panel title={tr('Processing history', '处理历史')}>
      <div className="module-stack">
        <HorizontalSettings>
          <SelectField label={tr('Status', '状态')} value={status} options={['all', ...taskStates]}
            onChange={value => { setOffset(0); setStatus(value as TaskState | 'all'); }} optionLabel={stateLabel} />
        </HorizontalSettings>
        {!native.available ? <p>{native.desktop ? tr('The desktop task service is unavailable.', '桌面任务服务不可用。')
          : tr('Task history is available in the desktop application.', '任务历史可在桌面应用中查看。')}</p>
          : loading ? <p role="status">{tr('Loading task records…', '正在加载任务记录…')}</p>
          : <DataTable columns={[tr('Task', '任务'), tr('Status', '状态'), tr('Progress', '进度'),
            tr('Created', '创建时间'), tr('Updated', '更新时间')]} empty={tr('No tasks to display.', '没有可显示的任务。')}>
            {rows.filter(task => !project || task.project_id === project).map(task => <tr key={task.id}>
              <th scope="row"><Button appearance="subtle" size="small" aria-pressed={task.id === selection}
                onClick={() => { setSelection(task.id); setHistoryOffset(0); }}>{task.operation}</Button></th>
              <td>{stateLabel(task.cancel_requested && task.state === 'running' ? 'cancel_requested' : task.state)}</td>
              <td>{task.progress === null ? tr('Unknown', '未知') : <>
                <ProgressBar max={1} value={task.progress} aria-label={tr('Task progress', '任务进度')} />
                <small>{Math.round(task.progress * 100)}%</small>
              </>}</td>
              <td>{date(task.created_at)}</td><td>{date(task.updated_at)}</td>
            </tr>)}
          </DataTable>}
        {(offset > 0 || rows.length === 50) && <div className="action-row">
          <Button disabled={!offset || loading} onClick={() => setOffset(offset - 50)}>{tr('Previous', '上一页')}</Button>
          <Button disabled={rows.length < 50 || loading} onClick={() => setOffset(offset + 50)}>{tr('Next', '下一页')}</Button>
        </div>}
        <div className="action-row">
          <Button disabled={!native.available || working || !active || active.cancel_requested ||
            (active.state !== 'queued' && active.state !== 'running')} onClick={() => void cancel()}>
            {tr('Cancel task', '取消任务')}
          </Button>
          <Button disabled>{tr('Retry task', '重试任务')}</Button>
        </div>
        <ProcessingNotice>{tr('Start or resubmit prototype processing from Media Studio.', '请在媒体工作室启动或重新提交原型处理任务。')}</ProcessingNotice>
        {problem !== undefined && <p role="alert" className="form-error">{projectMessage(tr, problem)}</p>}
      </div>
    </Panel>
    <Panel title={tr('Task details', '任务详情')}>
      {active ? <div className="module-stack">
        <p>{active.error_code ? taskError(active.error_code) : tr('No error recorded.', '未记录错误。')}</p>
        <p>{tr('Started', '开始时间')} · {active.started_at ? date(active.started_at) : '—'}<br />
          {tr('Finished', '结束时间')} · {active.finished_at ? date(active.finished_at) : '—'}</p>
        {history && <>
          {history.outdated_inputs && <p className="processing-notice">{tr('The source transcript has a newer revision. These outputs may be outdated.',
            '源转录已有更新版本。此任务的输出可能已过时。')}</p>}
          <h3>{tr('Attempts and events', '尝试与事件')}</h3>
          <ul>{history.attempts.map(attempt => <li key={attempt.id}>
            {tr('Attempt', '尝试')} {attempt.sequence} · {stateLabel(attempt.outcome ?? (attempt.started_at ? 'running' : 'queued'))}
          </li>)}</ul>
          <ul>{history.events.map(event => <li key={event.sequence}>{date(event.at)} · {stateLabel(event.event)}</li>)}</ul>
          {history.runs.map(run => <p key={run.id}>{tr('Run outcome', '运行结果')} · {stateLabel(run.outcome)} ·
            {' '}{run.outputs.length} {tr('outputs', '个输出')}{run.actual_identity && ` · ${run.actual_identity.model} ${run.actual_identity.model_revision}`}</p>)}
          {(historyOffset > 0 || history.events.length === 50) && <div className="action-row">
            <Button disabled={!historyOffset} onClick={() => setHistoryOffset(historyOffset - 50)}>{tr('Previous events', '上一页事件')}</Button>
            <Button disabled={history.events.length < 50} onClick={() => setHistoryOffset(historyOffset + 50)}>{tr('More events', '更多事件')}</Button>
          </div>}
        </>}
      </div> : <p className="secondary">{tr('Select a task to inspect its history.', '选择任务以查看其历史。')}</p>}
    </Panel>
  </>;
}
