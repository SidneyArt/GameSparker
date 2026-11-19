export type Runner = 'pi' | 'codex';
export type Role = 'owner' | 'reviewer';
export type JobStatus = 'queued' | 'running' | 'succeeded' | 'failed' | 'cancelled';
export type TagStatus = 'queued' | 'running' | 'matched' | 'empty' | 'failed' | 'superseded';

export interface Setup {
  status: 'pending' | 'completed' | 'skipped';
  step: 'welcome' | 'connect' | 'start';
  runner: Runner;
}

export interface Capability {
  available: boolean;
  detail: string;
  model?: string;
}

export interface Capabilities {
  pi: Capability;
  codex: Capability;
  vision: Capability;
  godot: Capability;
}

export interface Project {
  id: string;
  name: string;
  tutorial: boolean;
  role: Role;
  createdAt: string;
}

export interface Tag {
  id: string;
  name: string;
  group: string;
}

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
  createdAt: string;
  fileUrl: string;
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
  updatedAt: string;
}

export interface Gallery {
  assets: Asset[];
  tags: Tag[];
  folders: string[];
  quota: { used: number; limit: number };
}

export interface Region { x: number; y: number; w: number; h: number }

export interface Comment {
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

export interface ReferenceSnapshot extends Reference {
  name: string;
  version: Version;
  comments: Comment[];
}

export interface Conversation {
  id: string;
  title: string;
  runner: Runner;
  draft: string;
  archived: boolean;
  updatedAt: string;
}

export interface ToolEvent {
  name: string;
  phase: 'started' | 'finished';
  detail?: string;
}

export interface Candidate {
  width: number;
  height: number;
  bytes: number;
  sha256: string;
  alpha: boolean;
  transparentPixels: boolean;
  checks: string[];
  fileUrl: string;
  saved?: Reference;
}

export interface AgentRun {
  id: string;
  conversationId: string;
  runner: Runner;
  status: JobStatus;
  prompt: string;
  references: ReferenceSnapshot[];
  answer: string;
  tools: ToolEvent[];
  candidate: Candidate | null;
  error: string | null;
  createdAt: string;
}
