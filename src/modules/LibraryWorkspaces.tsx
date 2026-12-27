import { useState } from 'react';
import { Button, SearchBox } from '@fluentui/react-components';
import { Add20Regular, FolderOpen20Regular, MusicNote224Regular, VideoClip24Regular } from '@fluentui/react-icons';
import { DataTable, FilePicker, Panel, type Translate } from '../ui';
import { EditorViewport, EmptyState, FileInformation, MediaPreviewPanel, useTransport, WorkspaceSplit } from '../workspace';
import { useProject } from '../project';
import { PersistentProjects } from './PersistentProjects';
import type { Asset } from '../projectClient';

const demo = 'BGP Training Video';

export function Projects({ tr, onOpen, recent, onResume }: {
  tr: Translate; onOpen: () => void; recent: boolean; onResume?: (info: import('../projectClient').ProjectInfo) => void;
}) {
  const { native } = useProject();
  const [query, setQuery] = useState('');
  const visible = demo.toLowerCase().includes(query.trim().toLowerCase());
  return <div className="module-stack">
  {native.desktop && <PersistentProjects tr={tr} onResume={onResume} />}
  <Panel title={native.desktop ? tr('Demonstration', '演示') : tr('Project library', '项目库')}>
    <div className="module-stack">
      {!native.desktop && <div className="workspace-toolbar">
        <SearchBox aria-label={tr('Search projects', '搜索项目')} placeholder={tr('Search projects', '搜索项目')} value={query} onChange={(_, data) => setQuery(data.value)} />
        <Button icon={<Add20Regular />} disabled>{tr('New Project', '新建项目')}</Button>
      </div>}
      <DataTable columns={[tr('Project', '项目'), tr('Type', '类型'), tr('Status', '状态'), tr('Actions', '操作')]} empty={tr('No matching projects.', '没有匹配的项目。')}>
        {visible ? <tr>
          <th scope="row">{demo}</th>
          <td>{tr('Sample project', '示例项目')}</td>
          <td>{recent ? tr('Recently opened', '最近打开') : tr('Ready to open', '可打开')}</td>
          <td><Button appearance="primary" icon={<FolderOpen20Regular />} onClick={onOpen}>
            {native.desktop ? tr('Open sample project', '打开示例项目') : tr('Open Project', '打开项目')}</Button></td>
        </tr> : undefined}
      </DataTable>
      <small>{native.desktop ? tr('The sample has three segments and uses session-only drafts.', '示例包含三个片段，草稿仅在本次会话中保留。')
        : tr('The browser prototype opens the built-in project. Creating project files is unavailable.', '浏览器原型支持打开内置项目，暂不支持创建项目文件。')}</small>
    </div>
  </Panel></div>;
}

export function MediaLibrary({ tr, files, current, onSelect, onImport }: {
  tr: Translate; files: File[]; current: File | null; onSelect: (file: File) => void; onImport: (file: File) => void;
}) {
  const transport = useTransport();
  return <WorkspaceSplit
    editor={<Panel title={tr('Local media', '本地媒体')}>
      <div className="module-stack">
        {files.length > 0 ? <EditorViewport label={tr('Local media list', '本地媒体列表')}><ul className="media-list">
          {files.map((file, index) => <li key={index}>
            <Button appearance="subtle" aria-pressed={file === current} onClick={() => onSelect(file)}
              icon={file.type.startsWith('audio/') ? <MusicNote224Regular /> : <VideoClip24Regular />}>{file.name}</Button>
          </li>)}
        </ul></EditorViewport> : <EmptyState>{tr('Choose a local audio or video file to add it to this session.', '选择本地音频或视频文件，将其添加到当前会话。')}</EmptyState>}
      </div>
    </Panel>}
    preview={<MediaPreviewPanel title={tr('Media preview', '媒体预览')} file={current} transport={transport} tr={tr}
      details={current && <FileInformation file={current} duration={transport.duration} tr={tr} />}
      actions={<FilePicker label={tr('Import media', '导入媒体')} accept="audio/*,video/*" onFile={onImport} />} />}
  />;
}

export function ProjectMediaActions({ tr }: { tr: Translate }) {
  const { native } = useProject();
  if (!native.active) return null;
  const disabled = !native.available || Boolean(native.busy);
  return <>
    <Button disabled={disabled} onClick={() => void native.mediaAction('managed')}>{tr('Import managed copy', '导入托管副本')}</Button>
    <Button disabled={disabled} onClick={() => void native.mediaAction('linked')}>{tr('Link external file', '链接外部文件')}</Button>
  </>;
}

const assetStates = {
  ready: ['Available', '可用'], missing: ['Missing file', '文件缺失'], changed: ['File changed', '文件已更改'],
  pending: ['Import pending', '等待导入'], unavailable: ['Import unavailable', '导入不可用'],
} as const;

export function ProjectMedia({ tr }: { tr: Translate }) {
  const { native } = useProject();
  const transport = useTransport();
  const { active, preview } = native;
  if (!active) return <Panel title={tr('Project media', '项目媒体')}><EmptyState>
    {tr('Open or create a project to use the persistent media library.', '打开或创建项目以使用持久媒体库。')}
  </EmptyState></Panel>;
  const unavailable = !native.available || Boolean(native.busy);
  const status = (asset: Asset) => tr(assetStates[asset.availability][0], assetStates[asset.availability][1]);
  return <WorkspaceSplit
    editor={<Panel title={tr('Project media', '项目媒体')}>
      <div className="module-stack">
        <Button className="justify-self-start" disabled={unavailable} onClick={() => void native.mediaAction('refresh')}>
          {tr('Refresh media availability', '刷新媒体可用状态')}
        </Button>
        {active.media.length ? <EditorViewport label={tr('Project media list', '项目媒体列表')}><ul className="media-list">
          {active.media.map(asset => <li key={asset.id} className="module-stack">
            <Button appearance="subtle" aria-pressed={asset.id === native.selected?.id}
              disabled={unavailable || asset.availability !== 'ready'}
              onClick={() => native.setSetting('active_asset_id', asset.id)}
              icon={asset.mime.startsWith('audio/') ? <MusicNote224Regular /> : <VideoClip24Regular />}>{asset.name}</Button>
            <small>{asset.ownership === 'managed' ? tr('Managed copy', '托管副本') : tr('External link', '外部链接')} · {status(asset)}</small>
            <small className="storage-path" title={asset.location}>{asset.location}</small>
            <small>{asset.mime} · {asset.size.toLocaleString()} {tr('bytes', '字节')} · {new Date(asset.imported_at).toLocaleString(document.documentElement.lang)}</small>
            <div className="action-row">
              <Button size="small" disabled={unavailable || asset.availability === 'ready'}
                onClick={() => void native.mediaAction('relink', asset)}>{tr('Relink media', '重新链接媒体')}</Button>
              <Button size="small" disabled={unavailable} onClick={() => void native.mediaAction('remove', asset)}>
                {tr('Remove reference', '移除引用')}
              </Button>
            </div>
          </li>)}
        </ul></EditorViewport> : <EmptyState>{tr('This project has no media.', '此项目尚无媒体。')}</EmptyState>}
      </div>
    </Panel>}
    preview={<MediaPreviewPanel title={tr('Media preview', '媒体预览')} file={preview} transport={transport} tr={tr}
      details={preview ? <FileInformation file={preview} duration={transport.duration} tr={tr} />
        : native.selected ? <p role="status">{status(native.selected)}</p> : null}
      actions={<ProjectMediaActions tr={tr} />} />}
  />;
}
