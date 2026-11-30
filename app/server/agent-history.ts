// Each fork pins an existing turn. A branch of a branch follows the same cutoffs
// without copying files, run records, or messages that came after the selected turn.
export const conversationHistory = `WITH RECURSIVE history(conversation_id, cutoff_at, cutoff_id) AS (
  SELECT id, NULL::timestamptz, NULL::uuid FROM conversations WHERE project_id=$1 AND login=$2 AND id=$3
  UNION ALL
  SELECT parent.id, anchor.created_at, anchor.id FROM history h
  JOIN conversations child ON child.id=h.conversation_id
  JOIN agent_runs anchor ON anchor.id=child.fork_run_id
  JOIN conversations parent ON parent.id=anchor.conversation_id AND parent.project_id=$1 AND parent.login=$2
)`;
export const historyRuns = `FROM history h JOIN agent_runs r ON r.conversation_id=h.conversation_id
  AND (h.cutoff_id IS NULL OR (r.created_at,r.id)<=(h.cutoff_at,h.cutoff_id))`;
export const visibleHistoryRuns = `${historyRuns} AND NOT EXISTS (
  SELECT 1 FROM agent_runs edit WHERE edit.supersedes_run_id=r.id
    AND (h.cutoff_id IS NULL OR (edit.created_at,edit.id)<=(h.cutoff_at,h.cutoff_id)))`;
