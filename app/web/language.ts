import { useSyncExternalStore } from 'react';
import { english } from './language-en.ts';
import { englishMessagePatterns, englishMessages } from './language-en-messages.ts';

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
  let text = source;
  if (language === 'en') {
    if (Object.hasOwn(english, source)) text = english[source];
    else if (Object.hasOwn(englishMessages, source)) text = englishMessages[source];
    else if (!values.length && /\p{Script=Han}/u.test(source)) {
      for (const [pattern, translation] of englishMessagePatterns) {
        const match = pattern.exec(source);
        if (!match) continue;
        text = translation;
        values = match.slice(1);
        break;
      }
    }
  }
  return values.length ? text.replace(/\{(\d+)\}/g, (token, index) => Number(index) < values.length ? String(values[index]) : token) : text;
}
