import { useState } from 'react';
import { Button, Checkbox, Field, Input } from '@fluentui/react-components';
import { ArrowClockwise20Regular, CheckmarkCircle20Regular, DataUsage20Regular, Delete20Regular,
  Key20Regular, Play20Regular, Prohibited20Regular, Receipt20Regular, Tag20Regular } from '@fluentui/react-icons';
import { exportAction, projectCall, type CloudModel, type CloudModelAction } from '../projectClient';
import { projectMessage } from '../projectMessages';
import type { Translate } from '../ui';
import { capabilityName, categoryLabels, DetailFacts, ManageMenu, ManagementDialog, ManagementFeedback,
  ManagementFilters, ManagementHeading, MasterDetail, modelCategory, type Management } from './AiManagement';
import { LocalModelInventory, type InventoryRow } from './LocalModelInventory';

const openAi = 'openai-responses';
const categories = ['all', 'stt', 'tts', 'llm'];
const legacySpeech = new Set(['tts-1', 'tts-1-hd', 'gpt-4o-mini-tts']);
type View = 'credential' | 'disconnect' | 'add' | 'remove';

export function CloudManager({ tr, management }: { tr: Translate; management: Management }) {
  const connection = management.status?.cloud?.[openAi];
  const [addCategory, setAddCategory] = useState('all');
  const [search, setSearch] = useState('');
  const [selection, setSelection] = useState<string[]>([]);
  const [providerCatalog, setProviderCatalog] = useState<{ generation: string; models: string[] }>();
  const [modelId, setModelId] = useState('');
  const [view, setView] = useState<View>();
  const [key, setKey] = useState('');
  const [dashboardError, setDashboardError] = useState<unknown>();
  const busy = management.pending || management.state !== 'connected';
  const models = Object.entries(connection?.models ?? {});
  const registered = models.filter(([, model]) => model.registered);
  const configured = !!connection?.configured;
  const selected = modelId && connection?.models[modelId]?.registered ? connection.models[modelId] : undefined;
  const categoryLabel = (model: CloudModel) => tr(...categoryLabels[modelCategory(model.capabilities)]);
  const capabilities = (model: CloudModel) => model.capabilities.map(value => capabilityName(tr, value)).join(' · ');
  const query = search.trim().toLocaleLowerCase();
  const providerModels = providerCatalog?.generation === connection?.generation ? providerCatalog?.models : undefined;
  const providerIds = new Set(providerModels);
  const catalog = new Map(models.map(([id, model]) => [id, model]));
  const choices = [...new Set([...models.map(([id]) => id), ...providerIds])].sort().filter(id => {
    const model = catalog.get(id);
    return (addCategory === 'all' || (model && modelCategory(model.capabilities) === addCategory)) &&
      [id, ...(model ? [categoryLabel(model), capabilities(model)] : [])]
        .some(value => value.toLocaleLowerCase().includes(query));
  });
  const canRegister = (id: string) => {
    const model = catalog.get(id);
    return !!model && model.active !== false && !model.registered && (!configured || providerIds.has(id));
  };
  const selectedModels = selection.filter(canRegister);
  const status = (model: CloudModel) => {
    if (model.active === false) return ['unavailable', tr('Unavailable', '不可用')];
    if (model.disabled) return ['disabled', tr('Disabled', '已禁用')];
    return model.verified ? ['verified', tr('Verified', '已验证')] : ['unverified', tr('Unverified', '未验证')];
  };
  const rows: InventoryRow[] = registered.map(([id, model]) => {
    const [statusKey, label] = status(model);
    return { key: id, id, model: id, provider: connection?.name, category: categoryLabel(model),
      date: model.registered_at ? Date.parse(model.registered_at) : undefined,
      statusKey, status: label, statusContent: label };
  });
  const close = () => { setKey(''); setView(undefined); };
  const editKey = () => { setKey(''); setView('credential'); };
  const addModel = () => {
    setSelection([]);
    setProviderCatalog(undefined);
    setAddCategory('all');
    setSearch('');
    setView('add');
    if (configured) void refreshCatalog();
  };
  const verifyConnection = () => void management.run(() => projectCall('production_credential_verify', {}));
  async function setCredential(value: string | null) {
    setKey('');
    if (await management.run(() => projectCall('production_credential', { payload: { key: value } }))) close();
  }
  async function changeModel(action: CloudModelAction, model: string) {
    if (await management.run(() => projectCall('production_openai_model', { payload: { model, action } }))) {
      if (action === 'remove') { setModelId(''); close(); }
    }
  }
  async function refreshCatalog() {
    setProviderCatalog(undefined);
    await management.run(async () => {
      const result = await projectCall('production_cloud_catalog', { provider: openAi });
      const generation = result.status.cloud?.[openAi]?.generation;
      if (generation) setProviderCatalog({ generation, models: result.models });
      return result.status;
    });
  }
  async function registerModels() {
    if (!selectedModels.length) return;
    if (await management.run(() => projectCall('production_cloud_register', {
      provider: openAi, payload: { models: selectedModels },
    }))) {
      setModelId(selectedModels.length === 1 ? selectedModels[0] : '');
      close();
    }
  }
  async function openDashboard(page: 'pricing' | 'usage' | 'billing') {
    setDashboardError(undefined);
    try { await exportAction({ kind: 'openai_dashboard', page }); }
    catch (problem) { setDashboardError(problem); }
  }
  const feedback = <ManagementFeedback management={management} tr={tr} />;
  const cancelButton = <Button onClick={close}>{tr('Cancel', '取消')}</Button>;
  const removeLabel = tr('Remove model', '移除模型');
  const connectionLabels = {
    connected: tr('Connected', '已连接'),
    not_connected: tr('Not connected', '未连接'),
    not_verified: tr('Not verified', '未验证'),
    connection_failed: tr('Connection failed', '连接失败'),
  };
  return <section className="management-page module-stack cloud-models">
    <ManagementHeading title={tr('Cloud APIs', '云端 API')}>
      <Button appearance="primary" disabled={busy || !connection || configured} onClick={editKey}>
        {tr('Add connection', '添加连接')}</Button>
    </ManagementHeading>
    {connection && <section className="cloud-model-toolbar" aria-label={tr('Provider connection', '提供方连接')}>
      <div className="cloud-model-provider">
        <h2>{connection.name}</h2><span role="status">{connectionLabels[connection.connection_status]}</span>
      </div>
      <div className="action-row">
        <ManageMenu label={tr('Manage connection', '管理连接')} actions={[
          { label: tr('Configure API key', '配置 API 密钥'), icon: <Key20Regular />, run: editKey, disabled: busy },
          { label: tr('Verify connection', '验证连接'), icon: <CheckmarkCircle20Regular />, run: verifyConnection, disabled: busy || !configured },
          { label: tr('View API pricing', '查看 API 定价'), icon: <Tag20Regular />, dividerBefore: true,
            run: () => void openDashboard('pricing') },
          { label: tr('View API usage', '查看 API 用量'), icon: <DataUsage20Regular />, run: () => void openDashboard('usage') },
          { label: tr('View billing', '查看账单'), icon: <Receipt20Regular />, run: () => void openDashboard('billing') },
          { label: tr('Remove connection', '移除连接'), icon: <Delete20Regular />, dividerBefore: true,
            run: () => setView('disconnect'), disabled: busy || !configured },
        ]} />
        <Button disabled={busy} onClick={addModel}>{tr('Add model', '添加模型')}</Button>
      </div>
    </section>}
    {dashboardError !== undefined && <p role="alert">{projectMessage(tr, dashboardError)}</p>}
    {!view && !selected && feedback}
    {connection && <MasterDetail tr={tr} close={() => setModelId('')} title={selected && !view ? modelId : undefined}
      inventory={<LocalModelInventory cloud rows={rows} selected={selected ? modelId : undefined} select={setModelId} tr={tr}
        empty={rows.length ? tr('No cloud models match the filters.', '没有符合筛选条件的云端模型。')
          : tr('No cloud models registered.', '尚未注册云端模型。')} />}
      detail={selected && !view ? <div className="module-stack management-detail-layout">
        <div className="module-stack management-scroll">
          <DetailFacts rows={[
            [tr('Provider', '提供方'), connection.name],
            [tr('Category', '类别'), categoryLabel(selected)],
            [tr('Capabilities', '能力'), capabilities(selected)],
            [tr('Access status', '访问状态'), status(selected)[1]],
          ]} />
          {feedback}
        </div>
        <div className="action-row management-detail-actions">
          <ManageMenu label={tr('Manage model', '管理模型')} actions={[
            { label: tr('Verify model access', '验证模型访问权限'), icon: <CheckmarkCircle20Regular />, run: () => void changeModel('verify', modelId),
              disabled: busy || !configured || selected.disabled || selected.active === false },
            { label: selected.disabled ? tr('Enable model', '启用模型') : tr('Disable model', '禁用模型'),
              icon: selected.disabled ? <Play20Regular /> : <Prohibited20Regular />,
              run: () => void changeModel(selected.disabled ? 'enable' : 'disable', modelId), disabled: busy },
            { label: removeLabel, icon: <Delete20Regular />, dividerBefore: true, run: () => setView('remove'), disabled: busy },
          ]} />
        </div>
      </div> : undefined} />}
    {view === 'credential' && <ManagementDialog title={configured ? tr('Configure API key', '配置 API 密钥') : tr('Add connection', '添加连接')}
      close={close} actions={<>{cancelButton}<Button appearance="primary" disabled={busy || !key.trim()}
        onClick={() => void setCredential(key.trim())}>{tr('Save credential', '保存凭据')}</Button></>}>
      <Field label={tr('OpenAI API key', 'OpenAI API 密钥')}><Input type="password" autoComplete="off" spellCheck={false}
        value={key} maxLength={510} onChange={(_, data) => setKey(data.value)} /></Field>
      <p>{tr('The key is stored in Windows Credential Manager. Verification uses provider metadata. Production requests require approval in the originating workflow.',
        '密钥保存在 Windows 凭据管理器中。验证使用提供方元数据。生产请求需在发起工作流中获得批准。')}</p>
      {feedback}
    </ManagementDialog>}
    {view === 'disconnect' && <ManagementDialog title={tr('Remove connection', '移除连接')} close={close}
      actions={<>{cancelButton}<Button appearance="primary" disabled={busy} onClick={() => void setCredential(null)}>
        {tr('Remove connection', '移除连接')}</Button></>}>
      <p>{tr('Remove the saved key and revoke model access verification? Registered models will remain in the inventory.',
        '要移除已保存的密钥并撤销模型访问验证吗？已注册模型将保留在清单中。')}</p>{feedback}
    </ManagementDialog>}
    {view === 'add' && <ManagementDialog title={tr('Add cloud model', '添加云端模型')} close={close} contained
      actions={<>{cancelButton}<Button appearance="primary" disabled={busy || !selectedModels.length}
        onClick={() => void registerModels()}>{tr('Register selected models', '注册所选模型')}</Button></>}>
      <div className="module-stack management-list">
        <ManagementFilters tr={tr} category={addCategory} categories={categories} search={search}
          searchLabel={tr('Search cloud models', '搜索云端模型')} setSearch={setSearch} setCategory={setAddCategory}>
          <Button icon={<ArrowClockwise20Regular />} disabled={busy || !configured}
            onClick={() => void refreshCatalog()}>{tr('Refresh model list', '刷新模型列表')}</Button>
        </ManagementFilters>
        {!configured && <p>{tr('Configure an API key to check provider availability.', '配置 API 密钥后即可检查提供方的模型可用性。')}</p>}
        {feedback}
        <div className="cloud-model-catalog management-viewport management-scroll" role="region" tabIndex={0} aria-label={tr('Cloud model catalog', '云端模型目录')}>
          <table>
            <thead><tr><th scope="col">{tr('Model', '模型')}</th><th scope="col">{tr('Category', '类别')}</th></tr></thead>
            <tbody>{choices.length ? choices.map(id => {
              const model = catalog.get(id);
              const compatibility = !model ? tr('Unsupported by Voxora Studio', 'Voxora Studio 不支持')
                : model.active === false ? tr('Unavailable in Voxora Studio', 'Voxora Studio 中不可用')
                  : tr('Supported by Voxora Studio', 'Voxora Studio 支持');
              const availability = providerIds.has(id) ? tr('Available from provider', '提供方可用')
                : providerModels ? tr('Not listed for this API key', '此 API 密钥的模型列表中没有此模型')
                  : tr('Provider availability not checked', '尚未检查提供方可用性');
              return <tr key={id} data-cloud-candidate={id}>
                <td><div className="cloud-model-choice">
                  <Checkbox aria-label={tr(`Select ${id}`, `选择 ${id}`)} checked={selectedModels.includes(id)}
                    disabled={busy || !canRegister(id)} onChange={(_, data) =>
                      setSelection(previous => data.checked ? [...previous, id] : previous.filter(item => item !== id))} />
                  <div><span>{id}</span>
                    <small>{[model?.registered && tr('Already registered', '已注册'), compatibility, availability].filter(Boolean).join(' · ')}</small>
                    {model?.active !== false && legacySpeech.has(id) &&
                      <small>{tr('Legacy Speech route. Scheduled retirement: January 6, 2027 (UTC).',
                        '旧版语音接口。计划停用时间：2027 年 1 月 6 日（UTC）。')}</small>}
                  </div>
                </div></td>
                <td>{model ? categoryLabel(model) : '—'}</td>
              </tr>;
            }) : <tr><td colSpan={2}>{tr('No cloud models match your search.', '没有符合搜索条件的云端模型。')}</td></tr>}</tbody>
          </table>
        </div>
        <small role="status">{tr(`${selectedModels.length} selected`, `已选择 ${selectedModels.length} 个模型`)}</small>
      </div>
    </ManagementDialog>}
    {view === 'remove' && selected && <ManagementDialog title={removeLabel} close={close}
      actions={<>{cancelButton}<Button appearance="primary" disabled={busy} onClick={() => void changeModel('remove', modelId)}>
        {tr('Remove', '移除')}</Button></>}>
      <p>{tr(`Remove ${modelId} from the model inventory?`, `要从模型清单中移除 ${modelId} 吗？`)}</p>{feedback}
    </ManagementDialog>}
  </section>;
}
