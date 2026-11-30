CREATE TABLE IF NOT EXISTS onboarding (
  login text PRIMARY KEY,
  status text NOT NULL CHECK (status IN ('pending', 'completed', 'skipped')),
  step text NOT NULL CHECK (step IN ('welcome', 'connect', 'start')),
  runner text NOT NULL CHECK (runner IN ('pi', 'pi-local', 'codex', 'claude', 'opencode', 'deepseek-harness', 'antigravity', 'codebuddy'))
);

CREATE TABLE IF NOT EXISTS projects (
  id uuid PRIMARY KEY,
  name text NOT NULL,
  created_by text NOT NULL,
  tutorial boolean NOT NULL DEFAULT false,
  quota_bytes bigint CHECK (quota_bytes > 0),
  created_at timestamptz NOT NULL DEFAULT now()
);
-- Older workspaces may retain the former storage ceiling for backward compatibility.
ALTER TABLE projects ALTER COLUMN quota_bytes DROP NOT NULL;
ALTER TABLE projects ADD COLUMN IF NOT EXISTS location jsonb
  CHECK (location IS NULL OR (NOT tutorial AND jsonb_typeof(location) = 'object'));
ALTER TABLE projects ADD COLUMN IF NOT EXISTS local_sample boolean NOT NULL DEFAULT false CHECK (NOT local_sample OR tutorial);
ALTER TABLE projects ADD COLUMN IF NOT EXISTS icon bytea CHECK (octet_length(icon) <= 131072);
ALTER TABLE projects ADD COLUMN IF NOT EXISTS blender_enabled boolean NOT NULL DEFAULT true;
CREATE UNIQUE INDEX IF NOT EXISTS tutorial_per_owner ON projects(created_by) WHERE tutorial;

CREATE TABLE IF NOT EXISTS project_members (
  project_id uuid NOT NULL REFERENCES projects(id) ON DELETE CASCADE,
  login text NOT NULL,
  role text NOT NULL CHECK (role IN ('owner', 'reviewer')),
  PRIMARY KEY (project_id, login)
);
CREATE INDEX IF NOT EXISTS project_members_by_login ON project_members(login);

CREATE TABLE IF NOT EXISTS project_delete_challenges (
  project_id uuid NOT NULL REFERENCES projects(id) ON DELETE CASCADE,
  login text NOT NULL,
  id uuid NOT NULL,
  code text NOT NULL,
  expires_at timestamptz NOT NULL,
  PRIMARY KEY (project_id, login)
);

CREATE TABLE IF NOT EXISTS folders (
  project_id uuid NOT NULL REFERENCES projects(id) ON DELETE CASCADE,
  path text NOT NULL,
  PRIMARY KEY (project_id, path)
);

CREATE TABLE IF NOT EXISTS tags (
  id uuid PRIMARY KEY,
  project_id uuid NOT NULL REFERENCES projects(id) ON DELETE CASCADE,
  name text NOT NULL,
  group_name text NOT NULL,
  UNIQUE (project_id, name)
);

CREATE TABLE IF NOT EXISTS tag_groups (
  project_id uuid NOT NULL REFERENCES projects(id) ON DELETE CASCADE,
  name text NOT NULL,
  PRIMARY KEY (project_id, name)
);
INSERT INTO tag_groups (project_id, name)
SELECT DISTINCT project_id, group_name FROM tags ON CONFLICT DO NOTHING;

CREATE TABLE IF NOT EXISTS file_objects (
  sha256 text PRIMARY KEY CHECK (sha256 ~ '^[0-9a-f]{64}$'),
  bytes bigint NOT NULL,
  mime text NOT NULL,
  width integer NOT NULL,
  height integer NOT NULL,
  alpha boolean NOT NULL,
  created_at timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT file_objects_media_dimensions CHECK ((width > 0 AND height > 0) OR (width = 0 AND height = 0)),
  CONSTRAINT file_objects_media_bytes CHECK (bytes > 0 OR (bytes = 0 AND mime = 'text/markdown'))
);
DO $$ BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conrelid = 'file_objects'::regclass AND conname = 'file_objects_media_dimensions') THEN
    ALTER TABLE file_objects DROP CONSTRAINT IF EXISTS file_objects_width_check,
      DROP CONSTRAINT IF EXISTS file_objects_height_check, DROP CONSTRAINT IF EXISTS file_objects_bytes_check,
      ADD CONSTRAINT file_objects_media_dimensions CHECK ((width > 0 AND height > 0) OR (width = 0 AND height = 0)),
      ADD CONSTRAINT file_objects_media_bytes CHECK (bytes > 0 OR (bytes = 0 AND mime = 'text/markdown'));
  END IF;
END $$;

CREATE TABLE IF NOT EXISTS assets (
  id uuid PRIMARY KEY,
  project_id uuid NOT NULL REFERENCES projects(id),
  name text NOT NULL,
  folder text NOT NULL DEFAULT '',
  description text NOT NULL DEFAULT '',
  tag_revision integer NOT NULL DEFAULT 0,
  latest_id uuid,
  published_id uuid,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS assets_by_project ON assets(project_id, updated_at DESC);
ALTER TABLE assets ADD COLUMN IF NOT EXISTS template_tagged boolean NOT NULL DEFAULT false;
ALTER TABLE assets ADD COLUMN IF NOT EXISTS host_path text;
ALTER TABLE assets ADD COLUMN IF NOT EXISTS host_missing boolean NOT NULL DEFAULT false;
ALTER TABLE assets ADD COLUMN IF NOT EXISTS deleted_at timestamptz;
CREATE UNIQUE INDEX IF NOT EXISTS host_file_per_project ON assets(project_id,host_path) WHERE host_path IS NOT NULL;
ALTER TABLE file_objects ADD COLUMN IF NOT EXISTS stored boolean NOT NULL DEFAULT true;

CREATE TABLE IF NOT EXISTS asset_versions (
  id uuid PRIMARY KEY,
  asset_id uuid NOT NULL REFERENCES assets(id) ON DELETE CASCADE,
  ordinal integer NOT NULL CHECK (ordinal > 0),
  base_id uuid REFERENCES asset_versions(id),
  sha256 text NOT NULL REFERENCES file_objects(sha256),
  filename text NOT NULL,
  author text NOT NULL,
  note text NOT NULL DEFAULT '',
  provenance jsonb NOT NULL DEFAULT '{}',
  published_at timestamptz,
  created_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE (asset_id, ordinal)
);
CREATE INDEX IF NOT EXISTS versions_by_object ON asset_versions(sha256);
CREATE INDEX IF NOT EXISTS versions_by_agent_run ON asset_versions((provenance->>'runId')) WHERE provenance ? 'runId';
-- Identical bytes can represent different file types, e.g. a Markdown code sample and a whiteboard.
ALTER TABLE asset_versions ADD COLUMN IF NOT EXISTS mime text;

CREATE TABLE IF NOT EXISTS studio_projects (
  project_id uuid PRIMARY KEY REFERENCES projects(id) ON DELETE CASCADE,
  template_id text NOT NULL CHECK (template_id IN ('pixel-farm', 'realistic-interior', 'cartoon-match')),
  initial_name text NOT NULL,
  template_default boolean NOT NULL DEFAULT false,
  entry_asset_id uuid REFERENCES assets(id) ON DELETE SET NULL
);
ALTER TABLE studio_projects ADD COLUMN IF NOT EXISTS ssh_creation_fingerprint text;

CREATE TABLE IF NOT EXISTS studio_starter_catalogs (
  login text PRIMARY KEY
);

CREATE TABLE IF NOT EXISTS studio_ssh_hosts (
  login text NOT NULL,
  destination text NOT NULL,
  name text NOT NULL,
  host_key text NOT NULL,
  PRIMARY KEY (login, destination)
);

CREATE TABLE IF NOT EXISTS studio_git_state (
  project_id uuid PRIMARY KEY REFERENCES projects(id) ON DELETE CASCADE,
  repository text,
  origin text,
  username text,
  token text
);

CREATE TABLE IF NOT EXISTS model_previews (
  version_id uuid PRIMARY KEY REFERENCES asset_versions(id) ON DELETE CASCADE,
  views bytea[] NOT NULL CHECK (cardinality(views) BETWEEN 1 AND 4)
);
ALTER TABLE model_previews ADD COLUMN IF NOT EXISTS cover bytea;

CREATE TABLE IF NOT EXISTS semantic_vectors (
  version_id uuid PRIMARY KEY REFERENCES asset_versions(id) ON DELETE CASCADE,
  fingerprint text NOT NULL,
  vectors jsonb NOT NULL
);

CREATE TABLE IF NOT EXISTS asset_tags (
  asset_id uuid NOT NULL REFERENCES assets(id) ON DELETE CASCADE,
  tag_id uuid NOT NULL REFERENCES tags(id) ON DELETE CASCADE,
  PRIMARY KEY (asset_id, tag_id)
);

CREATE TABLE IF NOT EXISTS operations (
  project_id uuid NOT NULL REFERENCES projects(id) ON DELETE CASCADE,
  id uuid NOT NULL,
  actor text NOT NULL,
  kind text NOT NULL,
  fingerprint text NOT NULL,
  result jsonb NOT NULL,
  created_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (project_id, id)
);

CREATE TABLE IF NOT EXISTS tag_jobs (
  version_id uuid PRIMARY KEY REFERENCES asset_versions(id) ON DELETE CASCADE,
  tag_revision integer NOT NULL,
  state text NOT NULL CHECK (state IN ('queued', 'running', 'matched', 'empty', 'failed', 'superseded')),
  matched uuid[] NOT NULL DEFAULT '{}',
  error text,
  updated_at timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS pending_tag_jobs ON tag_jobs(updated_at) WHERE state = 'queued';

CREATE TABLE IF NOT EXISTS comments (
  id uuid PRIMARY KEY,
  version_id uuid NOT NULL REFERENCES asset_versions(id) ON DELETE CASCADE,
  number integer CHECK (number > 0),
  author text NOT NULL,
  text text NOT NULL,
  region jsonb,
  resolved boolean NOT NULL DEFAULT false,
  created_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE (version_id, number)
);
CREATE INDEX IF NOT EXISTS comments_by_version ON comments(version_id, created_at);

CREATE TABLE IF NOT EXISTS reviews (
  version_id uuid PRIMARY KEY REFERENCES asset_versions(id) ON DELETE CASCADE,
  reviewer text NOT NULL,
  state text NOT NULL CHECK (state IN ('pending', 'changes', 'approved')),
  updated_at timestamptz NOT NULL DEFAULT now()
);

CREATE TABLE IF NOT EXISTS review_events (
  id uuid PRIMARY KEY,
  version_id uuid NOT NULL REFERENCES reviews(version_id) ON DELETE CASCADE,
  action text NOT NULL CHECK (action IN ('pending', 'changes', 'approved')),
  actor text NOT NULL,
  text text NOT NULL,
  created_at timestamptz NOT NULL DEFAULT now()
);

CREATE TABLE IF NOT EXISTS conversations (
  id uuid PRIMARY KEY,
  project_id uuid NOT NULL REFERENCES projects(id) ON DELETE CASCADE,
  login text NOT NULL,
  title text NOT NULL DEFAULT '新会话',
  runner text NOT NULL CHECK (runner IN ('pi', 'pi-local', 'codex', 'claude', 'opencode', 'deepseek-harness', 'antigravity', 'codebuddy')),
  draft text NOT NULL DEFAULT '',
  archived boolean NOT NULL DEFAULT false,
  updated_at timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS conversations_by_project ON conversations(project_id, login, updated_at DESC);

CREATE TABLE IF NOT EXISTS agent_runs (
  id uuid PRIMARY KEY,
  conversation_id uuid NOT NULL REFERENCES conversations(id) ON DELETE CASCADE,
  runner text NOT NULL CHECK (runner IN ('pi', 'pi-local', 'codex', 'claude', 'opencode', 'deepseek-harness', 'antigravity', 'codebuddy')),
  state text NOT NULL CHECK (state IN ('queued', 'running', 'succeeded', 'failed', 'cancelled')),
  prompt text NOT NULL,
  references_snapshot jsonb NOT NULL,
  answer text NOT NULL DEFAULT '',
  tools jsonb NOT NULL DEFAULT '[]',
  candidate jsonb,
  image_task jsonb,
  image_generation jsonb,
  model text,
  error text,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now()
);
CREATE TABLE IF NOT EXISTS agent_run_attachments (
  run_id uuid NOT NULL REFERENCES agent_runs(id) ON DELETE CASCADE,
  id uuid NOT NULL,
  content bytea NOT NULL,
  PRIMARY KEY (run_id, id)
);

ALTER TABLE agent_runs ADD COLUMN IF NOT EXISTS image_task jsonb;
ALTER TABLE agent_runs ADD COLUMN IF NOT EXISTS requested_plugin text CHECK (requested_plugin IN ('blender'));
ALTER TABLE agent_runs ADD COLUMN IF NOT EXISTS requested_skill text CHECK (requested_skill ~ '^[a-f0-9]{64}$');
ALTER TABLE agent_runs ADD COLUMN IF NOT EXISTS started_at timestamptz;
ALTER TABLE agent_runs ADD COLUMN IF NOT EXISTS completed_at timestamptz;
ALTER TABLE agent_runs ADD COLUMN IF NOT EXISTS queued_by_user boolean NOT NULL DEFAULT false;
ALTER TABLE agent_runs ADD COLUMN IF NOT EXISTS steering jsonb NOT NULL DEFAULT '[]'::jsonb;
ALTER TABLE agent_runs ADD COLUMN IF NOT EXISTS codex_goal_action text CHECK (codex_goal_action IN ('set','resume'));
ALTER TABLE agent_runs ADD COLUMN IF NOT EXISTS work jsonb NOT NULL DEFAULT '[]'::jsonb;
ALTER TABLE agent_runs ADD COLUMN IF NOT EXISTS subagents jsonb NOT NULL DEFAULT '[]'::jsonb;
CREATE UNIQUE INDEX IF NOT EXISTS one_executing_run_per_conversation ON agent_runs(conversation_id)
  WHERE state IN ('queued', 'running') AND NOT queued_by_user;
DROP INDEX IF EXISTS one_active_run_per_conversation;
CREATE INDEX IF NOT EXISTS agent_run_queue_order ON agent_runs(conversation_id,created_at,id)
  WHERE state IN ('queued', 'running');
ALTER TABLE agent_runs ADD COLUMN IF NOT EXISTS plan_mode boolean NOT NULL DEFAULT false;
ALTER TABLE agent_runs ADD COLUMN IF NOT EXISTS markdown_quote jsonb;
ALTER TABLE agent_runs ADD COLUMN IF NOT EXISTS conversation_quotes jsonb NOT NULL DEFAULT '[]'::jsonb;
ALTER TABLE agent_runs ADD COLUMN IF NOT EXISTS image_generation jsonb;
ALTER TABLE agent_runs ADD COLUMN IF NOT EXISTS html_game jsonb;
ALTER TABLE agent_runs ADD COLUMN IF NOT EXISTS blender_model jsonb;
ALTER TABLE agent_runs ADD COLUMN IF NOT EXISTS model text;
ALTER TABLE conversations ADD COLUMN IF NOT EXISTS codex_model text;
ALTER TABLE conversations ADD COLUMN IF NOT EXISTS plan_mode boolean NOT NULL DEFAULT false;
ALTER TABLE conversations ADD COLUMN IF NOT EXISTS codex_goal jsonb;
ALTER TABLE conversations ADD COLUMN IF NOT EXISTS codex_preferences jsonb;
ALTER TABLE conversations ADD COLUMN IF NOT EXISTS acp_model text;
ALTER TABLE conversations ADD COLUMN IF NOT EXISTS acp_effort text;
ALTER TABLE agent_runs ADD COLUMN IF NOT EXISTS requested_model text;
ALTER TABLE agent_runs ADD COLUMN IF NOT EXISTS requested_codex_preferences jsonb;
ALTER TABLE agent_runs ADD COLUMN IF NOT EXISTS requested_acp_effort text;
ALTER TABLE conversations ADD COLUMN IF NOT EXISTS permission_mode text NOT NULL DEFAULT 'default'
  CHECK (permission_mode IN ('default','auto-review','full-access'));
ALTER TABLE agent_runs ADD COLUMN IF NOT EXISTS permission_mode text NOT NULL DEFAULT 'default'
  CHECK (permission_mode IN ('default','auto-review','full-access'));
ALTER TABLE agent_runs ADD COLUMN IF NOT EXISTS desktop_agent boolean NOT NULL DEFAULT false;
ALTER TABLE agent_runs ADD COLUMN IF NOT EXISTS requested_connection text;
ALTER TABLE agent_runs ADD COLUMN IF NOT EXISTS builtin_model text;
ALTER TABLE conversations ADD COLUMN IF NOT EXISTS builtin_model text;
ALTER TABLE conversations ADD COLUMN IF NOT EXISTS builtin_level text;
ALTER TABLE agent_runs ADD COLUMN IF NOT EXISTS builtin_level text;
ALTER TABLE conversations ADD COLUMN IF NOT EXISTS pi_session text;
ALTER TABLE conversations ADD COLUMN IF NOT EXISTS pi_connection text;
ALTER TABLE conversations ADD COLUMN IF NOT EXISTS codex_thread text;
ALTER TABLE conversations ADD COLUMN IF NOT EXISTS codex_host text;
ALTER TABLE conversations ADD COLUMN IF NOT EXISTS codex_tools_revision text;
ALTER TABLE conversations ADD COLUMN IF NOT EXISTS fork_run_id uuid REFERENCES agent_runs(id) ON DELETE SET NULL;
ALTER TABLE agent_runs ADD COLUMN IF NOT EXISTS checkpoint jsonb;
ALTER TABLE agent_runs ADD COLUMN IF NOT EXISTS metrics jsonb;
ALTER TABLE agent_runs ADD COLUMN IF NOT EXISTS supersedes_run_id uuid REFERENCES agent_runs(id) ON DELETE SET NULL;
CREATE INDEX IF NOT EXISTS agent_runs_by_conversation ON agent_runs(conversation_id, created_at, id);
CREATE UNIQUE INDEX IF NOT EXISTS agent_runs_supersedes ON agent_runs(supersedes_run_id) WHERE supersedes_run_id IS NOT NULL;

CREATE TABLE IF NOT EXISTS agent_outputs (
  id uuid PRIMARY KEY,
  run_id uuid NOT NULL REFERENCES agent_runs(id) ON DELETE CASCADE,
  position integer NOT NULL CHECK (position > 0),
  data jsonb NOT NULL CHECK (data->>'kind' IN ('image','model','game','file')),
  UNIQUE (run_id, position)
);

DO $$
DECLARE
  relation text;
  constraint_name text;
BEGIN
  FOREACH relation IN ARRAY ARRAY['onboarding', 'conversations', 'agent_runs'] LOOP
    constraint_name := relation || '_runner_check';
    IF EXISTS (SELECT FROM pg_constraint WHERE conrelid = relation::regclass AND conname = constraint_name
        AND strpos(pg_get_constraintdef(oid), 'codebuddy') = 0) THEN
      EXECUTE format('ALTER TABLE %I DROP CONSTRAINT %I, ADD CONSTRAINT %I CHECK (runner IN (%L,%L,%L,%L,%L,%L,%L,%L))',
        relation, constraint_name, constraint_name, 'pi', 'pi-local', 'codex', 'claude', 'opencode', 'deepseek-harness', 'antigravity', 'codebuddy');
    END IF;
  END LOOP;
END $$;

CREATE TABLE IF NOT EXISTS deliveries (
  id uuid PRIMARY KEY,
  project_id uuid NOT NULL REFERENCES projects(id) ON DELETE CASCADE,
  actor text NOT NULL,
  manifest jsonb NOT NULL,
  engine_check jsonb,
  created_at timestamptz NOT NULL DEFAULT now()
);

ALTER TABLE reviews ADD COLUMN IF NOT EXISTS delivery_id uuid REFERENCES deliveries(id) ON DELETE SET NULL;
ALTER TABLE reviews ADD COLUMN IF NOT EXISTS delivery_error text;

CREATE TABLE IF NOT EXISTS trial_workspaces (
  id uuid PRIMARY KEY,
  project_id uuid UNIQUE REFERENCES projects(id) ON DELETE SET NULL,
  owner_key text NOT NULL UNIQUE,
  reviewer_key text UNIQUE,
  invite_key text UNIQUE,
  join_id uuid,
  status text NOT NULL DEFAULT 'active' CHECK (status IN ('active','expired_readonly','cleanup_pending','reclaiming','reclaimed')),
  expires_at timestamptz NOT NULL,
  export_until timestamptz NOT NULL CHECK (export_until > expires_at),
  version_limit integer NOT NULL CHECK (version_limit > 0),
  model_limit integer NOT NULL CHECK (model_limit > 0),
  cleanup_files jsonb NOT NULL DEFAULT '{"runs":[],"objects":[]}',
  cleanup_after timestamptz,
  reclaimed_at timestamptz
);
CREATE INDEX IF NOT EXISTS trial_workspaces_cleanup ON trial_workspaces (status,export_until,cleanup_after);

CREATE TABLE IF NOT EXISTS trial_model_calls (
  id bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  project_id uuid NOT NULL REFERENCES projects(id) ON DELETE CASCADE,
  run_id uuid REFERENCES agent_runs(id) ON DELETE CASCADE,
  kind text NOT NULL CHECK (kind IN ('pi','translation','image','tag')),
  started_at timestamptz NOT NULL DEFAULT clock_timestamp()
);
CREATE INDEX IF NOT EXISTS trial_calls_by_project ON trial_model_calls(project_id,run_id);

CREATE TABLE IF NOT EXISTS trial_baseline_objects (
  sha256 text PRIMARY KEY REFERENCES file_objects(sha256)
);
ALTER TABLE agent_runs ADD COLUMN IF NOT EXISTS unlimited_assets boolean NOT NULL DEFAULT false;
ALTER TABLE agent_runs ADD COLUMN IF NOT EXISTS stage_bytes bigint NOT NULL DEFAULT 0 CHECK (stage_bytes >= 0);

CREATE TABLE IF NOT EXISTS visual_notes (
  id uuid PRIMARY KEY,
  project_id uuid NOT NULL REFERENCES projects(id) ON DELETE CASCADE,
  run_id uuid REFERENCES agent_runs(id) ON DELETE CASCADE,
  kind text CHECK (kind IN ('image','model','game','file')),
  author text NOT NULL,
  text text NOT NULL,
  source text NOT NULL,
  marks jsonb NOT NULL,
  width integer NOT NULL,
  height integer NOT NULL,
  image bytea NOT NULL,
  created_at timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS visual_notes_by_run ON visual_notes(run_id,kind);
CREATE INDEX IF NOT EXISTS visual_notes_by_project ON visual_notes(project_id);
ALTER TABLE visual_notes ADD COLUMN IF NOT EXISTS output_id uuid;
CREATE INDEX IF NOT EXISTS visual_notes_by_output ON visual_notes(output_id) WHERE output_id IS NOT NULL;
DO $$
BEGIN
  IF EXISTS (SELECT FROM pg_constraint WHERE conrelid='visual_notes'::regclass AND conname='visual_notes_kind_check'
      AND strpos(pg_get_constraintdef(oid), '''file''')=0) THEN
    ALTER TABLE visual_notes DROP CONSTRAINT visual_notes_kind_check,
      ADD CONSTRAINT visual_notes_kind_check CHECK (kind IN ('image','model','game','file'));
  END IF;
END $$;
ALTER TABLE comments ADD COLUMN IF NOT EXISTS visual_note_id uuid REFERENCES visual_notes(id) ON DELETE SET NULL;
CREATE UNIQUE INDEX IF NOT EXISTS version_visual_note ON comments(version_id,visual_note_id);
