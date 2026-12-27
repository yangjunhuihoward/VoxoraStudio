import { useEffect, useState } from 'react';
import {
  Button, Dialog, DialogActions, DialogBody, DialogContent, DialogSurface, DialogTitle,
  Field, Input, SearchBox, Switch, Textarea,
} from '@fluentui/react-components';
import { useProject } from '../project';
import { projectCall, type ProjectInfo, type ProjectKind, type ProjectSort } from '../projectClient';
import { projectMessage } from '../projectMessages';
import { DataTable, LanguageField, Panel, SelectField, translateLabel, type Translate } from '../ui';
import { HorizontalSettings } from '../workspace';

const kinds = {
  speech: ['English speech polishing', '英语语音润色'],
  localization: ['Multilingual video localization', '多语言视频本地化'],
  voice: ['Standalone voice generation', '独立语音生成'],
} as const;
const sorts = {
  recent: ['Last opened', '最近打开'],
  modified: ['Last modified', '最近修改'],
  created: ['Date created', '创建日期'],
  title: ['Project name', '项目名称'],
} as const;
type Editor = { action: 'create' | 'rename' | 'duplicate'; entry?: ProjectInfo; title: string; description: string; kind: ProjectKind };

export function ProjectStatus({ tr, minimal = false }: { tr: Translate; minimal?: boolean }) {
  const { native } = useProject();
  const { active, busy, dirty, problem } = native;
  const status = busy === 'saving' ? tr('Saving work…', '正在保存内容…')
    : busy === 'media' ? tr('Loading media…', '正在加载媒体…')
    : busy ? tr('Opening workspace…', '正在打开工作区…')
    : dirty ? tr('Unsaved changes', '有未保存的更改') : tr('Saved', '已保存');

  return <>
    {minimal && active && <div className="sr-only project-status"><span role="status">{status}</span></div>}
    {!minimal && active && <div className="workspace-toolbar project-status">
      <strong>{active.info.title}</strong>
      <span role="status">{status}</span>
      {!native.available && <span>{tr('Project service unavailable', '项目服务不可用')}</span>}
      <Button appearance="primary" disabled={!dirty || Boolean(busy) || !native.available}
        onClick={() => void native.save()}>{active.info.working ? tr('Save working draft', '保存工作草稿') : tr('Save Project', '保存项目')}</Button>
      <Button disabled={Boolean(busy)} onClick={() => void native.close()}>{active.info.working
        ? tr('Close session', '关闭会话') : tr('Close Project', '关闭项目')}</Button>
    </div>}
    {!minimal && !active && busy && <p role="status">{status}</p>}
    {problem !== undefined && <div role="alert" className="module-stack form-error">
      <p>{projectMessage(tr, problem)}</p>
      {active && dirty && <div className="action-row">
        <Button onClick={native.recovery}>{tr('Export recovery draft', '导出恢复草稿')}</Button>
        {problem === 'save_conflict' && <Button disabled={!native.available || Boolean(busy)}
          onClick={() => void native.open(active.info.id)}>{minimal
            ? tr('Reload saved work', '重新加载已保存内容') : tr('Reload saved project', '重新加载已保存的项目')}</Button>}
      </div>}
    </div>}
    <ProjectConfirmation tr={tr} />
  </>;
}

function ProjectConfirmation({ tr }: { tr: Translate }) {
  const { native } = useProject();
  const choice = native.confirm;
  const title = choice?.kind === 'delete' ? tr('Delete project?', '删除项目？')
    : choice?.kind === 'relink' ? tr('Relink media?', '重新链接媒体？') : tr('Discard unsaved changes?', '放弃未保存的更改？');
  const details = choice?.kind === 'delete'
    ? tr('This removes the project from the library. Original and managed media files are retained.', '此操作会从项目库移除此项目。原始媒体文件和托管副本会保留。')
    : choice?.kind === 'relink'
      ? tr('Choose a file with the same content. Its location will replace the current reference.', '请选择内容相同的文件。其位置将替换当前引用。')
      : tr('Save or export your draft first if you want to keep your edits.', '如需保留编辑，请先保存或导出草稿。');
  return <Dialog open={Boolean(choice)} onOpenChange={(_, data) => { if (!data.open) native.answer(false); }}>
    <DialogSurface>
      <DialogBody>
        <DialogTitle>{title}</DialogTitle>
        <DialogContent>{choice?.title && <p><strong>{choice.title}</strong></p>}<p>{details}</p></DialogContent>
        <DialogActions>
          <Button onClick={() => native.answer(false)}>{tr('Cancel', '取消')}</Button>
          <Button appearance="primary" onClick={() => native.answer(true)}>
            {choice?.kind === 'delete' ? tr('Delete Project', '删除项目')
              : choice?.kind === 'relink' ? tr('Choose replacement', '选择替代文件') : tr('Discard changes', '放弃更改')}
          </Button>
        </DialogActions>
      </DialogBody>
    </DialogSurface>
  </Dialog>;
}

export function PersistentProjects({ tr, onResume }: { tr: Translate; onResume?: (info: ProjectInfo) => void }) {
  const { native, setSource, setTarget, source, target } = useProject();
  const { available, catalog, active, busy } = native;
  const [query, setQuery] = useState('');
  const [sort, setSort] = useState<ProjectSort>('recent');
  const [recent, setRecent] = useState(false);
  const [working, setWorking] = useState(false);
  const [offset, setOffset] = useState(0);
  const [rows, setRows] = useState<ProjectInfo[]>([]);
  const [loading, setLoading] = useState(true);
  const [problem, setProblem] = useState<unknown>();
  const [editor, setEditor] = useState<Editor>();
  const [refresh, setRefresh] = useState(0);

  useEffect(() => {
    if (!available) return;
    let cancelled = false;
    const timer = setTimeout(() => {
      setLoading(true);
      setProblem(undefined);
      void projectCall('projects', { query, sort, recent, offset, working }).then(result => {
        if (!cancelled) setRows(result);
      }, error => { if (!cancelled) setProblem(error); }).finally(() => { if (!cancelled) setLoading(false); });
    }, 130);
    return () => { cancelled = true; clearTimeout(timer); };
  }, [available, catalog, query, sort, recent, working, offset, refresh]);

  const locked = !available || Boolean(busy);
  const displayDate = (time: string) => new Date(time).toLocaleString(document.documentElement.lang);
  const begin = (action: Editor['action'], entry?: ProjectInfo) => setEditor({
    action, entry, kind: entry?.kind ?? 'speech', description: entry?.description ?? '',
    title: action === 'duplicate' ? tr(`${entry?.title} copy`, `${entry?.title} 副本`).slice(0, 160) : entry?.title ?? '',
  });

  async function submit() {
    if (!editor || !editor.title.trim()) return;
    const { action, entry, title, kind, description } = editor;
    const success = action === 'create' ? await native.create(title, kind, description)
      : entry && (action === 'duplicate' ? await native.duplicate(entry, title) : await native.rename(entry, title, description));
    if (success) setEditor(undefined);
  }

  return <div className="module-stack">
    <Panel title={tr('Project library', '项目库')}>
      <div className="module-stack">
        <div className="workspace-toolbar">
          <SearchBox aria-label={tr('Search projects', '搜索项目')} maxLength={160} value={query}
            onChange={(_, data) => { setQuery(data.value); setOffset(0); }} />
          <Button appearance="primary" disabled={locked} onClick={() => begin('create')}>{tr('New Project', '新建项目')}</Button>
          <Button disabled={locked} onClick={() => setRefresh(value => value + 1)}>{tr('Refresh projects', '刷新项目')}</Button>
        </div>
        <HorizontalSettings>
          <SelectField label={tr('Sort projects', '项目排序')} value={sort} options={Object.keys(sorts)}
            optionLabel={value => translateLabel(tr, sorts[value as ProjectSort])}
            onChange={value => { setSort(value as ProjectSort); setOffset(0); }} />
          <Switch label={tr('Recently opened only', '仅显示最近打开的项目')} checked={recent}
            onChange={(_, data) => { setRecent(data.checked); setOffset(0); }} />
          <Switch label={tr('Recover working sessions', '恢复工作会话')} checked={working}
            onChange={(_, data) => { setWorking(data.checked); setOffset(0); }} />
        </HorizontalSettings>
        {problem !== undefined ? <p role="alert" className="form-error">{projectMessage(tr, problem)}</p>
          : !available ? <p>{tr('The desktop project service is unavailable.', '桌面项目服务不可用。')}</p>
          : loading ? <p role="status">{tr('Loading projects…', '正在加载项目…')}</p>
          : <DataTable columns={[tr('Project', '项目'), tr('Type', '类型'), tr('Modified', '修改时间'), tr('Actions', '操作')]}
              empty={tr('No matching projects.', '没有匹配的项目。')}>
              {rows.map(entry => <tr key={entry.id}>
                <th scope="row">{entry.title}{active?.info.id === entry.id && <small className="block">{tr('Active project', '当前项目')}</small>}</th>
                <td>{translateLabel(tr, kinds[entry.kind])}</td>
                <td>{displayDate(entry.modified_at)}</td>
                <td><div className="action-row">
                  <Button size="small" disabled={locked || active?.info.id === entry.id}
                    onClick={() => { if (working && onResume) onResume(entry); else void native.open(entry.id); }}>
                    {working ? tr('Resume session', '继续会话') : tr('Open Project', '打开项目')}</Button>
                  <Button size="small" disabled={locked || working} onClick={() => begin('rename', entry)}>{tr('Rename', '重命名')}</Button>
                  <Button size="small" disabled={locked || working} onClick={() => begin('duplicate', entry)}>{tr('Duplicate', '复制')}</Button>
                  <Button size="small" disabled={locked} onClick={() => void native.remove(entry)}>
                    {working ? tr('Discard session', '放弃会话') : tr('Delete', '删除')}</Button>
                </div></td>
              </tr>)}
            </DataTable>}
        {(offset > 0 || rows.length === 50) && <div className="action-row">
          <Button disabled={!offset || loading} onClick={() => setOffset(value => value - 50)}>{tr('Previous', '上一页')}</Button>
          <Button disabled={rows.length < 50 || loading} onClick={() => setOffset(value => value + 50)}>{tr('Next', '下一页')}</Button>
        </div>}
      </div>
    </Panel>
    {editor && <Panel title={editor.action === 'create' ? tr('New Project', '新建项目')
      : editor.action === 'rename' ? tr('Rename Project', '重命名项目') : tr('Duplicate Project', '复制项目')}>
      <form className="module-stack" onSubmit={event => { event.preventDefault(); void submit(); }}>
        <Field label={tr('Project name', '项目名称')} required>
          <Input autoFocus required maxLength={160} value={editor.title} onChange={(_, data) => setEditor({ ...editor, title: data.value })} />
        </Field>
        {editor.action === 'create' && <SelectField label={tr('Project type', '项目类型')} value={editor.kind}
          options={Object.keys(kinds)} optionLabel={value => translateLabel(tr, kinds[value as ProjectKind])}
          onChange={value => setEditor({ ...editor, kind: value as ProjectKind })} />}
        {editor.action !== 'duplicate' && <Field label={tr('Description', '描述')}>
          <Textarea maxLength={2048} value={editor.description} onChange={(_, data) => setEditor({ ...editor, description: data.value })} />
        </Field>}
        <div className="action-row">
          <Button type="submit" appearance="primary" disabled={locked || !editor.title.trim()}>
            {editor.action === 'create' ? tr('Create Project', '创建项目')
              : editor.action === 'rename' ? tr('Save name and description', '保存名称和描述') : tr('Duplicate saved project', '复制已保存的项目')}
          </Button>
          <Button disabled={Boolean(busy)} onClick={() => setEditor(undefined)}>{tr('Cancel', '取消')}</Button>
        </div>
      </form>
    </Panel>}
    {active && <Panel title={tr('Project Settings', '项目设置')}>
      <div className="module-stack">
        <dl className="detail-list">
          <dt>{tr('Created', '创建时间')}</dt><dd>{displayDate(active.info.created_at)}</dd>
          <dt>{tr('Modified', '修改时间')}</dt><dd>{displayDate(active.info.modified_at)}</dd>
          <dt>{tr('Description', '描述')}</dt><dd>{active.info.description || '—'}</dd>
        </dl>
        <HorizontalSettings>
          <LanguageField label={tr('Source language', '源语言')} value={source} onChange={setSource} tr={tr}
            special={{ value: 'auto', label: tr('Auto Detect', '自动检测') }} />
          <LanguageField label={tr('Target language', '目标语言')} value={target} onChange={setTarget} tr={tr} />
        </HorizontalSettings>
        <small>{tr('Workflow engine preferences are saved with this project.', '工作流的引擎偏好会随此项目保存。')}</small>
      </div>
    </Panel>}
  </div>;
}
