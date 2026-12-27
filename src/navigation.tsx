import { Button } from '@fluentui/react-components';
import { DocumentBulletListCube24Regular, Home24Regular, Mic24Regular,
  Settings24Regular, Video24Regular, VideoClip24Regular } from '@fluentui/react-icons';
import type { Translate } from './ui';
import brand from './assets/branding/logo.svg';

export const destinations = [
  ['home', 'Home', '主页', Home24Regular],
  ['voice', 'Voice Profile', '声音档案', Mic24Regular],
  ['live', 'Live Studio', '录制工作室', Video24Regular],
  ['file', 'Media Studio', '媒体工作室', VideoClip24Regular],
  ['models', 'AI Manager', 'AI 管理', DocumentBulletListCube24Regular],
  ['settings', 'Setting', '设置', Settings24Regular],
] as const;

export type Page = (typeof destinations)[number][0];
export function pageLabel(page: Page, tr: Translate) {
  const [, english, chinese] = destinations.find(([id]) => id === page)!;
  return tr(english, chinese);
}

export function MainNavigation({ page, onNavigate, tr }: { page: Page; onNavigate: (page: Page) => void; tr: Translate }) {
  return <header className="top-bar">
    <img src={brand} width={26} height={26} alt="" />
    <nav id="main-navigation" aria-label={tr('Main navigation', '主导航')}>
      {destinations.map(([id]) => <Button key={id} appearance="subtle" className="nav-button"
        aria-current={page === id ? 'page' : undefined} onClick={() => onNavigate(id)}>{pageLabel(id, tr)}</Button>)}
    </nav>
  </header>;
}
