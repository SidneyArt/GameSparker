export const fontSizes = {
  general: [12, 13, 14, 15, 16, 17, 18],
  agent: [12, 13, 14, 15, 16, 17, 18, 19, 20, 21, 22],
  markdown: [12, 13, 14, 15, 16, 17, 18, 19, 20, 21, 22, 24],
};
export type FontPreferences = { general: number; agent: number; markdown: number | null };
export const defaultFonts: FontPreferences = { general: 14, agent: 14, markdown: null };
const storageKey = 'gamesparker-font-sizes';

export function normalizeFontPreferences(value: unknown): FontPreferences {
  const saved = value as Partial<FontPreferences> | null | undefined;
  const size = (kind: keyof FontPreferences) => {
    const value = saved?.[kind];
    return typeof value === 'number' && fontSizes[kind].includes(value) ? value : undefined;
  };
  return { general: size('general') ?? defaultFonts.general, agent: size('agent') ?? defaultFonts.agent, markdown: size('markdown') ?? null };
}

export function readFontPreferences(): FontPreferences {
  try { return normalizeFontPreferences(JSON.parse(localStorage.getItem(storageKey) ?? 'null')); }
  catch { return defaultFonts; }
}

export function applyFontPreferences(preferences: FontPreferences) {
  const style = document.documentElement.style;
  style.setProperty('--ui-font-size', preferences.general + 'px');
  style.setProperty('--agent-font-size', preferences.agent + 'px');
  if (preferences.markdown === null) style.removeProperty('--markdown-font-size');
  else style.setProperty('--markdown-font-size', preferences.markdown + 'px');
  try { localStorage.setItem(storageKey, JSON.stringify(preferences)); } catch {}
}
