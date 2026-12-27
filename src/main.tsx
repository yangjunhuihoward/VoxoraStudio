import { useEffect, useRef, useState } from 'react';
import { createRoot } from 'react-dom/client';
import { FluentProvider } from '@fluentui/react-components';
import { darkTheme, lightTheme, useAppearance } from './appearance';
import { BackendProvider, backendLabel, useBackend } from './backendDiagnostics';
import {fileDocument} from './fileDocuments';
import { destinations, MainNavigation, type Page } from './navigation';
import { downloadFile } from './ui';
import { EngineProvider } from './engineConfiguration';
import { ProjectProvider, useProject } from './project';
import { migrateRetiredTtsDefaults, updatePreferences, useWorkflowPreferences } from './workflowPreferences';
import { AiManager, type AiSection } from './modules/AiManager';
import { Home } from './modules/Home';
import { QuickInstall } from './modules/QuickInstall';
import { ProjectStatus } from './modules/PersistentProjects';
import { ProductionStudio } from './modules/ProductionStudio';
import { LiveStudio, type LiveTransfer } from './modules/LiveStudio';
import { demoDefaults, SettingsWorkspace } from './modules/SettingsWorkspace';
import { VoiceProfiles } from './modules/VoiceProfiles';
import { CameraPreviewWindow } from './recording/CameraPreviewWindow';
import { isCameraPreview } from './recording/cameraPreview';
import './style.css';

const noWorkers = [] as const;

function App() {
  const backend = useBackend();
  const project = useProject();
  const preferences = useWorkflowPreferences();
  const { appearance, selectAppearance, dark, uiScale, selectUiScale } = useAppearance();
  const [page, setPage] = useState<Page>('home');
  const [visited, setVisited] = useState<ReadonlySet<Page>>(new Set(['home']));
  const [ai, setAi] = useState<AiSection>('local');
  const [chosen, setChosen] = useState(demoDefaults);
  const [incomingRecording, setIncomingRecording] = useState<LiveTransfer>();
  const main = useRef<HTMLElement>(null);
  const zh = preferences.language === 'zh-CN';
  const setZh = (value: boolean) => updatePreferences(previous => ({ ...previous, language: value ? 'zh-CN' : 'en' }));
  const tr = (english: string, chinese: string) => zh ? chinese : english;
  const appearanceLabel = (value: string) => value === 'light' ? tr('Light', '浅色')
    : value === 'dark' ? tr('Dark', '深色') : tr('Follow System', '跟随系统');

  useEffect(() => {
    if (backend.state === 'connected' && backend.data) migrateRetiredTtsDefaults(backend.data);
  }, [backend.state, backend.data]);
  useEffect(() => { document.documentElement.lang = zh ? 'zh-CN' : 'en'; }, [zh]);
  useEffect(() => {
    if (page === 'voice' && project.native.workspace !== 'voice' && !project.native.busy && !project.native.problem) {
      void project.native.activateWorkspace('voice');
    }
  }, [page, project.native.available, project.native.workspace, project.native.busy, project.native.captureActive]);

  const interacted = useRef(false);
  useEffect(() => {
    if (backend.state !== 'connected' || interacted.current) return;
    let alive = true;
    void fileDocument<{page:Page}>('navigation').then(saved => {
      if (!alive || interacted.current || !saved || !destinations.some(([id])=>id===saved.page)) return;
      setVisited(previous=>new Set(previous).add(saved.page));
      setPage(saved.page);
      interacted.current = true;
    }).catch(()=>{ /* A corrupt navigation preference must not start any work. */ });
    return ()=>{alive=false};
  },[backend.state]);

  function navigate(next: Page) {
    interacted.current = true;
    if(backend.state==='connected') void fileDocument('navigation',{page:next}).catch(()=>{});
    if (next === page) return;
    main.current?.querySelectorAll<HTMLMediaElement>('audio, video').forEach(player => { if (!player.srcObject) player.pause(); });
    main.current?.scrollTo({ top: 0 });
    setPage(next);
    setVisited(previous => new Set(previous).add(next));
  }

  function download() {
    const active = project.native.active;
    const config = JSON.stringify({
      source: project.source, target: project.target, texts: { Polishing: project.polished, ...project.translations },
      chosen: active ? {} : chosen, voice: project.voice, correctedTranscript: project.corrected,
      ...(active && { project: { id: active.info.id, title: active.info.title, kind: active.info.kind },
        settings: { source: active.draft.settings.source, target: active.draft.settings.target, engines: active.draft.settings.engines,
          workflows: active.draft.settings.workflows } }),
    }, null, 2);
    downloadFile('voxora-configuration.json', config, 'application/json');
  }

  return <EngineProvider registry={backend.state === 'connected' ? noWorkers : undefined} openManager={() => { setAi('local'); navigate('models'); }}>
    <FluentProvider applyStylesToPortals={false} className="app" theme={dark ? darkTheme : lightTheme} data-theme={dark ? 'dark' : 'light'}>
      <QuickInstall tr={tr} />
      <MainNavigation page={page} onNavigate={navigate} tr={tr} />
      <div className="workspace-shell">
        <main ref={main} className="app-main" aria-label={tr('Workspace', '工作区')}>
          <ProjectStatus tr={tr} minimal />
          <div className="workspace-content">
            {page === 'home' && <Home tr={tr} navigate={navigate} />}
            {visited.has('file') && <div className="module-workspace" hidden={page !== 'file'}><ProductionStudio studio="file" tr={tr}
              visible={page === 'file'} onDownload={download} incomingRecording={incomingRecording}
              onRecordingTransferred={() => setIncomingRecording(undefined)} /></div>}
            {visited.has('live') && <div className="module-workspace" hidden={page !== 'live'}><LiveStudio tr={tr}
              visible={page === 'live'} onTransfer={recording => { setIncomingRecording(recording); navigate('file'); }} /></div>}
            {visited.has('voice') && <div className="module-workspace" hidden={page !== 'voice'}><VoiceProfiles tr={tr}
              visible={page === 'voice'} /></div>}
            {visited.has('models') && <AiManager tr={tr} section={ai} visible={page === 'models'}
              onSection={next => { setAi(next); main.current?.scrollTo({ top: 0 }); }} />}
            {page === 'settings' && <SettingsWorkspace tr={tr} chinese={zh} onLanguage={setZh}
              appearance={appearance} onAppearance={selectAppearance} appearanceLabel={appearanceLabel}
              scale={uiScale} onScale={selectUiScale} engines={chosen}
              onEngine={(category, value) => setChosen(previous => ({ ...previous, [category]: value }))} />}
          </div>
        </main>
        <footer className="status-bar">
          <span role="status" data-backend-state={backend.state}>{backendLabel(tr, backend.state)}</span>
          {project.native.captureActive && <strong>{tr('Recording session active', '录制会话进行中')}</strong>}
        </footer>
      </div>
    </FluentProvider>
  </EngineProvider>;
}

const root = createRoot(document.getElementById('root')!);
if (isCameraPreview()) {
  document.title = 'Voxora Studio Camera';
  document.documentElement.classList.add('camera-preview-page');
  root.render(<CameraPreviewWindow />);
} else {
  root.render(<BackendProvider><ProjectProvider><App /></ProjectProvider></BackendProvider>);
}
