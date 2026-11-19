export type Theme = 'light' | 'dark';
export type ThemePreference = Theme | 'system';

declare global {
  interface Window {
    gameSparkerDesktop?: {
      chooseSaveDirectory(): Promise<boolean>;
      openInPhotoshop?(filePath: string): Promise<{ filename: string } | { error: string } | null>;
      setTheme(preference: ThemePreference): void;
      onAssetSaved(callback: (filename: string) => void): () => void;
    };
  }
}

export const desktop = window.gameSparkerDesktop;
