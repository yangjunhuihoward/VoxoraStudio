import { Fragment, useEffect, useLayoutEffect, useRef, useState, type ComponentProps, type ReactNode } from 'react';
import { Button, Dialog, DialogActions, DialogBody, DialogContent, DialogSurface, DialogTitle,
  Input, Menu, MenuDivider, MenuItem, MenuList, MenuPopover, MenuTrigger, Spinner } from '@fluentui/react-components';
import { Search20Regular, Dismiss20Regular } from '@fluentui/react-icons';
import { DataTable, SelectField, translateLabel, type Translate } from '../ui';
import { backendLabel, useBackend } from '../backendDiagnostics';
import { projectCall, type ProductionStatus } from '../projectClient';
import { projectMessage } from '../projectMessages';
import { capabilityLabels } from './ModelLicense';

export function capabilityName(tr: Translate, value: string) {
  return translateLabel(tr, capabilityLabels[value] ?? [value, value]);
}

export function modelCategory(capabilities: string[]) {
  if (capabilities.includes('stt')) return 'stt';
  if (capabilities.some(value => value === 'tts' || value === 'voice_cloning')) return 'tts';
  if (capabilities.some(value => ['llm', 'text_polishing', 'translation'].includes(value))) return 'llm';
  return 'tools';
}

export function modelCategories(capabilities: string[]) {
  const categories: string[] = [];
  if (capabilities.includes('stt')) categories.push('stt');
  if (capabilities.some(value => value === 'tts' || value === 'voice_cloning')) categories.push('tts');
  if (capabilities.some(value => ['llm', 'text_polishing', 'translation'].includes(value))) categories.push('llm');
  if (!categories.length) categories.push('tools');
  return categories;
}

export const categoryLabels: Record<string, [string, string]> = {
  all: ['All', '全部'], stt: ['STT', '语音识别'], tts: ['TTS', '语音合成'], llm: ['LLM', '语言模型'],
  tools: ['Tools', '工具'],
};

export function useManagement() {
  const backend = useBackend();
  const [status, setStatus] = useState<ProductionStatus>();
  const [error, setError] = useState<unknown>();
  const [readError, setReadError] = useState<unknown>();
  const [pending, setPending] = useState(false);
  const revision = useRef(0);
  const writing = useRef(false);
  useEffect(() => {
    if (backend.state !== 'connected') return;
    let active = true;
    let timer: ReturnType<typeof setTimeout>;
    async function poll() {
      const started = revision.current;
      try {
        const value = await projectCall('production_status', {});
        if (active && !writing.current && revision.current === started) {
          setStatus(value);
          setReadError(undefined);
        }
      } catch (problem) {
        if (active && revision.current === started) setReadError(problem);
      } finally {
        if (active) timer = setTimeout(() => void poll(), 1400);
      }
    }
    void poll();
    return () => { active = false; clearTimeout(timer); };
  }, [backend.state]);
  async function run(operation: () => Promise<ProductionStatus | null>) {
    if (writing.current) return false;
    writing.current = true;
    revision.current++;
    setPending(true);
    setError(undefined);
    try {
      const result = await operation();
      if (result) setStatus(result);
      return !!result;
    } catch (problem) {
      setError(problem);
      return false;
    } finally {
      revision.current++;
      writing.current = false;
      setPending(false);
    }
  }
  return { ...backend, status, pending, error, readError, run };
}
export type Management = ReturnType<typeof useManagement>;
export type ManagementJob = ProductionStatus['installations'][string];

export function activeJob(job?: ManagementJob) {
  return job?.state === 'queued' || job?.state === 'running';
}

export function Operation({ job, tr, complete, progress }: { job?: ManagementJob; tr: Translate; complete?: string; progress?: string }) {
  if (activeJob(job)) return <Spinner size="tiny" label={job?.state === 'queued' ? tr('Queued', '已排队') : progress ?? tr('Processing…', '正在处理…')} />;
  if (job?.error) return <small role="alert">{projectMessage(tr, job.error)}</small>;
  return job?.state === 'completed' && complete ? <small role="status">{complete}</small> : null;
}

export function ManagementFeedback({ management, tr }: { management: Management; tr: Translate }) {
  return <>
    {management.state !== 'connected' && <p role="status">{backendLabel(tr, management.state)}</p>}
    {management.readError !== undefined && management.state === 'connected' &&
      <p role="status">{tr('Could not refresh inventory. Retrying…', '无法刷新清单，正在重试…')}</p>}
    {management.error !== undefined && <p role="alert">{projectMessage(tr, management.error)}</p>}
  </>;
}

export function ManagementHeading({ title, children }: { title: string; children?: ReactNode }) {
  return <header className="management-heading"><h1>{title}</h1><div className="action-row">{children}</div></header>;
}

export function ManagementFilters({ tr, search, setSearch, searchLabel = tr('Search inventory', '搜索清单'),
  category, setCategory, categories, children }: {
  tr: Translate; search?: string; setSearch?: (value: string) => void;
  searchLabel?: string;
  category: string; setCategory: (value: string) => void; categories: string[]; children?: ReactNode;
}) {
  return <div className="management-filters">
    {setSearch && <Input aria-label={searchLabel} placeholder={searchLabel}
      contentBefore={<Search20Regular />} value={search} onChange={(_, data) => setSearch(data.value)} />}
    <SelectField label={tr('Category', '类别')} value={category} options={categories} onChange={setCategory}
      optionLabel={value => translateLabel(tr, categoryLabels[value])} />
    {children}
  </div>;
}

export function DetailFacts({ rows }: { rows: [string, ReactNode][] }) {
  return <dl className="management-facts">{rows.filter(([, value]) => value !== undefined && value !== null && value !== '')
    .map(([label, value]) => <div key={label}><dt>{label}</dt><dd>{value}</dd></div>)}</dl>;
}

export function ManagementDialog({ title, children, actions, close, contained = false }: {
  title: string; children: ReactNode; actions?: ReactNode; close: () => void; contained?: boolean;
}) {
  return <Dialog open onOpenChange={(_, event) => { if (!event.open) close(); }}>
    <DialogSurface className="management-dialog">
      <DialogBody>
        <DialogTitle>{title}</DialogTitle>
        <DialogContent className={contained ? "management-dialog-contained" : "module-stack management-scroll"}>{children}</DialogContent>
        {actions && <DialogActions>{actions}</DialogActions>}
      </DialogBody>
    </DialogSurface>
  </Dialog>;
}

export type ManagementAction = { label: string; run: () => void; disabled?: boolean;
  icon?: ComponentProps<typeof MenuItem>['icon']; dividerBefore?: boolean };
export function ManageMenu({ label, actions }: { label: string; actions: ManagementAction[] }) {
  if (!actions.length) return null;
  return <Menu>
    <MenuTrigger disableButtonEnhancement><Button>{label}</Button></MenuTrigger>
    <MenuPopover><MenuList>{actions.map(action => <Fragment key={action.label}>
      {action.dividerBefore && <MenuDivider />}
      <MenuItem disabled={action.disabled} icon={action.icon} onClick={action.run}>{action.label}</MenuItem>
    </Fragment>)}</MenuList></MenuPopover>
  </Menu>;
}

export function ManagementTable({ columns, empty, children, footer }: { columns: string[]; empty: string; children?: ReactNode; footer?: ReactNode }) {
  return <DataTable viewportClass="management-table management-viewport management-scroll" columns={columns} empty={empty} footer={footer}>{children}</DataTable>;
}

export function DetailButton({ children, selected, onClick }: { children: ReactNode; selected: boolean; onClick: () => void }) {
  return <Button className="management-row-button" appearance="transparent" aria-expanded={selected} onClick={onClick}>{children}</Button>;
}

export function MasterDetail({ inventory, detail, title, close, tr, wideMinimum = 940, inline = true }: {
  inventory: ReactNode; detail?: ReactNode; title?: string; close: () => void; tr: Translate; wideMinimum?: number; inline?: boolean;
}) {
  const host = useRef<HTMLDivElement>(null);
  const heading = useRef<HTMLHeadingElement>(null);
  const [wide, setWide] = useState(false);
  useLayoutEffect(() => {
    const element = host.current;
    if (!element) return;
    setWide(element.clientWidth >= wideMinimum);
    const observer = new ResizeObserver(([entry]) => setWide(entry.contentRect.width >= wideMinimum));
    observer.observe(element);
    return () => observer.disconnect();
  }, [wideMinimum]);
  const showInline = wide && inline;
  useLayoutEffect(() => { if (title && showInline) heading.current?.focus(); }, [title, showInline]);
  function closeInline() {
    host.current?.querySelector<HTMLButtonElement>('.management-row-button[aria-expanded=true]')?.focus();
    close();
  }
  return <div className={`management-master${detail && showInline ? ' management-split' : ''}`} ref={host}>
    <div className="module-stack management-list">{inventory}</div>
    {detail && (showInline
      ? <section className="management-detail module-stack" aria-label={title}>
        <div className="management-heading"><h2 ref={heading} tabIndex={-1}>{title}</h2>
          <Button appearance="subtle" icon={<Dismiss20Regular />} aria-label={tr('Close details', '关闭详情')} onClick={closeInline} /></div>
        {detail}
      </section>
      : <ManagementDialog title={title ?? ''} close={close} contained actions={<Button onClick={close}>{tr('Close details', '关闭详情')}</Button>}>
        {detail}
      </ManagementDialog>)}
  </div>;
}
