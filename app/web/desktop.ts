export type Theme = 'light' | 'dark';
export type ThemePreference = Theme | 'system';

export interface ExplorerRequest {
  projectId: string;
  folder: string;
  asset?: { fileUrl: string; filename: string; sha256: string };
}
type ExplorerResult = { status: 'opened'; filename?: string } | { status: 'unlinked' | 'missing' | 'cancelled' }
  | { status: 'error'; message: string };

export interface VersionFolderLink { id: string; projectId: string; name: string; directory: string; remote: string }
export interface LocalVersionFile { relative: string; sha256?: string; bytes?: number; error?: string }
export interface VersionFolderBridge {
  list(projectId: string): Promise<VersionFolderLink[]>;
  choose(): Promise<{ id: string; directory: string } | null>;
  create(link: { name: string; projectId: string; remote: string; choiceId: string }): Promise<VersionFolderLink>;
  remove(id: string): Promise<boolean>;
  scan(id: string): Promise<{ scanId: string; entries: LocalVersionFile[]; baseline: Record<string, string> }>;
  read(scanId: string, relative: string): Promise<Uint8Array<ArrayBuffer>>;
  download(scanId: string, change: { relative: string; fileUrl: string; sha256: string }): Promise<void>;
  finish(scanId: string, baseline?: Record<string, string>): Promise<void>;
}

declare global {
  interface Window {
    gameSparkerDesktop?: {
      chooseSaveDirectory(): Promise<boolean>;
      openInPhotoshop?(filePath: string): Promise<{ filename: string } | { error: string } | null>;
      openInExplorer?(target: ExplorerRequest): Promise<ExplorerResult>;
      setTheme(preference: ThemePreference): void;
      versionFolders?: VersionFolderBridge;
      onAssetSaved(callback: (filename: string) => void): () => void;
    };
  }
}

export const desktop = window.gameSparkerDesktop;
