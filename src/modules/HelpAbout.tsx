import packageInfo from '../../package.json';
import { DataTable, Panel, type Translate } from '../ui';
import { PanelGrid } from '../workspace';
import brandSymbol from '../assets/branding/logo.svg';
import { HardwareDetails } from '../backendDiagnostics';

const licenses = [
  ['React / React DOM', 'MIT'],
  ['TypeScript', 'Apache-2.0'],
  ['Vite', 'MIT'],
  ['Tailwind CSS', 'MIT'],
  ['Fluent UI / Fluent System Icons', 'MIT'],
  ['WaveSurfer.js', 'BSD-3-Clause'],
];

export function HelpAbout({ tr }: { tr: Translate }) {
  return (
    <PanelGrid>
      <Panel title={tr('Getting started', '快速入门')}>
        <ol className="help-list">
          <li>{tr('Record in Live Studio or open media or text in Media Studio.', '在录制工作室录制，或在媒体工作室打开媒体或文本。')}</li>
          <li>{tr('Open Review Text to edit an original, polished, or translated draft.', '打开审阅文本以编辑原文、润色稿或译文。')}</li>
          <li>{tr('Use Voice & Sync for a script or My Projects to resume saved work and relink media.', '使用声音与同步编写脚本；在我的项目中继续工作并重新链接媒体。')}</li>
        </ol>
      </Panel>
      <Panel title="Voxora Studio">
        <div className="about-brand">
          <img src={brandSymbol} alt="" width={48} height={48} />
          <div>
            <p lang="en">Your Voice. Beyond Language.</p>
            <small>{tr(`Version ${packageInfo.version}`, `版本 ${packageInfo.version}`)}</small>
          </div>
        </div>
      </Panel>
      <Panel title={tr('Workflow documentation', '工作流文档')}>
        <div className="module-stack">
          <p>{tr('Media Studio includes audio enhancement and previews files supported by WebView2. Processing actions require a compatible worker.',
            '媒体工作室包含音频增强，并可预览 WebView2 支持的文件。处理操作需要兼容的工作进程。')}</p>
          <p>{tr('Subtitles imports SRT and VTT. Edit timestamps and text, preview with a local video or export SRT, VTT and ASS.', '字幕模块支持导入 SRT 和 VTT。可编辑时间戳和文本、使用本地视频预览，或导出 SRT、VTT 和 ASS。')}</p>
          <p>{tr('Terminology saves entries locally and supports JSON import and export. Export saves the demo project configuration as JSON.', '术语库在本地保存条目，并支持 JSON 导入和导出。导出页面可将示例项目配置保存为 JSON。')}</p>
        </div>
      </Panel>
      <Panel title={tr('Privacy and updates', '隐私与更新')}>
        <p>{tr('Projects, recordings and voice references are stored locally. This release does not send them to AI providers.',
          '项目、录制内容和声音参考均保存在本地。此版本不会将其发送到 AI 提供商。')}</p>
        <p>{tr('Release updates are distributed through the Windows installer.', '版本更新通过 Windows 安装程序分发。')}</p>
      </Panel>
      <Panel title={tr('System diagnostics', '系统诊断')}>
        <HardwareDetails tr={tr} />
      </Panel>
      <Panel title={tr('Help resources and keyboard shortcuts', '帮助资源与键盘快捷键')}>
        <dl className="detail-list">
          <dt><kbd>Tab</kbd> / <kbd>Shift</kbd> + <kbd>Tab</kbd></dt><dd>{tr('Move focus between controls', '在控件之间移动焦点')}</dd>
          <dt><kbd>Enter</kbd> / <kbd>{tr('Space', '空格')}</kbd></dt><dd>{tr('Activate the focused button', '激活当前聚焦的按钮')}</dd>
          <dt><kbd>↑</kbd> / <kbd>↓</kbd></dt><dd>{tr('Move through menu and dropdown options', '在菜单或下拉选项中移动')}</dd>
          <dt><kbd>Esc</kbd></dt><dd>{tr('Close an open menu or dropdown', '关闭打开的菜单或下拉列表')}</dd>
        </dl>
      </Panel>
      <Panel title={tr('Third-party licenses', '第三方许可证')}>
        <DataTable columns={[tr('Dependency', '依赖项'), tr('License', '许可证')]} empty="">
          {licenses.map(([name, license]) => <tr key={name}><th scope="row">{name}</th><td>{license}</td></tr>)}
        </DataTable>
      </Panel>
    </PanelGrid>
  );
}
