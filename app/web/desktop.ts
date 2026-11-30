import type { AgentNotificationTarget, AgentPermissionMode, AgentSkill, Capabilities, LibraryEntryChange, ProjectHost, ProjectLocation, Reference, Runner } from '../shared/contracts.ts';
import type { BrowserAnswer, BrowserDocument, BrowserPageCommand, BrowserSize, BrowserSurface, BrowserTarget } from '../shared/browser-control.ts';
import type { Language } from './language.ts';
export type { BrowserDocument, BrowserSize, BrowserTarget } from '../shared/browser-control.ts';

export type Theme = 'light' | 'dark';
export type ThemePreference = Theme | 'system';
export interface DesktopIdentity { hostname: string; version: string }

export interface BrowserState { target?: BrowserTarget; title: string; loading: boolean; back: boolean; forward: boolean; error?: string }
export interface BrowserCapture extends BrowserSize {
  png: string;
  url: string;
  title: string;
  element?: { selector: string; text: string; viewportWidth: number; viewportHeight: number };
}
export type BrowserAction = 'back' | 'forward' | 'reload' | 'stop' | 'cancel-pick' | 'devtools' | 'external';
type BrowserEvent = { id: string } & ({ type: 'state'; state: BrowserState } | { type: 'open'; url: string } | { type: 'focus' } | { type: 'activate' });
export interface DesktopLanPreview {
  url: string;
  qr: string;
  address: string;
  networks: { name: string; address: string }[];
}

export interface DesktopBrowser {
  supportsDisplayCutout?: true;
  supportsFoldCrease?: true;
  supportsRoundedPhoneScreen?: true;
  supportsLayoutCheck?: true;
  navigate(id: string, target: BrowserTarget, agent?: boolean): Promise<void>;
  reloadDocument?(id: string, currentPreviewUrl: string, document: BrowserDocument): Promise<void>;
  control?(id: string, command: BrowserPageCommand): Promise<BrowserAnswer>;
  surface(id: string, surface: BrowserSurface | null): Promise<void>;
  close(id: string): Promise<void>;
  shareLan?(id: string, previewUrl: string, address?: string): Promise<DesktopLanPreview>;
  stopLan?(id: string, previewUrl: string): Promise<void>;
  action(id: string, action: BrowserAction): Promise<void>;
  fullscreen?(id: string): Promise<void>;
  capture(id: string): Promise<BrowserCapture>;
  pick(id: string): Promise<BrowserCapture | null>;
  export(id: string, action: 'copy' | 'save', png: string): Promise<boolean>;
  subscribe(callback: (event: BrowserEvent) => void): () => void;
}

export type AccountProvider = 'google' | 'github';
export interface AccountState {
  available: boolean;
  profile: { name: string; email: string; avatarUrl?: string } | null;
  provider?: AccountProvider;
  exchanging?: boolean;
  error?: string;
}
export interface DesktopAccount {
  state(): Promise<AccountState>;
  start(provider: AccountProvider): Promise<void>;
  cancel(): Promise<void>;
  signOut(): Promise<void>;
  subscribe(callback: (state: AccountState) => void): () => void;
}

export interface DesktopUpdateState {
  phase: 'disabled' | 'idle' | 'checking' | 'available' | 'downloading' | 'installing' | 'blocked' | 'error';
  checked?: true;
  version?: string;
  notes?: string;
  progress?: number;
  error?: string;
}
export interface DesktopUpdate {
  state(): Promise<DesktopUpdateState>;
  check(): Promise<DesktopUpdateState | void>;
  install(): Promise<void>;
  openReleases?(): Promise<void>;
  subscribe(callback: (state: DesktopUpdateState) => void): () => void;
}

export interface TerminalLocation { label: string; directory: string }
export type TerminalEvent = { id: string } & (
  { type: 'data'; data: string } | { type: 'exit'; code: number } | { type: 'error'; message: string }
);
export interface DesktopTerminal {
  start(id: string, projectId: string, remoteOrigin?: string): Promise<TerminalLocation>;
  listen(id: string): Promise<void>;
  ack(id: string): Promise<void>;
  input(id: string, data: string): Promise<void>;
  resize(id: string, columns: number, rows: number): Promise<void>;
  focus(id: string, active: boolean): Promise<void>;
  close(id: string): Promise<void>;
  subscribe(callback: (event: TerminalEvent) => void): () => void;
}

export interface ExplorerRequest {
  projectId: string;
  folder: string;
  asset?: { fileUrl: string; filename: string; sha256: string };
}
type ExplorerResult = { status: 'opened'; filename?: string } | { status: 'unlinked' | 'missing' | 'cancelled' }
  | { status: 'error'; message: string };

export interface DesktopDragAsset {
  projectId: string;
  fileUrl: string;
  filename: string;
  sha256: string;
  bytes: number;
}

export interface VersionFolderLink { id: string; projectId: string; name: string; directory: string; remote: string }
export interface FileShortcut { id: string; name: string; kind: 'exe' | 'html' }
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

export interface ProjectDirectoryChoice { id: string; directory: string }
export interface ProjectDirectoryListing { directory: string; parent: string | null; directories: { name: string; path: string }[] }
export interface ProjectDirectoryLink extends VersionFolderLink {
  host: ProjectHost;
  svnUrl: string | null;
}
export type SvnAction = 'status' | 'update' | 'add' | 'commit';
export interface ProjectDirectoryBridge {
  supportsWhiteboards?: boolean;
  supportsModelOverwrite?: boolean;
  supportsModelOutputs?: boolean;
  supportsSvnFileChanges?: boolean;
  supportsTemplates?: boolean;
  choose(): Promise<ProjectDirectoryChoice | null>;
  browse(host: ProjectHost, directory?: string): Promise<ProjectDirectoryListing>;
  prepare(input: ProjectLocation & { choiceId?: string; initializeGit?: boolean; templateId?: string; projectName?: string }): Promise<{ id: string; location: ProjectLocation }>;
  prepareSvn?(projectId: string, svnUrl: string | null, choiceId?: string): Promise<{ id: string; location: ProjectLocation }>;
  bind(projectId: string, preparationId: string): Promise<void>;
  link(projectId: string): Promise<ProjectDirectoryLink | null>;
  probeLocal?(projectId: string): Promise<string | null>;
  locateFile?(id:string,path:string):Promise<void>;
  localCatalog?(projectId: string): Promise<{ files: { relative: string; sha256: string }[]; folders: string[] }>;
  readLocal?(projectId: string, relative: string, digest: string): Promise<Uint8Array<ArrayBuffer>>;
  saveAgentOutput?(projectId: string, runId: string, kind: 'file' | 'image' | 'game', outputId: string | undefined,
    body: { folder: string; filename: string; base?: Reference }): Promise<Reference>;
  saveLocalModel?(projectId: string, intent: import('../shared/contracts.ts').BlenderSaveIntent, recover: boolean):
    Promise<{ saved: NonNullable<import('../shared/contracts.ts').BlenderModel['saved']> } | { rejected: string }>;
  saveLocalModelFile?: NonNullable<ProjectDirectoryBridge['saveLocalModel']>;
  saveLocal?(projectId: string, changes: { relative: string; fileUrl: string; sha256: string; previous: string | null }[]): Promise<{ conflict: string } | undefined>;
  createLocalFolder?(projectId: string, relative: string): Promise<void>;
  changeLocalEntry?(projectId: string, change: LibraryEntryChange): Promise<void>;
  localSample?(projectId: string): Promise<ProjectLocation>;
  vcs(id: string, provider: string, action: string, value?: string): Promise<{output:string}>;
  svn(projectId: string, action: SvnAction, argument?: string): Promise<{ output: string }>;
}

export interface DesktopAgentSelection {
  runner: Runner;
  permissionMode: AgentPermissionMode;
  image?: 'local' | 'codex';
}

export interface SshProject { destination: string; id: string; name: string; url: string }

declare global {
  interface Window {
    gameSparkerDesktop?: {
      sshWorkspaces?: {
        connect?(destination: string, password: string): Promise<void>;
        forgetPassword?(destination: string): Promise<void>;
        catalog(destination: string): Promise<{ hostname: string; projects: { id: string; name: string; createdAt: string }[] }>;
        open(destination: string, id?: string): Promise<SshProject>;
        create(destination: string, request: { id: string; name: string; location: ProjectLocation; initializeGit?: boolean; templateId?: string }): Promise<string>;
      };
      agent?: {
        capabilities(): Promise<Capabilities>;
        skills?(projectId: string): Promise<AgentSkill[]>;
        blenderInputs?(projectId: string, path?: string, offset?: number): Promise<{ entries: { name: string; directory: boolean }[]; nextOffset?: number }>;
        settings(verb: string, path: string, body?: unknown): Promise<unknown>;
        prepare(projectId: string, runId: string, selection: DesktopAgentSelection): Promise<string>;
        release(runId: string): Promise<void>;
      };
      browser?: DesktopBrowser;
      terminal?: DesktopTerminal;
      account?: DesktopAccount;
      update?: DesktopUpdate;
      notifications?: {
        permission(): Promise<NotificationPermission | 'unsupported'>;
        allow(enabled: boolean): Promise<NotificationPermission | 'unsupported'>;
        show(title: string, body: string, silent: boolean, target?: AgentNotificationTarget): Promise<void>;
        onOpen?(open: (target: AgentNotificationTarget) => void): () => void;
      };
      chooseSaveDirectory(): Promise<boolean>;
      openMediaResult?(hostId: string, jobId: string): Promise<void>;
      openInPhotoshop?(filePath: string): Promise<{ filename: string } | { error: string } | null>;
      openInExplorer?(target: ExplorerRequest): Promise<ExplorerResult>;
      fileClipboard?: { copy(files: DesktopDragAsset[], origin?:string):Promise<void>; paste():Promise<void> };
      fileDrag?: {
        prepare(items: DesktopDragAsset[]): Promise<string>;
        start(token: string): void;
        isActive?(): boolean;
        referencesFor?(files: File[]): Reference[] | undefined;
      };
      identity?(): Promise<DesktopIdentity | undefined>;
      setTheme(preference: ThemePreference): void;
      setLanguage?(preference: Language): void;
      workspaceStartupReady?(): void;
      fileShortcuts?: {
        list(projectId: string): Promise<FileShortcut[]>;
        choose(projectId: string): Promise<FileShortcut | null>;
        open(projectId: string, id: string): Promise<void>;
        remove(projectId: string, id: string): Promise<void>;
      };
      versionFolders?: VersionFolderBridge;
      projectDirectories?: ProjectDirectoryBridge;
      onAssetSaved(callback: (filename: string) => void): () => void;
    };
  }
}

export const desktop = typeof window === 'undefined' ? undefined : window.gameSparkerDesktop;
export const unlimitedDesktopAssets = typeof window !== 'undefined' && (
  /^https:\/\/[a-f0-9]{64}\.gamesparker-ssh\.invalid$/.test(window.location.origin)
  || Boolean(desktop && window.location.origin === 'https://workspace.gamesparker.invalid')
);
