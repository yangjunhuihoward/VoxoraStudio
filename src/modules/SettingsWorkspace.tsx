import { useEffect, useState } from 'react';
import { Button } from '@fluentui/react-components';
import { appearances, uiScales, type Appearance } from '../appearance';
import { HardwareDetails, StorageDetails, useBackend } from '../backendDiagnostics';
import { exportAction } from '../projectClient';
import { projectMessage } from '../projectMessages';
import { OverflowText, Panel, SelectField, type Translate } from '../ui';
import { AdvancedSettings } from '../workspace';
import { WorkspaceTabs } from '../WorkspaceTabs';
import { updatePreferences, useWorkflowPreferences, type DefaultScope } from '../workflowPreferences';
import { HelpAbout } from './HelpAbout';
import { capabilityLabels, ProfileChoice, WorkflowAI, type Capability } from './WorkflowAI';

export const demoEngines = {
  STT: ['Faster-Whisper'],
  LLM: ['OpenAI GPT', 'Claude'],
  TTS: ['Kokoro', 'Chatterbox'],
};
export type DemoEngines = { [category in keyof typeof demoEngines]: string };
export const demoDefaults: DemoEngines = { STT: demoEngines.STT[0], LLM: demoEngines.LLM[0], TTS: demoEngines.TTS[0] };
const storageKeys = ['models', 'runtimes', 'processing', 'cache'] as const;

function WorkflowStorage({ tr }: { tr: Translate }) {
  const backend = useBackend();
  const [directory, setDirectory] = useState<string | null>(null);
  const [problem, setProblem] = useState<unknown>();
  const ready = backend.state === 'connected';
  useEffect(() => {
    if (ready) void exportAction({ kind: 'location' }).then(result => setDirectory(result.directory), setProblem);
  }, [ready]);

  const labels = {
    models: tr('Model storage location', '模型存储位置'), runtimes: tr('AI runtimes', 'AI 运行时'),
    processing: tr('Processing files', '处理文件'), cache: tr('Processing cache', '处理缓存'),
  };
  return <Panel title={tr('Storage locations', '存储位置')}>
    <div className="module-stack">
      {storageKeys.map(key => <div className="storage-row" key={key}>
        <strong>{labels[key]}</strong>
        <OverflowText preserveEnd value={backend.data?.storage.locations[key] ?? tr('Unavailable', '不可用')} />
        <Button disabled={!ready} onClick={() => void exportAction({ kind: 'open_managed', location: key }).catch(setProblem)}>
          {tr('Browse', '浏览')}</Button>
      </div>)}
      <div className="storage-row">
        <strong>{tr('Default export folder', '默认导出文件夹')}</strong>
        <OverflowText preserveEnd value={directory ?? tr('Choose a folder', '选择文件夹')} />
        <Button disabled={!ready} onClick={() => {
          setProblem(undefined);
          void exportAction({ kind: 'browse', chinese: tr('en', 'zh') === 'zh' }).then(result => setDirectory(result.directory), setProblem);
        }}>{tr('Browse', '浏览')}</Button>
      </div>
      {problem !== undefined && <p role="alert">{projectMessage(tr, problem)}</p>}
      <AdvancedSettings title={tr('Storage details', '存储详情')}><StorageDetails tr={tr} /></AdvancedSettings>
    </div>
  </Panel>;
}

export function SettingsWorkspace({ tr, chinese, onLanguage, appearance, onAppearance, appearanceLabel, scale, onScale, engines, onEngine }: {
  tr: Translate; chinese: boolean; onLanguage: (chinese: boolean) => void;
  appearance: Appearance; onAppearance: (value: string) => void; appearanceLabel: (value: Appearance) => string;
  scale: string; onScale: (value: string) => void;
  engines: DemoEngines; onEngine: (category: keyof DemoEngines, value: string) => void;
}) {
  const [tab, setTab] = useState<'general' | 'ai' | 'storage' | 'hardware' | 'about'>('general');
  const [scope, setScope] = useState<Extract<DefaultScope, 'global' | 'live' | 'file'>>('global');
  const preferences = useWorkflowPreferences();
  const tabs = [
    { id: 'general', label: tr('General', '常规') },
    { id: 'ai', label: tr('AI Defaults', 'AI 默认配置') },
    { id: 'storage', label: tr('Storage', '存储') },
    { id: 'hardware', label: tr('Hardware', '硬件') },
    { id: 'about', label: tr('About', '关于') },
  ] as const;
  return <section className="module-stack settings-workspace">
    <WorkspaceTabs items={[...tabs]} value={tab} onChange={setTab} label={tr('Settings categories', '设置类别')} panel="settings-panel" />
    <div id={`settings-panel-${tab}`} role="tabpanel" aria-labelledby={`settings-panel-tab-${tab}`} className="module-stack">
      {tab === 'general' && <Panel title={tr('Appearance and language', '外观与语言')}>
        <div className="module-stack general-settings">
          <SelectField label={tr('Application theme', '应用主题')} value={appearance} options={appearances}
            optionLabel={value => appearanceLabel(value as Appearance)} onChange={onAppearance} />
          <SelectField label={tr('Interface scale', '界面缩放')} value={scale} options={uiScales} onChange={onScale} />
          <SelectField label={tr('Display language', '显示语言')} value={chinese ? 'zh' : 'en'} options={['en', 'zh']}
            optionLabel={value => value === 'zh' ? '简体中文' : 'English'} onChange={value => onLanguage(value === 'zh')} />
        </div>
      </Panel>}
      {tab === 'ai' && <Panel title={tr('AI Defaults', 'AI 默认配置')}>
        <div className="module-stack">
          <WorkspaceTabs items={[
            { id: 'global', label: tr('Global Defaults', '全局默认配置') },
            { id: 'live', label: tr('Live Studio', '录制工作室') },
            { id: 'file', label: tr('Media Studio', '媒体工作室') },
          ]} value={scope} onChange={setScope} label={tr('AI default scope', 'AI 默认配置范围')} panel="ai-defaults" />
          <div id={`ai-defaults-${scope}`} role="tabpanel" aria-labelledby={`ai-defaults-tab-${scope}`} className="module-stack">
            <div className="workflow-pair"><ProfileChoice tr={tr} value={preferences.profiles[scope] ?? 'balanced'}
              onChange={profile => updatePreferences(previous => ({ ...previous, profiles: { ...previous.profiles, [scope]: profile } }))} /></div>
            <WorkflowAI key={scope} tr={tr} scope={scope} capabilities={['stt', 'llm', 'tts']} defaults compact />
            <AdvancedSettings title={tr('Advanced capability defaults', '高级能力默认设置')}>
              <WorkflowAI key={`${scope}:advanced`} tr={tr} scope={scope}
                capabilities={(Object.keys(capabilityLabels) as Capability[]).filter(capability => !['stt', 'llm', 'tts'].includes(capability))} defaults />
            </AdvancedSettings>
          </div>
          {scope === 'global' && <AdvancedSettings title={tr('Sample configuration', '示例配置')}>
            <div className="workflow-pair">{(Object.keys(demoEngines) as (keyof DemoEngines)[]).map(category =>
              <SelectField key={category} label={category} value={engines[category]} options={demoEngines[category]}
                onChange={value => onEngine(category, value)} />)}</div>
          </AdvancedSettings>}
        </div>
      </Panel>}
      {tab === 'storage' && <WorkflowStorage tr={tr} />}
      {tab === 'hardware' && <Panel title={tr('Processing resources', '处理资源')}>
        <div className="module-stack">
          <div className="workflow-pair">
            <SelectField label={tr('Preferred processing device', '首选处理设备')} value={preferences.device ?? 'auto'}
              options={['auto', 'CPU', 'GPU']} optionLabel={value => value === 'auto' ? tr('Auto', '自动') : value}
              onChange={device => updatePreferences(previous => ({ ...previous, device }))} />
            <SelectField label={tr('Resource priority', '资源优先级')} value={preferences.priority ?? 'balanced'}
              options={['balanced', 'responsive', 'throughput']} optionLabel={value => value === 'responsive'
                ? tr('Keep the interface responsive', '保持界面响应') : value === 'throughput'
                  ? tr('Prioritize processing', '优先处理') : tr('Balanced', '均衡')}
              onChange={priority => updatePreferences(previous => ({ ...previous, priority }))} />
          </div>
          <HardwareDetails tr={tr} />
          <StorageDetails tr={tr} />
        </div>
      </Panel>}
      {tab === 'about' && <HelpAbout tr={tr} />}
    </div>
  </section>;
}
