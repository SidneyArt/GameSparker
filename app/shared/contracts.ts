import type { LevelMapping, ProviderApi, ProviderRetry } from './builtin-models.ts';

export const acpRunners = ['claude', 'opencode', 'deepseek-harness', 'antigravity', 'codebuddy'] as const;
export const runnerIds = ['pi', 'pi-local', 'codex', ...acpRunners] as const;
export type AcpRunner = typeof acpRunners[number];
export type Runner = typeof runnerIds[number];
export type BuiltinRunner = 'pi' | 'pi-local';

export const runnerNames: Record<Runner, string> = {
  pi: 'Game Sparker', 'pi-local': 'Game Sparker', codex: 'Codex',
  claude: 'Claude Code', opencode: 'OpenCode', 'deepseek-harness': 'DeepSeek Harness',
  antigravity: 'Antigravity CLI',
  codebuddy: 'CodeBuddy Code',
};
export const agentProviderOrder = [
  'pi', 'deepseek-harness', 'codebuddy', 'codex', 'claude', 'opencode', 'antigravity',
] as const satisfies readonly Exclude<Runner, 'pi-local'>[];

export const isAcpRunner = (runner: Runner): runner is AcpRunner => (acpRunners as readonly Runner[]).includes(runner);
export const isBuiltinRunner = (runner: Runner): runner is BuiltinRunner => runner === 'pi' || runner === 'pi-local';
export const supportsPlanMode = (runner: Runner) => runner === 'codex' || isBuiltinRunner(runner);
export const reasoningLevels = ['off', 'minimal', 'low', 'medium', 'high', 'xhigh', 'max'] as const;
export type ReasoningLevel = typeof reasoningLevels[number];

export const agentPermissionModes = ['default', 'auto-review', 'full-access'] as const;
export type AgentPermissionMode = typeof agentPermissionModes[number];
export function runnerPermissionModes(runner: Runner): readonly AgentPermissionMode[] {
  return runner === 'codex' ? agentPermissionModes : isAcpRunner(runner) ? ['default', 'full-access'] : ['default'];
}

export interface AgentConnectionInput {
  url: string;
  model: string;
  context: number;
  api?: ProviderApi;
  retry?: ProviderRetry;
  levels?: LevelMapping[];
  defaultLevel?: ReasoningLevel;
  key?: string | null;
}
export interface AgentConnection extends Omit<AgentConnectionInput, 'key'> { hasKey: boolean; custom: boolean }
export type AgentConnections = Partial<Record<BuiltinRunner, AgentConnection>>;

export interface CodexPreferences { effort: string | null; serviceTier: string | null }
export interface AgentSkill { id: string; name: string; description: string; command?: string }
export interface HostAgentSkill extends AgentSkill {
  scope: 'user' | 'repo' | 'system' | 'admin';
  enabled: boolean;
  removable: boolean;
}
export const maxHostSkillBytes = 4 * 1024 * 1024;
export const maxHostSkillFiles = 180;
export type HostMcpTransport = 'stdio' | 'http';
export interface HostMcpServer {
  id: string;
  name: string;
  description?: string;
  transport: HostMcpTransport;
  enabled: boolean;
  command?: string;
  args?: string[];
  url?: string;
  env?: Record<string, string>;
  headers?: Record<string, string>;
}
export interface HostMcpServerInput {
  id?: string;
  name: string;
  description?: string;
  transport: HostMcpTransport;
  enabled?: boolean;
  command?: string;
  args?: string[];
  url?: string;
  env?: Record<string, string>;
  headers?: Record<string, string>;
}
export const maxHostMcpServers = 64;
export type AgentFollowupMode = 'steer' | 'queue';
export interface AgentSteering { id: string; text: string; createdAt: string }
export const conversationGoalLimit = 4000;
export interface CodexGoal {
  threadId: string;
  objective: string;
  status: 'active' | 'paused' | 'blocked' | 'usageLimited' | 'budgetLimited' | 'complete';
  tokensUsed: number;
  timeUsedSeconds: number;
  tokenBudget: number | null;
}
export type GoalChange = { action: 'set' | 'edit'; objective: string } | { action: 'pause' | 'resume' | 'clear' };
export interface AgentModel {
  id: string;
  name: string;
  efforts?: string[];
  defaultEffort?: string;
  serviceTiers?: { id: string; name: string }[];
  defaultServiceTier?: string;
}
export interface CodexBinding {
  available: boolean;
  account: { type: string; email?: string | null } | null;
  device?: { verificationUrl: string; userCode: string };
  error?: string;
}
export interface CodexWeeklyQuota { usedPercent: number; resetsAt: string | null }
export type Role = 'owner' | 'reviewer';
export type JobStatus = 'queued' | 'running' | 'succeeded' | 'failed' | 'cancelled';
export type TagStatus = 'queued' | 'running' | 'matched' | 'empty' | 'failed' | 'superseded';

export interface TrialStatus {
  state: 'ready' | 'active' | 'expired_readonly' | 'cleanup_pending' | 'reclaiming' | 'reclaimed';
  activeMinutes: number;
  exportMinutes: number;
  expiresAt?: string;
  exportUntil?: string;
  versions: { used: number; limit: number };
  modelCalls: { used: number; reserved: number; limit: number };
}

export interface Setup {
  status: 'pending' | 'completed' | 'skipped';
  step: 'welcome' | 'connect' | 'start';
  runner: Runner;
}

export interface Capability {
  disabledByHost?: boolean;
  available: boolean;
  detail: string;
  model?: string;
  models?: AgentModel[];
  defaultBuiltinModel?: string;
}

export interface AcpCapability extends Capability {
  version?: string;
  input?: ('text' | 'image')[];
  reasoning?: { options: { id: string; name: string }[]; current?: string };
}

export interface BuiltinModelChoice {
  id: string;
  name: string;
  model: string;
  providerName: string;
  available: boolean;
  maxReferences?: number;
  input?: ('text' | 'image')[];
  levels?: ReasoningLevel[];
  defaultLevel?: ReasoningLevel;
}

export interface Capabilities {
  studioSkills?: boolean;
  agentPermissions?: boolean;
  blender?: Capability;
  builtinModels?: BuiltinModelChoice[];
  acp?: Partial<Record<AcpRunner, AcpCapability>>;
  pi: Capability;
  'pi-local': Capability;
  codex: Capability & { skills?: boolean; goals?: boolean };
  codexImage: Capability;
  localImage: Capability;
  vision: Capability;
}

export const iconTemplate = { id: 'item-icon-v1', name: '像素道具图标', size: 256, padding: 12 } as const;

export interface ImageTask {
  template: typeof iconTemplate.id;
  mode: 'generate' | 'edit';
  backend: 'codex' | 'local';
}

export interface ImageAttempt {
  attempt?: number;
  model: string;
  revision?: string;
  seed?: number;
  providerRef?: string;
  prompt: string;
  original: Pick<Version, 'mime' | 'width' | 'height' | 'alpha' | 'sha256' | 'bytes' | 'fileUrl'>;
}

export interface ImageGeneration extends ImageAttempt {
  backend?: ImageTask['backend'];
  previous?: Array<ImageAttempt & { error: string }>;
  referenceVersionId?: string;
}

export type ProjectHost = { kind: 'local' } | { kind: 'ssh'; destination: string };

export interface ProjectConnectionStatus {
  source: 'service' | 'desktop' | 'ssh';
  state: 'connected' | 'reconnecting' | 'directory-unavailable';
  detail?: string;
}

export interface ProjectLocation {
  host: ProjectHost;
  directory: string;
  svnUrl: string | null;
}

export const builtinPluginIds = ['blender'] as const;
export type BuiltinPluginId = typeof builtinPluginIds[number];

export interface Project {
  id: string;
  name: string;
  tutorial: boolean;
  role: Role;
  createdAt: string;
  location?: ProjectLocation | null;
  localSample?: boolean;
  usesVersions?: boolean;
  iconRevision?: string | null;
  plugins?: Record<BuiltinPluginId, boolean>;
}

export function projectRunsOnDesktop(project: Pick<Project, 'location' | 'localSample'>) {
  return project.location?.host.kind === 'local' || (!project.location && project.localSample === true);
}

export function projectUsesVersions(project: Pick<Project, 'location' | 'usesVersions'>): boolean {
  return project.usesVersions ?? (!project.location || Boolean(project.location.svnUrl));
}

export interface Tag {
  id: string;
  name: string;
  group: string;
}

export const ungroupedTagGroup = '未分组';

export interface Version {
  id: string;
  ordinal: number;
  baseId: string | null;
  state: 'draft' | 'published';
  filename: string;
  mime: string;
  sha256: string;
  bytes: number;
  width: number;
  height: number;
  alpha: boolean;
  author: string;
  note: string;
  source?: { projectId: string; assetId: string; versionId: string; packageSha256: string } | null;
  createdAt: string;
  fileUrl: string;
  thumbnailUrl?: string;
  rasterThumbnailUrl?: string;
  modelThumbnailNeedsRefresh?: true;
}

export interface Asset {
  id: string;
  projectId: string;
  name: string;
  folder: string;
  description: string;
  tags: Tag[];
  latest: Version;
  publishedId: string | null;
  tagStatus: TagStatus | null;
  tagError: string | null;
  createdAt: string;
  updatedAt: string;
  commentCount: number;
}

export interface Gallery {
  assets: Asset[];
  tags: Tag[];
  tagGroups?: string[];
  folders: string[];
  trial?: TrialStatus;
}

export interface Region { x: number; y: number; w: number; h: number }

export interface Comment {
  visual?: import('./visual-annotations.ts').VisualNote | null;
  id: string;
  number: number | null;
  author: string;
  text: string;
  region: Region | null;
  resolved: boolean;
  createdAt: string;
}

export interface Reference {
  assetId: string;
  versionId: string;
}

export interface LibraryEntryChange {
  operationId: string;
  source: string;
  target?: string;
  file?: Reference & { sha256: string };
}

export interface ReferenceSnapshot extends Reference {
  name: string;
  version: Version;
  comments: Comment[];
  candidateRunId?: string;
  candidateOutputId?: string;
  external?: true;
  attachmentRunId?: string;
  annotation?: string;
}

export const maxAgentAttachmentBytes = 8 * 1024 ** 2;
export const maxAgentAttachmentAnnotationChars = 55_000;
export const maxAgentReferenceBytes = 24 * 1024 ** 2;
export const maxAgentReferences = 6;

export interface TemporaryAnnotation { text: string; region: Region }
export interface CandidateReference { runId: string; outputId?: string; annotations: TemporaryAnnotation[] }

export interface MarkdownExcerpt { text: string; startLine: number; endLine: number; truncated?: boolean }
export interface MarkdownSelection extends Reference, MarkdownExcerpt {}
export interface MarkdownQuote extends MarkdownSelection { filename: string; ordinal: number }

export const maxConversationQuotes = 6;
export const maxConversationQuoteChars = 6_000;
export interface ConversationQuote { runId: string; role: 'user' | 'assistant'; text: string }
export interface AgentNotificationTarget { projectId: string; conversationId: string; runId: string }
export const conversationTitleLimit = 120;

export type AgentSessionActivity = 'queued' | 'running' | 'approval' | 'input' | 'failed';

export interface Conversation {
  id: string;
  title: string;
  runner: Runner;
  builtinModel?: string | null;
  builtinLevel?: ReasoningLevel | null;
  codexModel?: string | null;
  codexPreferences?: CodexPreferences | null;
  acpModel?: string | null;
  acpEffort?: string | null;
  permissionMode?: AgentPermissionMode;
  planMode?: boolean;
  goal?: CodexGoal | null;
  draft: string;
  archived: boolean;
  hasPendingRuns?: boolean;
  activity?: AgentSessionActivity | null;
  updatedAt: string;
}

export interface ToolEvent {
  name: string;
  phase: 'started' | 'finished';
  detail?: string;
  failed?: boolean;
  action?: WorkspaceAction;
}

export type AgentWorkEntry = { afterTools: number } & (
  { kind: 'commentary'; text: string } | { kind: 'thinking' }
);

export interface AgentApprovalIntent {
  title: string;
  detail?: string;
  cwd?: string;
}

export interface AgentApproval extends AgentApprovalIntent { id: string }

export interface AgentQuestion {
  id: string;
  header: string;
  question: string;
  options: { label: string; description: string }[];
  isOther: boolean;
  isSecret: boolean;
}

export interface AgentInputRequest {
  id: string;
  questions: AgentQuestion[];
  subagentId?: string;
}

export type AgentInputAnswers = Record<string, { answers: string[] }>;

export type AgentSubagentStatus = 'pending' | 'running' | 'completed' | 'failed' | 'stopped' | 'unknown';

export type AgentSubagentEntry = { id: string } & (
  { kind: 'message' | 'task'; text: string } |
  { kind: 'tool'; name: string; detail?: string; phase: ToolEvent['phase']; failed?: boolean }
);

export interface AgentSubagent {
  id: string;
  parentId?: string;
  name?: string;
  role?: string;
  task?: string;
  model?: string;
  status: AgentSubagentStatus;
  entries: AgentSubagentEntry[];
}

export interface AgentSubagentHistory {
  agents: AgentSubagent[];
  waiting: string[];
  active: boolean;
}

export type WorkspaceAction =
  | { type: 'openAsset'; reference: Reference; tab: 'info' | 'comments' | 'versions' }
  | { type: 'refreshAssets' }
  | { type: 'refreshGoal' };

export interface BlenderSettings {
  enabled: boolean;
  executable: string;
  available: boolean;
  version?: string;
  detail: string;
}

export const blenderFileFormats = ['glb', 'fbx', 'blend'] as const;
export type BlenderFileFormat = typeof blenderFileFormats[number];
export type BlenderSavedFiles = Partial<Record<BlenderFileFormat, Reference>>;

export interface BlenderOverwriteTarget extends Reference {
  filename: string;
  sha256: string;
}

export interface BlenderSaveIntent {
  runId: string;
  outputId?: string;
  folder: string;
  basename: string;
  sha256: string;
  blendSha256: string;
  format?: BlenderFileFormat;
  overwrite?: BlenderOverwriteTarget;
}

export interface BlenderModel {
  filename: string;
  sha256: string;
  bytes: number;
  blendSha256: string;
  blendBytes: number;
  fbx?: { sha256: string; bytes: number };
  saved?: BlenderSavedFiles;
}

export interface HtmlGame {
  filename: string;
  sha256: string;
  bytes: number;
  basedOn?: Reference;
  saved?: Reference;
}

export interface Candidate {
  filename?: string;
  width: number;
  height: number;
  bytes: number;
  sha256: string;
  alpha: boolean;
  transparentPixels: boolean;
  checks: string[];
  fileUrl: string;
  source?: Reference & Pick<Version, 'filename' | 'mime'>;
  saved?: Reference;
  librarySave?: AgentLibrarySave;
}

export interface CandidateFile extends Pick<Version, 'filename' | 'mime' | 'bytes' | 'sha256' | 'width' | 'height' | 'alpha' | 'fileUrl'> {
  saved?: Reference;
}

export interface AgentLibrarySave { folder: string; filename?: string; error?: string }

export type AgentOutput = { id: string; librarySave?: AgentLibrarySave; temporary?: boolean } & (
  { kind: 'image'; image: Candidate; generation: ImageGeneration }
  | { kind: 'model'; model: BlenderModel }
  | { kind: 'game'; game: HtmlGame }
  | { kind: 'file'; file: CandidateFile }
);

export function outputQuery(id?: string, params?: Record<string, string>) {
  const query = new URLSearchParams(params);
  if (id) query.set('output', id);
  return query.size ? '?' + query : '';
}

export interface AgentTokenUsage {
  uncachedInput: number;
  cachedInput: number;
  output: number;
}

export interface AgentTurnMetrics {
  steps: number;
  modelMs: number;
  toolMs: number;
  firstTokenMs?: number;
  tokens?: AgentTokenUsage;
  throughput?: { tokens: number; milliseconds: number };
  context?: { used: number; limit: number; estimated?: boolean; output?: number };
}

export interface AgentRun {
  startedAt?: string | null;
  completedAt?: string | null;
  id: string;
  conversationId: string;
  runner: Runner;
  builtinModel?: string | null;
  builtinLevel?: ReasoningLevel | null;
  permissionMode?: AgentPermissionMode;
  planMode?: boolean;
  skillId?: string | null;
  approvals?: AgentApproval[];
  inputRequests?: AgentInputRequest[];
  subagents?: AgentSubagent[];
  queuedByUser?: boolean;
  steerReady?: boolean;
  goalAction?: 'set' | 'resume' | null;
  goalProgressRevision?: number;
  steering?: AgentSteering[];
  status: JobStatus;
  prompt: string;
  plugin?: BuiltinPluginId | null;
  references: ReferenceSnapshot[];
  markdownQuote: MarkdownQuote | null;
  conversationQuotes?: ConversationQuote[];
  imageTask: ImageTask | null;
  imageGeneration: ImageGeneration | null;
  model: string | null;
  answer: string;
  streamingText?: string;
  tools: ToolEvent[];
  work?: AgentWorkEntry[];
  candidate: Candidate | null;
  htmlGame?: HtmlGame | null;
  blenderModel?: BlenderModel | null;
  outputs?: AgentOutput[];
  savedAssets?: AgentSavedAsset[];
  error: string | null;
  metrics?: AgentTurnMetrics | null;
  createdAt: string;
  updatedAt: string;
}

export interface AgentSavedAsset extends Reference {
  filename: string;
  folder: string;
  mime: string;
}

export interface AgentProgress {
  answerOffset: number;
  delta: string;
  toolOffset: number;
  tools: ToolEvent[];
  streamingText?: { offset: number; delta: string };
  work?: { offset: number; tail?: { offset: number; delta: string }; entries: AgentWorkEntry[] };
  subagents?: AgentSubagent[];
}
