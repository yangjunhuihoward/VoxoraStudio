import { WorkspaceTabs } from '../WorkspaceTabs';
import type { Translate } from '../ui';
import { useManagement } from './AiManagement';
import { LocalModels } from './LocalModels';
import { CloudManager } from './CloudManager';
import { AiLab } from './AiLab';

export type AiSection = 'local' | 'cloud' | 'lab';

export function AiManager({ tr, section, onSection, visible }: {
  tr: Translate; section: AiSection; onSection: (value: AiSection) => void; visible: boolean;
}) {
  const management = useManagement();
  if (!visible) return null;
  return <section className="module-stack ai-manager">
    <WorkspaceTabs items={[
      { id: 'local', label: tr('Local Models', '本地模型') }, { id: 'cloud', label: tr('Cloud APIs', '云端 API') },
      { id: 'lab', label: tr('AI Lab', 'AI 实验室') },
    ]} value={section} onChange={onSection} label={tr('AI Manager', 'AI 管理')} panel="ai-panel" />
    <div className="module-stack" role="tabpanel" id={`ai-panel-${section}`} aria-labelledby={`ai-panel-tab-${section}`}>
      {section === 'local' && <LocalModels tr={tr} management={management} />}
      {section === 'cloud' && <CloudManager tr={tr} management={management} />}
      {section === 'lab' && <AiLab tr={tr} />}
    </div>
  </section>;
}
