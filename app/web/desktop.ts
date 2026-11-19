export type Theme = 'light' | 'dark';

declare global {
  interface Window {
    gameSparkerDesktop?: {
      chooseSaveDirectory(): Promise<boolean>;
      openInPhotoshop?(filePath: string): Promise<{ filename: string } | { error: string } | null>;
      setTheme(theme: Theme): void;
      onAssetSaved(callback: (filename: string) => void): () => void;
    };
  }
}

export const desktop = window.gameSparkerDesktop;
