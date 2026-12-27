import { openQuickInstall } from './QuickInstall';
import { Fragment, useEffect, useMemo, useRef, useState, type ComponentProps } from 'react';
import { Button, Checkbox, Dialog, DialogActions, DialogBody, DialogContent, DialogSurface, DialogTitle, Radio, RadioGroup, Menu, MenuDivider, MenuItem, MenuList, MenuPopover, MenuTrigger, ProgressBar, Tooltip } from '@fluentui/react-components';
import { ArrowDownload20Regular, ArrowLeft20Regular, ArrowUndo20Regular, ArrowUpload20Regular, CheckmarkCircle16Filled,
  CheckmarkCircle20Regular, Circle16Regular, Delete20Regular, FolderOpen20Regular, MoreHorizontal20Regular,
  Play20Regular, Prohibited20Regular, Search20Regular, Warning16Regular } from '@fluentui/react-icons';
import { exportAction, pickModelPackage, projectCall, type ModelMaintenanceAction, type ModelPackageAction,
  type CatalogDiscovery, type ModelRemovalInfo, type ModelUpdateOffer } from '../projectClient';
import { projectMessage } from '../projectMessages';
import { translateLabel, type Translate } from '../ui';
import { WorkspaceTabs } from '../WorkspaceTabs';
import { isRetiredTts, useWorkflowPreferences } from '../workflowPreferences';
import { activeJob, capabilityName, DetailButton, DetailFacts, ManagementFeedback,
  ManagementFilters, ManagementHeading, ManagementTable, MasterDetail, Operation, modelCategory,
  modelCategories, type Management, type ManagementAction, type ManagementJob } from './AiManagement';
import { LocalModelInventory } from './LocalModelInventory';
import { LicenseNotice, useModelLicense } from './ModelLicense';
import { deviceNames, modelOperations, resources, resourceStatus, states, type Resource, type Status } from './modelResources';

type View = 'installed' | 'add' | 'recovery';

function formatBytes(bytes: number, locale: string) {
  const units = [[2 ** 30, 'GiB'], [2 ** 20, 'MiB'], [2 ** 10, 'KiB'], [1, 'B']] as const;
  const [divisor, unit] = units.find(([scale]) => bytes >= scale) ?? units[3];
  return new Intl.NumberFormat(locale, { maximumFractionDigits: 1 }).format(bytes / divisor) + ' ' + unit;
}

function categoryLabel(item: Resource, tr: Translate) {
  const category = modelCategory(item.capabilities);
  return category === 'tools' ? tr('Tools', '工具') : category.toUpperCase();
}

function catalogStatus(item: Resource, tr: Translate) {
  if (item.pkg?.installed ?? item.record?.installed) return tr('Installed', '已安装');
  switch (item.pkg?.online_acquisition) {
    case 'available': return tr('Available', '可用');
    case 'runtime_missing': return tr('Runtime required', '需要运行环境');
    case 'review_required': return tr('Review required', '需要审核');
    default: return tr('Incompatible', '不兼容');
  }
}

function restrictionLabel(item: Resource, tr: Translate) {
  const classification = item.record?.license_classification;
  if (item.record?.evaluation_only || item.pkg?.evaluation_only || classification === 'evaluation_only') {
    return tr('Evaluation only', '仅供评估');
  }
  if (classification === 'review_required') return tr('License review required', '需要审核许可');
  if (classification === 'conditional') return tr('License conditions apply', '受许可条件限制');
}

function TechnicalStatus({ status, job, tr }: { status: Status; job?: ManagementJob; tr: Translate }) {
  if (status === 'processing') return <Operation job={job} tr={tr} />;
  const Icon = status === 'ready' ? CheckmarkCircle16Filled :
    status === 'review' || status === 'unverified' ? Warning16Regular : Circle16Regular;
  return <span className="local-model-technical" data-state={status}>
    <Icon aria-hidden="true" />{translateLabel(tr, states[status])}
  </span>;
}

function displayedStatus(status: Status, job: ManagementJob | undefined, tr: Translate) {
  return status === 'processing' ? job?.state === 'queued' ? tr('Queued', '已排队') : tr('Processing…', '正在处理…')
    : translateLabel(tr, states[status]);
}

function MaintenanceStatus({ job, revision, tr }: { job?: ManagementJob; revision: string; tr: Translate }) {
  if (!job) return null;
  if (activeJob(job)) {
    const { total_bytes: total, completed_bytes: completed } = job;
    if ((job.action === 'update' || job.action === 'acquire') && job.stage === 'downloading' && total && completed !== undefined) {
      const format = new Intl.NumberFormat(tr('en', 'zh-CN'), { maximumFractionDigits: 1 });
      const mib = (bytes: number) => format.format(bytes / 1024 ** 2);
      const label = tr(`Downloading model · ${mib(completed)} / ${mib(total)} MiB`,
        `正在下载模型 · ${mib(completed)} / ${mib(total)} MiB`);
      return <div role="status"><small>{label}</small><ProgressBar value={completed} max={total}
        aria-label={tr('Model download progress', '模型下载进度')} /></div>;
    }
    const label = job.action === 'delete' ? tr('Deleting model files…', '正在删除模型文件…')
      : job.action === 'review' ? tr('Checking the official model source…', '正在检查官方模型来源…')
      : job.action === 'check' ? tr('Checking for updates…', '正在检查更新…')
      : job.stage === 'installing' ? tr('Installing verified model…', '正在安装已验证的模型…')
      : job.action === 'verify' || job.stage === 'verifying' ? tr('Verifying model…', '正在验证模型…')
      : job.action === 'acquire' ? tr('Preparing model installation…', '正在准备安装模型…')
      : tr('Preparing model update…', '正在准备模型更新…');
    return <div role="status"><small>{label}</small><ProgressBar aria-label={label} /></div>;
  }
  if (job.action === 'check' && job.error === 'model_update_source') {
    return <small role="alert">{tr('Unable to check for updates. Check your internet connection and try again.',
      '无法检查更新。请检查互联网连接后重试。')}</small>;
  }
  if (job.error) return <Operation job={job} tr={tr} />;
  if (job.revision !== revision || job.state !== 'completed') return null;
  if (job.action === 'check' && job.upstream_revision && job.review_reason) {
    return <small role="status">
      {tr('New update available — compatibility review required.', '有可用的新更新，需要审核兼容性。')}{' '}
      {projectMessage(tr, job.review_reason)}
    </small>;
  }
  const message = job.action === 'check'
    ? job.offer ? tr('An update is available.', '有可用的更新。')
      : job.upstream_revision ? tr(`New source revision ${job.upstream_revision.slice(0, 12)} requires review before installation.`,
        `来源的新版本 ${job.upstream_revision.slice(0, 12)} 需要审核后才能安装。`)
      : tr('The current model is up to date.', '当前模型已是最新版本。')
    : job.action === 'review' ? tr('Model details are ready to review.', '可审核模型详细信息。')
    : job.action === 'acquire' ? tr('Model installed.', '模型已安装。')
    : job.action === 'verify' ? tr('Model verification completed.', '模型验证已完成。')
    : tr('Model update installed.', '模型更新已安装。');
  return <small role="status">{message}</small>;
}

export function LocalModels({ tr, management }: { tr: Translate; management: Management }) {
  const [view, setView] = useState<View>('installed');
  const [category, setCategory] = useState('all');
  const [search, setSearch] = useState('');
  const [discovery, setDiscovery] = useState<{ query: string; rows?: CatalogDiscovery[]; error?: unknown }>();
  const [selected, setSelected] = useState<Pick<Resource, 'key' | 'id' | 'engine'>>();
  const packages = management.status?.packages;
  const entries = useMemo(() => packages ? resources(management) : [], [management.data, packages]);
  const selectedItem = selected && (entries.find(item => item.key === selected.key) ??
    entries.find(item => selected.id === item.id && (!selected.engine || item.engine?.id === selected.engine.id)));
  const deletion = selected && management.status?.installations[`model-maintenance/${selected.id}`];
  const deleted = deletion?.action === 'delete' && deletion.state === 'completed' && !selectedItem?.pkg?.installed;
  const packageJob = management.status?.installations['local-model-package'];
  const copiedPercent = packageJob?.total_bytes ? Math.floor(100 * (packageJob.completed_bytes ?? 0) / packageJob.total_bytes) : undefined;
  const importProgress = packageJob?.stage === 'copying' && copiedPercent !== undefined
    ? tr(`Copying model files · ${copiedPercent}%`, `正在复制模型文件 · ${copiedPercent}%`)
    : packageJob?.stage === 'verifying' ? tr('Verifying imported model…', '正在验证导入的模型…')
    : packageJob?.stage === 'installing' ? tr('Installing verified model…', '正在安装已验证的模型…')
    : packageJob?.stage === 'validating' ? tr('Validating model package…', '正在验证模型包…') : undefined;
  const available = management.state === 'connected' && !!management.status;
  const packageBusy = !available || management.pending || activeJob(packageJob);
  const changeView = (next: View) => { setView(next); setSelected(undefined); setCategory('all'); setSearch(''); };
  const selectedSearch = discovery?.query === search.trim() ? discovery : undefined;
  async function searchOnline() {
    const query = search.trim();
    if (!query || query.length > 80) return;
    setDiscovery({ query });
    try {
      const rows = await projectCall('production_catalog_search', { search: query, category });
      setDiscovery(previous => previous?.query === query ? { query, rows } : previous);
    } catch (error) {
      setDiscovery(previous => previous?.query === query ? { query, error } : previous);
    }
  }
  const importPackage = () => management.run(pickModelPackage);
  const installed = (item: Resource) => item.pkg?.installed ?? item.record?.installed;
  const inventory = entries.filter(item => {
    if (view === 'recovery') return item.pkg?.orphan_runtime || (!isRetiredTts(item.id) && item.pkg?.removed);
    if (isRetiredTts(item.id)) return false;
    if (resourceStatus(item, management) === 'removed') return false;
    if (view === 'installed') return installed(item) || activeJob(modelOperations(item, management).job);
    return (category === 'all' || modelCategories(item.capabilities).includes(category)) &&
      ([item.name, item.pkg?.source ?? '', ...item.capabilities.map(value => capabilityName(tr, value))].some(value =>
        value.toLocaleLowerCase().includes(search.trim().toLocaleLowerCase())) || selectedSearch?.rows?.some(row => row.model === item.id));
  });
  const unreviewed = selectedSearch?.rows?.filter(row => !row.model && (category === 'all' || category === row.category)) ?? [];
  const empty = !available ? tr('Inventory is unavailable.', '清单不可用。') : view === 'recovery'
    ? tr('No removed models to recover.', '没有可恢复的模型。')
    : view === 'installed' ? tr('No models installed.', '尚未安装模型。') : tr('No matching catalog models.', '目录中没有符合条件的模型。');
  const title = view === 'installed' ? tr('Local Models', '本地模型') : view === 'add'
    ? tr('Add model', '添加模型') : tr('Recover removed models', '恢复已移除的模型');

  return <section className="management-page local-models module-stack" data-view={view}>
    <div className="local-model-toolbar"><ManagementHeading title={title}>
      {view === 'installed' ? <>
        <Button appearance="primary" disabled={!available} onClick={() => changeView('add')}>{tr('Add model', '添加模型')}</Button>
        <Menu>
          <MenuTrigger disableButtonEnhancement><Button icon={<MoreHorizontal20Regular />}
            aria-label={tr('More model options', '更多模型选项')} title={tr('More model options', '更多模型选项')} /></MenuTrigger>
          <MenuPopover><MenuList>
            <MenuItem disabled={!management.status?.quick_install} onClick={openQuickInstall}>
              {tr('Quick Install', '快速安装')}
            </MenuItem>
            <MenuItem onClick={() => changeView('recovery')}>
            {tr('Recover removed models', '恢复已移除的模型')}
          </MenuItem></MenuList></MenuPopover>
        </Menu>
      </> : <Button icon={<ArrowLeft20Regular />} onClick={() => changeView('installed')}>{tr('Back to inventory', '返回清单')}</Button>}
    </ManagementHeading></div>
    <ManagementFeedback management={management} tr={tr} />
    <Operation job={packageJob} tr={tr} progress={importProgress} />
    {deleted && <small role="status">
      {deletion.runtime_only ? tr('Runtime permanently deleted.', '运行环境已永久删除。')
        : deletion.runtime_removed ? tr('Model and exclusive runtime permanently deleted.', '模型及专用运行环境已永久删除。')
        : tr('Model permanently deleted.', '模型已永久删除。')}{' '}
      {deletion.free_space_change === undefined ? tr('Disk space measurement unavailable.', '无法测量磁盘空间。')
        : deletion.free_space_change < 0
          ? tr('Available disk space decreased during deletion by ', '删除期间可用磁盘空间减少了 ') +
            formatBytes(-deletion.free_space_change, tr('en', 'zh-CN'))
          : tr('Disk space recovered: ', '已释放磁盘空间：') + formatBytes(deletion.free_space_change, tr('en', 'zh-CN'))}
    </small>}
    {view === 'add' && <div className="action-row">
      <Button disabled={packageBusy} onClick={() => void importPackage()}>{tr('Import compatible local model…', '导入兼容的本地模型…')}</Button>
      <Button disabled={packageBusy} onClick={() => void importPackage()}>{tr('Import package manifest…', '导入包清单…')}</Button>
      <small className="local-model-import-help">{tr('Both actions use a supported model.json manifest.', '两项操作均使用受支持的 model.json 清单。')}</small>
    </div>}
    {view === 'add' && selectedSearch?.error !== undefined && <small role="alert">{projectMessage(tr, selectedSearch.error)}</small>}
    <MasterDetail tr={tr} wideMinimum={1050} title={deleted ? undefined : selectedItem?.name} close={() => setSelected(undefined)}
      detail={!deleted && selectedItem && <LocalModelDetail key={selectedItem.key + ':' + selectedItem.revision} item={selectedItem}
        tr={tr} management={management} packageBusy={packageBusy} inCatalog={view === 'add'} />}
      inventory={view === 'installed' ? <LocalModelInventory tr={tr} empty={empty} selected={selectedItem?.key}
        select={key => setSelected(inventory.find(item => item.key === key))}
        rows={inventory.map(item => {
          const status = resourceStatus(item, management);
          const { job } = modelOperations(item, management);
          const device = deviceNames(item) || '—';
          const date = item.pkg?.installed_at ? Date.parse(item.pkg.installed_at) : undefined;
          return { key: item.key, id: item.id, model: item.name, category: categoryLabel(item, tr),
            categories: modelCategories(item.capabilities).map(value => value === 'tools' ? tr('Tools', '工具') : value.toUpperCase()),
            device, devices: device.split(' · '),
            date: Number.isFinite(date) ? date : undefined,
            estimatedDate: item.pkg?.installed_at_estimated,
            status: displayedStatus(status, job, tr), statusKey: status,
            statusContent: <TechnicalStatus status={status} job={job} tr={tr} />,
          };
        })} /> : <>
        {view === 'add' && <>
          <ManagementFilters tr={tr} search={search} setSearch={value => { setSearch(value); setDiscovery(undefined); }} category={category}
            setCategory={value => { setCategory(value); setDiscovery(undefined); }} categories={['all', 'stt', 'tts', 'tools']}
            searchLabel={tr('Search available models', '搜索可用模型')}>
            <Button className="local-model-search-action"
              disabled={!search.trim() || search.trim().length > 80 || !!selectedSearch && !selectedSearch.rows && !selectedSearch.error}
              onClick={() => void searchOnline()}>{tr('Search online', '在线搜索')}</Button>
          </ManagementFilters>
        </>}
        <ManagementTable columns={[tr('Model', '模型'), tr('Category', '类别'), tr('Device', '设备'), tr('Status', '状态')]} empty={empty}>
          {inventory.length || unreviewed.length ? <>{inventory.map(item => <tr key={item.key} data-resource-id={item.id} data-selected={selectedItem?.key === item.key}>
            <th scope="row"><DetailButton selected={selectedItem?.key === item.key} onClick={() => setSelected(item)}>
              {item.name}</DetailButton></th>
            <td>{categoryLabel(item, tr)}</td><td>{deviceNames(item) || '—'}</td>
            <td>{view === 'add' ? catalogStatus(item, tr) :
              item.pkg?.orphan_runtime ? tr('Runtime cleanup available', '可清理运行环境') :
                <TechnicalStatus status={resourceStatus(item, management)} job={modelOperations(item, management).job} tr={tr} />}
              {restrictionLabel(item, tr) && <small>{restrictionLabel(item, tr)}</small>}</td>
          </tr>)}{unreviewed.map(row => <tr key={row.repository}><th scope="row">{row.repository}</th><td>{row.category.toUpperCase()}</td><td>—</td>
            <td>{tr('Review required', '需要审核')}</td></tr>)}</> : undefined}
        </ManagementTable>
      </>} />
  </section>;
}

function LocalModelDetail({ item, tr, management, packageBusy, inCatalog }: {
  item: Resource; tr: Translate; management: Management; packageBusy: boolean; inCatalog: boolean;
}) {
  const [tab, setTab] = useState<'overview' | 'license'>('overview');
  const [confirmation, setConfirmation] = useState<ManagementAction>();
  const [removalMode, setRemovalMode] = useState<'remove' | 'delete'>();
  const [canDelete, setCanDelete] = useState(false);
  const [removalInfo, setRemovalInfo] = useState<ModelRemovalInfo>();
  const [removalError, setRemovalError] = useState<unknown>();
  const preferences = useWorkflowPreferences();
  const assignedDefault = !item.pkg?.orphan_runtime && Object.values(preferences.engines).some(scope =>
    Object.values(scope ?? {}).some(selection => selection.model === item.id && selection.device !== 'remote'));
  const [location, showLocation] = useState(false);
  const [locationError, setLocationError] = useState<unknown>();
  const [reviewUpdate, setReviewUpdate] = useState(false);
  const reviewPanel = useRef<HTMLElement>(null);
  const [hidePreviousCheck, setHidePreviousCheck] = useState(false);
  const { pkg, record } = item;
  const target = { id: item.id, name: item.name, revision: item.revision };
  const showRemovalInfo = !!(pkg?.removed || pkg?.orphan_runtime || removalMode || location);
  useEffect(() => {
    if (!showRemovalInfo) return;
    let cancelled = false;
    setRemovalInfo(undefined);
    setRemovalError(undefined);
    void projectCall('production_model_removal_info', { payload: { model: item.id, revision: item.revision } })
      .then(info => { if (!cancelled) setRemovalInfo(info); },
        error => { if (!cancelled) setRemovalError(error); });
    return () => { cancelled = true; };
  }, [showRemovalInfo, item.id, item.revision, pkg?.deleting]);
  const license = useModelLicense(tab === 'license' ? target : undefined);
  const packageTerms = pkg?.terms;
  const termsAlreadyShown = license.notice?.review_notes === packageTerms || license.notice?.records.some(record =>
    record.license.restrictions.includes(packageTerms ?? ''));
  const { runtime, job, path } = modelOperations(item, management);
  const firstInstall = inCatalog && !(pkg?.installed ?? record?.installed);
  const busy = management.state !== 'connected' || management.pending;
  const latestMaintenance = management.status?.installations[`model-maintenance/${item.id}`];
  const maintenance = hidePreviousCheck ? undefined : latestMaintenance;
  const modelBusy = activeJob(job) || activeJob(latestMaintenance);
  const offer = maintenance?.revision === item.revision && maintenance.action === (firstInstall ? 'review' : 'check')
    ? maintenance.offer : undefined;
  const reviewToken = offer?.token;
  useEffect(() => {
    if (reviewUpdate && reviewToken) reviewPanel.current?.scrollIntoView({ block: 'nearest' });
  }, [reviewUpdate, reviewToken]);
  const compatibilityReason = maintenance?.revision === item.revision && maintenance.review_reason;
  const status = resourceStatus(item, management);
  const guarded = (action: ManagementAction): ManagementAction => ({ ...action, run: () => setConfirmation(action) });
  const runPackage = (action: ModelPackageAction) => {
    if (pkg) void management.run(() => projectCall('production_package_state', {
      payload: { model: pkg.id, revision: pkg.active, action, approved: action === 'delete' && canDelete },
    }));
  };
  const openRemoval = (mode: 'remove' | 'delete') => {
    setCanDelete(false);
    setRemovalMode(mode);
  };
  const deleteTitle = pkg?.orphan_runtime ? tr('Permanently delete runtime', '永久删除运行环境')
    : tr('Permanently delete model', '永久删除模型');
  const removeTitle = tr('Remove model', '移除模型');
  const maintain = async (action: ModelMaintenanceAction, candidate?: ModelUpdateOffer) => {
    if (action === 'check' || action === 'review') setHidePreviousCheck(true);
    const accepted = await management.run(() => projectCall('production_model_maintenance', {
      payload: { model: item.id, revision: item.revision, action, token: candidate?.token, approved: !!candidate },
    }));
    if (accepted) setHidePreviousCheck(false);
  };
  const verify: ManagementAction = { label: tr('Verify model', '验证模型'), disabled: packageBusy || modelBusy || !pkg?.can_verify,
    run: () => { setReviewUpdate(false); void maintain('verify'); } };
  let primary: ManagementAction | undefined;
  if (pkg?.removed) {
    primary = { label: tr('Restore model', '恢复模型'), disabled: packageBusy || modelBusy || pkg.deleting, run: () => runPackage('restore') };
  } else if (!pkg?.orphan_runtime && !isRetiredTts(item.id)) {
    if (!firstInstall && pkg && !pkg.enabled) primary = { label: tr('Enable', '启用'), disabled: packageBusy || modelBusy, run: () => runPackage('enable') };
    else if (firstInstall && pkg?.online_acquisition === 'available') primary = {
      label: tr('Review online installation', '审核在线安装'), disabled: packageBusy || modelBusy,
      run: () => { setReviewUpdate(true); void maintain('review'); },
    };
    else if (pkg?.can_verify && status !== 'ready') primary = verify;
  }
  const managedLocation = management.data?.storage.locations.models;
  const exactLocation = removalInfo?.locations[0] ?? pkg?.model_path ?? path;
  const canShowLocation = exactLocation || managedLocation && (pkg?.installed || record?.installed || pkg?.removed || pkg?.orphan_runtime);
  const unavailable = tr('Online updates are unavailable for this model.', '此模型不支持在线更新。');
  const limits: Record<string, string> = {
    conversion_review: tr('A new converted artifact needs provenance and license review before installation.',
      '新版转换文件需要审核来源和许可后才能安装。'),
    checkpoint_review: tr('The checkpoint format requires review before a new revision can be loaded.',
      '加载新版前需要审核检查点格式。'),
    composite: tr('This model combines separately sourced checkpoints that must be reviewed together.',
      '此模型包含来自不同来源的检查点，需要一并审核。'),
    evaluation: tr('New evaluation-only checkpoint revisions require separate licensing and runtime review.',
      '仅供评估的新版检查点需要单独审核许可和运行时。'),
    runtime_review: tr('A new model revision needs compatibility review with the pinned Windows runtime.',
      '新版模型需要与固定的 Windows 运行时进行兼容性审核。'),
    native_executable: tr('This update replaces a native Windows executable and requires separate review.',
      '此更新会替换 Windows 原生可执行文件，需要单独审核。'),
    managed_vision_runtime: tr('This tool is maintained through the pinned Voxora vision runtime.',
      '此工具通过固定版本的 Voxora 视觉运行时维护。'),
  };
  const installReason = pkg?.online_update_limit ? limits[pkg.online_update_limit] ?? unavailable : unavailable;
  const checkReason = item.id === 'demucs-htdemucs'
    ? tr('The available checkpoints are restricted to scientific use.', '可用的检查点仅限科研使用。')
    : pkg && !pkg.media_tool && item.id.startsWith('local-')
      ? tr('Imported packages use the manual update path.', '导入的模型包通过手动方式更新。')
      : pkg?.online_update_limit === 'managed_vision_runtime' ? installReason : unavailable;
  const runtimeReason = tr('A compatible local runtime is required to install an update.', '安装更新需要兼容的本地运行时。');
  const acquisitionReason = pkg?.online_acquisition === 'runtime_missing'
    ? tr('Install the compatible local runtime before adding this model.', '添加此模型前，请先安装兼容的本地运行环境。')
    : pkg?.online_acquisition === 'review_required' ? installReason
    : pkg?.online_acquisition === 'incompatible' ? tr('This model has no approved online installation package.', '此模型没有获准的在线安装包。') : undefined;
  type MenuAction = Pick<ManagementAction, 'label' | 'disabled'> & {
    run?: ManagementAction['run']; icon: ComponentProps<typeof MenuItem>['icon']; reason?: string;
  };
  const storageAction: MenuAction = {
    label: pkg?.orphan_runtime ? tr('Runtime storage location', '运行环境存储位置')
      : tr('Model storage location', '模型存储位置'), icon: <FolderOpen20Regular />, disabled: !canShowLocation,
    run: () => { setLocationError(undefined); showLocation(value => !value); },
  };
  const actionGroups: MenuAction[][] = (pkg?.removed && primary || pkg?.orphan_runtime) ? [[
    ...(primary && !pkg?.orphan_runtime ? [{ ...primary, icon: <ArrowUndo20Regular /> }] : []),
    storageAction,
    { label: deleteTitle, icon: <Delete20Regular />, disabled: packageBusy || modelBusy, run: () => openRemoval('delete') },
  ]] : [
    [
      { label: tr('Check for updates', '检查更新'), icon: <Search20Regular />,
        reason: pkg?.online_update_check ? undefined : checkReason, disabled: packageBusy || modelBusy,
        run: () => { setReviewUpdate(false); void maintain('check'); } },
      { label: tr('Update model online', '在线更新模型'), icon: <ArrowDownload20Regular />,
        reason: !pkg?.online_updates ? pkg?.online_update_limit ? installReason : checkReason
          : compatibilityReason ? projectMessage(tr, compatibilityReason) : !pkg.can_verify ? runtimeReason : undefined,
        disabled: packageBusy || modelBusy, run: () => {
          setReviewUpdate(true);
          if (!offer) void maintain('check');
        } },
      { label: tr('Import updated model', '导入更新后的模型'), icon: <ArrowUpload20Regular />,
        reason: pkg?.can_import_update ? undefined : tr('This model has no supported offline revision package.', '此模型没有受支持的离线版本包。'),
        disabled: packageBusy || modelBusy, run: () => {
          if (pkg) void management.run(() => pickModelPackage({ model: pkg.id, revision: pkg.active }));
        } },
    ],
    [
      { ...verify, icon: <CheckmarkCircle20Regular /> },
      { ...guarded({ label: tr('Rollback', '回滚'), disabled: packageBusy || modelBusy || !pkg?.can_rollback,
          run: () => runPackage('rollback') }), icon: <ArrowUndo20Regular /> },
      { label: pkg?.enabled === false ? tr('Enable', '启用') : tr('Disable', '禁用'),
        icon: pkg?.enabled === false ? <Play20Regular /> : <Prohibited20Regular />,
        disabled: packageBusy || modelBusy || !pkg || pkg.removed || pkg.media_tool, run: () => runPackage(pkg?.enabled ? 'disable' : 'enable') },
      storageAction,
    ],
    [
      { label: removeTitle, disabled: packageBusy || modelBusy || !pkg?.installed,
        run: () => openRemoval('remove'), icon: <Delete20Regular /> },
    ],
  ];
  const version = /^v?\d+\.\d+(?:\.\d+)?(?:-[a-z]+\d*)?$/i.test(item.revision) ? item.revision : undefined;
  const artifacts = record?.artifacts;
  const fileBytes = artifacts?.length && artifacts.every(file => typeof file.size_bytes === 'number')
    ? artifacts.reduce((total, file) => total + (file.size_bytes ?? 0), 0) : undefined;
  const locale = tr('en', 'zh-CN');
  const localizedLanguage = new Intl.DisplayNames(locale, { type: 'language' });
  function languageName(language: string) {
    try { return localizedLanguage.of(language) ?? language; }
    catch { return language; }
  }
  const languages = pkg?.languages?.length ? pkg.languages : record?.languages ?? item.engine?.languages;
  const size = fileBytes && Number.isSafeInteger(fileBytes)
    ? new Intl.NumberFormat(locale, { maximumFractionDigits: 1 }).format(fileBytes / (fileBytes >= 2 ** 30 ? 2 ** 30 : 2 ** 20)) +
      (fileBytes >= 2 ** 30 ? ' GiB' : ' MiB') : undefined;
  const estimateLabel = tr('Estimated disk space released', '预计释放的磁盘空间');
  const estimate = removalInfo ? formatBytes(removalInfo.recoverable_bytes, locale)
    : removalError ? tr('Unavailable', '不可用') : tr('Calculating…', '正在计算…');
  const runtimeEstimate: [string, string | undefined] = [tr('Exclusive runtime', '专用运行环境'),
    removalInfo?.runtime_bytes == null ? undefined : formatBytes(removalInfo.runtime_bytes, locale)];
  const defaultWarning = tr('Change the model assignment in Setting → AI Defaults before permanently deleting this model.',
    '永久删除此模型前，请先在设置 → AI 默认项中更改模型分配。');
  const weightsLicense = pkg?.licenses?.find(entry => entry.kind === 'model_weights')?.license.identifier;
  const description = item.id === 'whisper-tiny-en'
    ? tr('Compact English speech recognition for the Faster-Whisper runtime.', '适用于 Faster-Whisper 运行环境的轻量英语语音识别模型。')
    : undefined;
  const tabs = [{ id: 'overview', label: tr('Overview', '概览') }, { id: 'license', label: tr('License', '许可') }] as const;
  return <div className="module-stack management-detail-layout" data-model-package={pkg?.id}>
    <WorkspaceTabs items={[...tabs]} value={tab} onChange={setTab} label={tr('Model details', '模型详情')} panel="local-model-detail" />
    <div className="module-stack management-scroll" id={`local-model-detail-${tab}`} role="tabpanel" aria-labelledby={`local-model-detail-tab-${tab}`}>
      {tab === 'overview' ? <>
        <DetailFacts rows={[
          [tr('Status', '状态'), firstInstall ? catalogStatus(item, tr) : <TechnicalStatus status={status} job={job} tr={tr} />],
          [tr('Category', '类别'), categoryLabel(item, tr)],
          [tr('Description', '说明'), firstInstall ? description : undefined],
          [tr('Capabilities', '能力'), item.capabilities.map(value => capabilityName(tr, value)).join(' · ')],
          [tr('Supported devices', '支持的设备'), deviceNames(item)],
          [tr('Languages', '语言'), languages?.map(languageName).join(' · ')],
          [tr('Version', '版本'), version],
          [tr('Model files', '模型文件'), pkg?.removed ? undefined : size],
          [tr('Retained model files', '保留的模型文件'), pkg?.removed ? removalInfo ? formatBytes(removalInfo.retained_bytes, locale)
            : removalError ? tr('Unavailable', '不可用') : tr('Calculating…', '正在计算…') : undefined],
          [estimateLabel, pkg?.removed || pkg?.orphan_runtime ? estimate : undefined],
          runtimeEstimate,
          [tr('Runtime', '运行环境'), firstInstall ? [pkg?.runtime, pkg?.runtime_version].filter(Boolean).join(' ') : undefined],
          [tr('RAM', '内存'), firstInstall && pkg?.ram_mib ? `${pkg.ram_mib} MiB` : undefined],
          [tr('VRAM', '显存'), firstInstall && pkg?.vram_mib ? `${pkg.vram_mib} MiB` : undefined],
          [tr('License', '许可'), [firstInstall && weightsLicense, restrictionLabel(item, tr)].filter(Boolean).join(' · ')],
          [tr('Previous version', '上一版本'), pkg?.can_rollback ? tr('Available for rollback', '可回滚') : undefined],
        ]} />
        {runtime && !runtime.available && <p>{firstInstall && pkg?.online_acquisition === 'available'
          ? tr('Installation includes the isolated CPU runtime.', '安装时将一并下载独立的 CPU 运行环境。')
          : tr('A compatible isolated runtime is required before verification or download.',
          '验证或下载前需要兼容的独立运行时。')}</p>}
        {firstInstall && acquisitionReason && <p>{acquisitionReason}</p>}
        {pkg?.removed && <p>{pkg.deleting
          ? tr('Permanent deletion started. Retry deletion to remove remaining files.', '永久删除已开始。请重试删除以移除剩余文件。')
          : tr('Files are retained for recovery.', '文件已保留以便恢复。')}</p>}
        {(pkg?.removed || pkg?.orphan_runtime) && removalError !== undefined && <p role="alert">{projectMessage(tr, removalError)}</p>}
        {job?.error && <Operation job={job} tr={tr} />}
        <MaintenanceStatus job={maintenance} revision={item.revision} tr={tr} />
        {reviewUpdate && offer && <section ref={reviewPanel} className="management-confirm module-stack" aria-label={firstInstall
          ? tr('Review model installation', '审核模型安装') : tr('Review model update', '审核模型更新')}>
          <DetailFacts rows={[
            [tr('Revision', '版本'), offer.revision],
            [tr('Source', '来源'), <span style={{ overflowWrap: 'anywhere' }}>{offer.source}</span>],
            [tr('License for this revision', '此版本的许可'), <span style={{ overflowWrap: 'anywhere' }}>
              {offer.license} <br />{offer.license_url}
            </span>],
            [tr('Download size', '下载大小'), `${new Intl.NumberFormat(locale, { maximumFractionDigits: 1 }).format(offer.bytes / 1024 ** 2)} MiB`],
          ]} />
          {offer.restrictions.map(text => <small key={text}>{text}</small>)}
          <small>{tr('Review the source terms before approving this revision. Commercial use and redistribution require separate review.',
            '批准此版本前，请查看来源条款。商业使用和再分发需要单独审核。')}</small>
          <div className="action-row">
            <Button appearance="primary" disabled={packageBusy || modelBusy} onClick={() => {
              setReviewUpdate(false);
              void maintain(firstInstall ? 'acquire' : 'update', offer);
            }}>{firstInstall ? tr('Agree and install model', '同意并安装模型') : tr('Agree and install update', '同意并安装更新')}</Button>
            <Button onClick={() => setReviewUpdate(false)}>{tr('Cancel', '取消')}</Button>
          </div>
        </section>}
        {location && <section className="management-confirm module-stack">
          <DetailFacts rows={[[exactLocation ? tr('Installation location', '安装位置') : tr('Model storage location', '模型存储位置'),
            exactLocation ?? managedLocation]]} />
          {managedLocation && <Button disabled={busy} onClick={() => {
            setLocationError(undefined);
            void exportAction({ kind: 'open_managed', location: 'models' }).catch(setLocationError);
          }}>{tr('Open model storage', '打开模型存储位置')}</Button>}
          {locationError !== undefined && <p role="alert">{projectMessage(tr, locationError)}</p>}
          <Button onClick={() => showLocation(false)}>{tr('Close location', '关闭位置')}</Button>
        </section>}
      </> : <>
        <LicenseNotice model={target} tr={tr} license={license} compact />
        {packageTerms && !termsAlreadyShown && <section><strong>{tr('Package terms', '模型包条款')}</strong><p>{packageTerms}</p></section>}
      </>}
      {confirmation && <section className="management-confirm module-stack" aria-label={tr('Confirm action', '确认操作')}>
        <strong>{confirmation.label}</strong>
        <div className="action-row">
          <Button appearance="primary" disabled={busy || confirmation.disabled}
            onClick={() => { confirmation.run(); setConfirmation(undefined); }}>{tr('Confirm', '确认')}</Button>
          <Button onClick={() => setConfirmation(undefined)}>{tr('Cancel', '取消')}</Button>
        </div>
      </section>}
      {management.error !== undefined && <p role="alert">{projectMessage(tr, management.error)}</p>}
    </div>
    {tab === 'overview' && (!firstInstall || primary || activeJob(maintenance)) && <div className="action-row management-detail-actions">
      {primary && <Button appearance="primary" disabled={primary.disabled} onClick={primary.run}>{primary.label}</Button>}
      {maintenance?.action === 'acquire' && activeJob(maintenance) && <Button disabled={busy}
        onClick={() => void maintain('cancel_acquisition')}>{tr('Cancel installation', '取消安装')}</Button>}
      {!firstInstall && <Menu>
        <MenuTrigger disableButtonEnhancement><Button>{tr('Manage model', '管理模型')}</Button></MenuTrigger>
        <MenuPopover><MenuList>{actionGroups.map((group, index) => <Fragment key={group[0].label}>
          {index > 0 && <MenuDivider />}
          {group.map(({ label, icon, reason, disabled, run }) => reason ? (
            <Tooltip key={label} content={reason} relationship="description">
              <MenuItem icon={icon} disabled>{label}</MenuItem>
            </Tooltip>
          ) : <MenuItem key={label} icon={icon} disabled={disabled} onClick={run}>{label}</MenuItem>)}
        </Fragment>)}</MenuList></MenuPopover>
      </Menu>}
    </div>}
    <Dialog open={!!removalMode} onOpenChange={(_, data) => { if (!data.open) setRemovalMode(undefined); }}>
      <DialogSurface className="management-dialog"><DialogBody>
        <DialogTitle>{pkg?.removed || pkg?.orphan_runtime ? deleteTitle : removeTitle}</DialogTitle>
        <DialogContent className="module-stack management-scroll">
          <strong>{item.name}</strong>
          {!pkg?.removed && !pkg?.orphan_runtime && <RadioGroup value={removalMode} aria-label={tr('Removal options', '移除选项')}
            onChange={(_, data) => openRemoval(data.value === 'delete' ? 'delete' : 'remove')}>
            <Radio value="remove" label={tr('Remove from inventory', '从清单移除')} />
            <Radio value="delete" label={deleteTitle} />
          </RadioGroup>}
          {removalMode === 'remove' && <p>{tr('Move this model to Recovery and keep its files for restoration.',
            '将此模型移至恢复列表，并保留文件以供恢复。')}</p>}
          {removalMode === 'delete' && <>
            <DetailFacts rows={[[estimateLabel, estimate], ...(pkg?.orphan_runtime ? [] : [runtimeEstimate])]} />
            {removalError !== undefined && <p role="alert">{projectMessage(tr, removalError)}</p>}
            {assignedDefault && <p role="alert">{defaultWarning}</p>}
            <Checkbox checked={canDelete} onChange={(_, data) => setCanDelete(data.checked === true)}
              label={pkg?.orphan_runtime ? tr('I understand this permanently deletes the unused runtime.',
                '我了解此操作会永久删除未使用的运行环境。')
                : tr('I understand this permanently deletes the dedicated files and saved revisions.',
                  '我了解此操作会永久删除模型专用文件及已保存的版本。')} />
          </>}
        </DialogContent>
        <DialogActions>
          <Button appearance="primary" disabled={busy || modelBusy ||
            (removalMode === 'delete' && (!canDelete || !removalInfo || assignedDefault))}
            onClick={() => { if (removalMode) runPackage(removalMode); setRemovalMode(undefined); }}>{tr('Confirm', '确认')}</Button>
          <Button onClick={() => setRemovalMode(undefined)}>{tr('Cancel', '取消')}</Button>
        </DialogActions>
      </DialogBody></DialogSurface>
    </Dialog>

  </div>;
}
