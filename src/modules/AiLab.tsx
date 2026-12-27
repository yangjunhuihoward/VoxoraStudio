import { useState } from 'react';
import { Button, Checkbox, Field, Textarea } from '@fluentui/react-components';
import { WorkflowAI } from './WorkflowAI';
import { FilePicker, MediaPlayer, type Translate } from '../ui';
import { AdvancedSettings, FieldPair } from '../workspace';
import { WorkspaceTabs } from '../WorkspaceTabs';
import { DetailButton, DetailFacts, ManagementDialog, ManagementHeading, ManagementTable } from './AiManagement';

type Category = 'stt' | 'tts' | 'tools';
type Evidence = { category: Category; model: string; revision?: string; time?: string; memory?: string;
  source: string; conditions: readonly [string, string]; limits: readonly [string, string] };
const evidence: Evidence[] = [
  { category: 'stt', model: 'Faster-Whisper Small', revision: '536b0662742c02347bc0e980a01041f333bce120',
    time: '5.375 s', memory: '691 MiB', source: 'docs/file-studio-video-test-report.md',
    conditions: ['Standalone worker, CPU INT8, Faster-Whisper 1.2.1, short synthetic English video.',
      '独立工作进程，CPU INT8，Faster-Whisper 1.2.1，英语合成短视频。'],
    limits: ['Worker time. WER and long-recording throughput were not reported for this run.', '耗时为工作进程耗时。此次未报告词错误率及长录制吞吐量。'] },
  ...([
    ['Chatterbox Multilingual V3', '104.09 s', '4.84 GB']] as const).map(([model, time, memory]): Evidence => ({
    category: 'tts', model, time, memory, source: 'Historical local CPU evaluation',
    conditions: ['Cold CPU worker. Same short English text and authorized local reference across the three runs.',
      'CPU 冷启动。三次运行使用相同的英语短文本和获授权的本地声音参考。'],
    limits: ['Wall time includes loading and synthesis. Subjective speech quality was not scored.',
      '耗时包括加载和合成时间。未对主观语音质量评分。'],
  })),
  ...([['Silero VAD', '0.467 s'], ['DeepFilterNet3', '1.387 s']] as const)
    .map(([model, time]): Evidence => ({ category: 'tools', model, time,
      source: 'docs/architecture/automatic-media-processing.md',
      conditions: ['Windows offline CPU wall time on a 6.7587-second synthetic English fixture.',
        'Windows 离线 CPU 耗时，使用 6.7587 秒的英语合成样本。'],
      limits: ['Each tool performs a different operation. This fixture supplies no comparative quality ranking.',
        '各工具执行不同操作。此样本未提供质量排名。'] })),
];

export function AiLab({ tr }: { tr: Translate }) {
  const [category, setCategory] = useState<Category>('stt');
  const [measured, setMeasured] = useState(false);
  const [selected, setSelected] = useState<Evidence>();
  const [text, setText] = useState('');
  const [sample, setSample] = useState<File | null>(null);
  const visible = evidence.filter(row => row.category === category && (!measured || !!row.time));
  return <section className="management-page module-stack">
    <ManagementHeading title={tr('AI Lab', 'AI 实验室')} />
    <WorkspaceTabs items={[{ id: 'stt', label: tr('Speech-to-Text', '语音识别') },
      { id: 'tts', label: tr('Text-to-Speech', '语音合成') },
      { id: 'tools', label: tr('Media Tools', '媒体工具') }]} value={category} onChange={setCategory}
      panel="lab-evidence" label={tr('Evaluation categories', '评估类别')} />
    <div className="module-stack management-list" role="tabpanel" id={`lab-evidence-${category}`} aria-labelledby={`lab-evidence-tab-${category}`}>
      <div className="management-heading">
        <p>{tr('Historical Windows reports. Open a row for test conditions and source.', 'Windows 历史报告。打开一行可查看测试条件和来源。')}</p>
        <Checkbox label={tr('Measured results only', '仅显示测量结果')} checked={measured}
          onChange={(_, event) => setMeasured(event.checked === true)} />
      </div>
      <ManagementTable columns={[tr('Model or tool', '模型或工具'), tr('Processing time', '处理耗时'),
        tr('Peak working set', '峰值工作集'), tr('Evidence', '证据')]}
        empty={tr('No measured results in this view.', '当前视图没有测量结果。')}
        footer={category === 'tts' && <AdvancedSettings title={tr('Voice comparison setup', '声音对比设置')}>
          <div className="module-stack">
            <Field label={tr('Test text', '测试文本')}><Textarea resize="vertical" value={text} onChange={(_, data) => setText(data.value)} /></Field>
            {sample && <MediaPlayer file={sample} tr={tr} />}
            <FilePicker label={tr('Choose reference audio', '选择参考音频')} accept="audio/*" fileName={sample?.name} onFile={setSample} />
            <FieldPair>{(['lab-a', 'lab-b'] as const).map((scope, index) => <section key={scope}>
              <h3>{index === 0 ? tr('Model A', '模型 A') : tr('Model B', '模型 B')}</h3>
              <WorkflowAI scope={scope} capabilities={['tts']} defaults tr={tr} />
            </section>)}</FieldPair>
            <small>{tr('Live comparison is unavailable.', '实时对比不可用。')}</small>
          </div>
        </AdvancedSettings>}>
        {visible.length ? visible.map(row => <tr key={row.model}>
          <th scope="row"><DetailButton selected={selected === row} onClick={() => setSelected(row)}>{row.model}</DetailButton></th>
          <td>{row.time ?? '—'}</td><td>{row.memory ?? '—'}</td>
          <td>{row.time ? tr('Historical measurement', '历史测量') : tr('Capability check', '能力检查')}</td>
        </tr>) : undefined}
      </ManagementTable>
    </div>
    {selected && <ManagementDialog title={selected.model} close={() => setSelected(undefined)}
      actions={<Button onClick={() => setSelected(undefined)}>{tr('Close details', '关闭详情')}</Button>}>
      <DetailFacts rows={[
        [tr('Revision', '版本'), selected.revision], [tr('Processing time', '处理耗时'), selected.time ?? tr('Not measured', '未测量')],
        [tr('Peak working set', '峰值工作集'), selected.memory ?? tr('Not supplied', '未提供')],
        [tr('Test conditions', '测试条件'), tr(...selected.conditions)], [tr('Source', '来源'), selected.source],
        [tr('Limitations', '局限'), tr(...selected.limits)],
      ]} />
    </ManagementDialog>}
  </section>;
}
