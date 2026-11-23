export const fontSizes = {
  general: [12, 13, 14, 15, 16, 17, 18],
  agent: [12, 13, 14, 15, 16, 17, 18, 19, 20, 21, 22],
};
export type FontPreferences = Record<keyof typeof fontSizes, number>;
export const defaultFonts: FontPreferences = { general: 14, agent: 15 };
const storageKey = 'gamesparker-font-sizes';

export function readFontPreferences(): FontPreferences {
  try {
    const saved = JSON.parse(localStorage.getItem(storageKey) ?? 'null');
    return {
      general: fontSizes.general.includes(saved?.general) ? saved.general : defaultFonts.general,
      agent: fontSizes.agent.includes(saved?.agent) ? saved.agent : defaultFonts.agent,
    };
  } catch { return defaultFonts; }
}

export function applyFontPreferences(preferences: FontPreferences) {
  const style = document.documentElement.style;
  style.setProperty('--ui-font-size', preferences.general + 'px');
  style.setProperty('--agent-font-size', preferences.agent + 'px');
  try { localStorage.setItem(storageKey, JSON.stringify(preferences)); } catch {}
}
