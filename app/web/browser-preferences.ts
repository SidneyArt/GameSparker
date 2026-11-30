const sessionPreferences = new Map<string, string>();

export function readBrowserPreference(key: string) {
  try { return sessionPreferences.get(key) ?? localStorage.getItem(key); }
  catch { return null; }
}

export function writeBrowserPreference(key: string, value: string) {
  try {
    localStorage.setItem(key, value);
    sessionPreferences.delete(key);
  } catch {
    sessionPreferences.set(key, value);
  }
}
