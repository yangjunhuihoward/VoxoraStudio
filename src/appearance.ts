import { useEffect, useLayoutEffect, useState } from 'react';
import { webDarkTheme, webLightTheme } from '@fluentui/react-components';

const appearanceKey = 'voxora-studio.appearance';
const uiScaleKey = 'voxora-studio.ui-scale';
const systemQuery = '(prefers-color-scheme: dark)';
export const appearances = ['light', 'dark', 'system'] as const;
export type Appearance = (typeof appearances)[number];
export const uiScales = ['90%', '100%', '110%', '125%', '150%'] as const;
type UiScale = (typeof uiScales)[number];

const typography = {
  fontFamilyBase: '"Segoe UI Variable", "Segoe UI", sans-serif',
  fontSizeBase100: '12px',
  lineHeightBase100: '16px',
  fontSizeBase200: '14px',
  lineHeightBase200: '20px',
  fontSizeBase300: '15px',
  lineHeightBase300: '22px',
  fontSizeBase400: '16px',
  lineHeightBase400: '24px',
  fontSizeBase500: '20px',
};

export const lightTheme = {
  ...webLightTheme,
  ...typography,
  colorNeutralBackground1: '#FFFFFF',
  colorNeutralBackground2: '#F3F3F3',
  colorNeutralBackground1Selected: '#E5E5E5',
  colorNeutralForeground1: '#1B1B1B',
  colorNeutralStroke1: '#A0A0A0',
  colorNeutralStrokeAccessible: '#A0A0A0',
  colorBrandBackground: '#0067C0',
  colorBrandBackgroundHover: '#005CA9',
  colorBrandBackgroundPressed: '#004C91',
  colorBrandForeground1: '#0067C0',
  colorCompoundBrandBackground: '#0067C0',
  colorCompoundBrandForeground1: '#0067C0',
  colorCompoundBrandStroke: '#0067C0',
};

export const darkTheme = {
  ...webDarkTheme,
  ...typography,
  colorNeutralBackground1: '#272727',
  colorNeutralBackground2: '#202020',
  colorNeutralBackground1Selected: '#383838',
  colorNeutralForeground1: '#FFFFFF',
  colorNeutralStroke1: '#606060',
  colorNeutralStrokeAccessible: '#606060',
  colorBrandBackground: '#60CDFF',
  colorBrandBackgroundHover: '#81D8FF',
  colorBrandBackgroundPressed: '#4AB9EA',
  colorBrandForeground1: '#60CDFF',
  colorNeutralForegroundOnBrand: '#1B1B1B',
  colorCompoundBrandBackground: '#60CDFF',
  colorCompoundBrandForeground1: '#60CDFF',
  colorCompoundBrandStroke: '#60CDFF',
};

function isAppearance(value: unknown): value is Appearance {
  return value === 'light' || value === 'dark' || value === 'system';
}

function isUiScale(value: unknown): value is UiScale {
  return uiScales.some(scale => scale === value);
}

function usePreference<T extends string>(key: string, fallback: T, validate: (value: unknown) => value is T) {
  const [value, setValue] = useState(() => {
    try {
      const saved = window.localStorage.getItem(key);
      return validate(saved) ? saved : fallback;
    } catch {
      return fallback;
    }
  });

  function select(next: unknown) {
    if (!validate(next)) return;
    setValue(next);
    try {
      window.localStorage.setItem(key, next);
    } catch {
      // The current session still retains the preference if storage is unavailable.
    }
  }

  return [value, select] as const;
}

export function useAppearance() {
  const [appearance, selectAppearance] = usePreference(appearanceKey, 'system', isAppearance);
  const [uiScale, selectUiScale] = usePreference(uiScaleKey, '100%', isUiScale);
  const scaleFactor = Number.parseInt(uiScale, 10) / 100;
  const [systemDark, setSystemDark] = useState(() => window.matchMedia(systemQuery).matches);

  // Scale the document's app surface and Fluent portals together before paint.
  useLayoutEffect(() => {
    document.documentElement.style.setProperty('--ui-scale', String(scaleFactor));
    return () => {
      document.documentElement.style.removeProperty('--ui-scale');
    };
  }, [scaleFactor]);

  useEffect(() => {
    const query = window.matchMedia(systemQuery);
    const update = () => setSystemDark(query.matches);
    query.addEventListener('change', update);
    update();
    return () => query.removeEventListener('change', update);
  }, []);

  const dark = appearance === 'dark' || (appearance === 'system' && systemDark);
  return { appearance, selectAppearance, dark, uiScale, selectUiScale, scaleFactor };
}
