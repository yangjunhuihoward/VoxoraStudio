import { ArrowRight20Regular } from '@fluentui/react-icons';
import brand from '../assets/branding/logo.svg';
import { destinations, pageLabel, type Page } from '../navigation';
import type { Translate } from '../ui';

const cards = [
  ['voice', 'Record, create and manage your voice profiles.', '录制、创建和管理你的声音档案。'],
  ['live', 'Record your screen, camera and microphone.', '录制你的屏幕、摄像头和麦克风。'],
  ['file', 'Transcribe, translate and produce audio, video and text.', '转录、翻译和制作音频、视频和文本。'],
] as const;

export function Home({ tr, navigate }: { tr: Translate; navigate: (page: Page) => void }) {
  return <section className="home-workspace" aria-labelledby="home-title">
    <header className="home-intro">
      <svg className="home-waveform" viewBox="0 0 680 260" preserveAspectRatio="xMaxYMid slice" aria-hidden="true" focusable="false">
        <defs><linearGradient id="home-wave-color">
          <stop stopColor="#2372ff" stopOpacity="0" />
          <stop offset=".46" stopColor="#387dff" />
          <stop offset="1" stopColor="#66ebff" />
        </linearGradient></defs>
        <g fill="none" stroke="url(#home-wave-color)" strokeWidth="1.6">
          <path opacity=".32" d="M0 148C104 152 181 139 224 103S283 25 322 73s64 153 107 89 69-134 104-80 78 59 147-3" />
          <path opacity=".52" d="M0 156C111 153 174 160 225 119s69-100 113-51 67 158 111 91 62-128 103-86 67 43 128-10" />
          <path opacity=".75" d="M0 160C115 160 168 172 228 132s74-101 122-55 70 144 111 74 63-121 105-77 72 30 114-11" />
          <path opacity=".64" d="M0 164C116 165 176 180 235 145s84-100 132-55 60 115 105 45 63-106 106-68 70 23 102-11" />
          <path opacity=".38" d="M0 169C126 169 183 185 246 153s88-81 135-44 70 83 104 12 64-84 105-52 65 15 90-14" />
          <path opacity=".32" d="M0 176C121 174 184 196 254 163s95-73 138-41 67 59 105-9 65-75 105-48 58 9 78-14" />
        </g>
      </svg>
      <img className="home-logo" width={96} height={96} src={brand} alt="" />
      <div className="home-intro-copy">
        <h1 id="home-title">Voxora Studio</h1>
        <p className="home-tagline">{tr('Your Voice. Beyond Language.', '你的声音，超越语言。')}</p>
        <p className="home-description">{tr('Create, transform and translate with AI.', '使用 AI 创作、转换和翻译。')}</p>
      </div>
    </header>
    <section className="home-create" aria-labelledby="home-create-title">
      <h2 id="home-create-title">{tr('Start creating', '开始创作')}</h2>
      <div className="home-card-grid">
        {cards.map(([page, english, chinese]) => {
          const Icon = destinations.find(item => item[0] === page)![3];
          return <button className="home-card" data-destination={page} key={page} type="button"
            aria-labelledby={`home-card-${page}`} aria-describedby={`home-description-${page}`} onClick={() => navigate(page)}>
            <span className="home-card-icon"><Icon aria-hidden /></span>
            <span className="home-card-copy">
              <strong id={`home-card-${page}`}>{pageLabel(page, tr)}</strong>
              <span id={`home-description-${page}`}>{tr(english, chinese)}</span>
            </span>
            <span className="home-card-action">{tr('Open', '打开')}<ArrowRight20Regular aria-hidden /></span>
          </button>;
        })}
      </div>
    </section>
  </section>;
}
