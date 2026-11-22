import { useSyncExternalStore } from 'react';
import { english } from './language-en.ts';

export type Language = 'zh-CN' | 'en';

const preferenceKey = 'gamesparker-language';
const listeners = new Set<() => void>();
const parseLanguage = (value: string | null): Language => value === 'en' ? 'en' : 'zh-CN';

function readLanguage(): Language {
  try { return parseLanguage(localStorage.getItem(preferenceKey)); }
  catch { return 'zh-CN'; }
}

let language = readLanguage();
export const getLanguage = () => language;

function updateLanguage(next: Language) {
  if (next === language) return;
  language = next;
  if (typeof document !== 'undefined') document.documentElement.lang = language;
  for (const listener of listeners) listener();
}

export function setLanguage(next: Language) {
  try { localStorage.setItem(preferenceKey, next); } catch {}
  updateLanguage(next);
}

function subscribe(listener: () => void) {
  listeners.add(listener);
  return () => { listeners.delete(listener); };
}

export function useLanguage() {
  return useSyncExternalStore(subscribe, getLanguage);
}

if (typeof window !== 'undefined') {
  document.documentElement.lang = language;
  window.addEventListener('storage', event => {
    if (event.key === preferenceKey || event.key === null) updateLanguage(readLanguage());
  });
}

export function uiText(source: string, ...values: unknown[]): string {
  const text = language === 'en' && Object.hasOwn(english, source) ? english[source] : source;
  return values.length ? text.replace(/\{(\d+)\}/g, (token, index) => Number(index) < values.length ? String(values[index]) : token) : text;
}
