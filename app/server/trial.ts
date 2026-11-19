import { randomBytes, randomUUID } from 'node:crypto';
import { readdir, rm, stat, unlink } from 'node:fs/promises';
import { dirname, join, resolve } from 'node:path';
import type { FastifyInstance, FastifyRequest } from 'fastify';
import { strToU8, zipSync } from 'fflate';
import type pg from 'pg';
import { z } from 'zod';
import type { AgentWorker } from './agent.ts';
import { requireProject } from './access.ts';
import { AppError } from './config.ts';
import type { Config } from './config.ts';
import { transaction } from './database.ts';
import { sha256 } from './files.ts';
import type { FileObjects } from './files.ts';
import { createProjectRecord, identifier, projectsFor } from './library.ts';
import { ownerLogin, reviewerLogin, trialCookie, trialKey, trialToken } from './trial-auth.ts';
import type { TrialSession } from './trial-auth.ts';
import { trialDefaults, trialStatus } from './trial-budget.ts';

const setup = { status: 'completed', step: 'start', runner: 'pi' } as const;
const unavailable = '试用导出期限已结束。';
const canRead = (state: TrialSession['state']) => state === 'active' || state === 'expired_readonly';

export function limitTrialTransfers(app: FastifyInstance) {
  const isTransfer = (url: string, method: string) => url.startsWith('/api/projects/') &&
    (/\/(?:trial-export|zip|verify|preview|palette|channels\/:channel|import-package(?:\/check)?|restore|save)$/.test(url) ||
      (method === 'POST' && /\/(?:assets|versions)$/.test(url)));
  type Transfer = { handling: boolean; ended: boolean; release: () => void };
  const requests = new WeakMap<FastifyRequest, Transfer>();
  let transfers = 0;
  app.addHook('onRequest', async (request, reply) => {
    if (!isTransfer(request.routeOptions.url ?? '', request.method)) return;
    if (transfers >= 2) throw new AppError(429, '试用正在处理其他文件，请稍后重试。');
    transfers++;
    const transfer: Transfer = { handling: false, ended: false, release() {
      if (requests.delete(request)) transfers--;
    } };
    requests.set(request, transfer);
    function end() {
      transfer.ended = true;
      if (!transfer.handling) transfer.release();
    }
    reply.raw.once('finish', end);
    reply.raw.once('close', end);
  });
  app.addHook('onRoute', route => {
    if (![route.method].flat().some(method => isTransfer(route.url, method))) return;
    const handle = route.handler;
    route.handler = async function (request, reply) {
      const transfer = requests.get(request);
      if (!transfer) return handle.call(this, request, reply);
      transfer.handling = true;
      try { return await handle.call(this, request, reply); }
      finally {
        transfer.handling = false;
        if (transfer.ended) transfer.release();
      }
    };
  });
}

export async function holdTrialWorker(pool: pg.Pool) {
  const client = await pool.connect();
  try {
    const { rows: [row] } = await client.query<{ acquired: boolean }>(
      "SELECT pg_try_advisory_lock(hashtext('gamesparker-trial-worker')) AS acquired");
    if (!row.acquired) throw new Error('Another GameSparker trial worker already uses this database.');
    return () => client.release(true);
  } catch (error) {
    client.release(true);
    throw error;
  }
}

export async function trialBootstrap(pool: pg.Pool, session: TrialSession | null, config: Config) {
  const trial = session?.projectId && canRead(session.state) ? await trialStatus(pool, session.projectId, config)
    : { ...trialDefaults(config), state: session?.state ?? 'ready' };
  const login = session?.role === 'reviewer' ? reviewerLogin(session.id) : session ? ownerLogin(session.id) : '';
  const projects = session?.projectId && canRead(session.state) ? await projectsFor(pool, login) : [];
  return { setup, projects, canCreate: false, trial };
}

export function trialRoutes(app: FastifyInstance, pool: pg.Pool, files: FileObjects, config: Config) {
  const settings = config.trial!;
  app.post('/api/trial/start', async (request, reply) => {
    if (request.trialSession && canRead(request.trialSession.state)) return trialBootstrap(pool, request.trialSession, config);
    const { id: operationId } = z.object({ id: identifier }).parse(request.body);
    const key = trialKey(config, 'owner', operationId);
    const session = await transaction(pool, async db => {
      await db.query("SELECT pg_advisory_xact_lock(hashtext('gamesparker-trial-admission'))");
      const replay = (await db.query<TrialSession>(`SELECT id,project_id AS "projectId",'owner' AS role,
        expires_at AS "expiresAt",export_until AS "exportUntil",
        CASE WHEN status='active' AND expires_at<=clock_timestamp() THEN 'expired_readonly' ELSE status END AS state
        FROM trial_workspaces WHERE owner_key=$1`, [sha256(key)])).rows[0];
      if (replay) {
        if (!replay.projectId || !canRead(replay.state) || replay.exportUntil.getTime() <= Date.now()) throw new AppError(410, unavailable);
        return replay;
      }
      const count = (await db.query<{ count: number }>("SELECT count(*)::integer AS count FROM trial_workspaces WHERE status<>'reclaimed'")).rows[0].count;
      if (count >= settings.maxProjects) throw new AppError(429, '试用名额已满，请稍后再试。');
      const id = randomUUID();
      const project = await createProjectRecord(db, files, ownerLogin(id), '林地营地 · 试用工程', config.quota, true);
      return (await db.query<TrialSession>(`INSERT INTO trial_workspaces(id,project_id,owner_key,expires_at,export_until,version_limit,model_limit)
        VALUES ($1,$2,$3,clock_timestamp()+make_interval(mins=>$4),clock_timestamp()+make_interval(mins=>$4+$5),$6,$7)
        RETURNING id,project_id AS "projectId",'owner' AS role,status AS state,expires_at AS "expiresAt",export_until AS "exportUntil"`,
      [id, project.id, sha256(key), settings.activeMinutes, settings.exportMinutes, settings.versions, settings.modelCalls])).rows[0];
    });
    trialCookie(config, reply, key, session.exportUntil);
    return trialBootstrap(pool, session, config);
  });

  app.post('/api/trial/review-invite', async request => {
    const session = request.trialSession!;
    if (session.role !== 'owner') throw new AppError(403, '只有试用项目的作者可以邀请评审人。');
    const invite = randomBytes(32).toString('hex');
    const result = await pool.query(`UPDATE trial_workspaces SET invite_key=$2 WHERE id=$1 AND reviewer_key IS NULL
      AND status='active' AND expires_at>clock_timestamp()`, [session.id, sha256(invite)]);
    if (!result.rowCount) throw new AppError(409, '已有评审人加入，或试用期已结束。');
    return { invite };
  });

  app.post('/api/trial/join', async (request, reply) => {
    const { invite, id } = z.object({ invite: z.string().regex(trialToken), id: identifier }).parse(request.body);
    if (request.trialSession && canRead(request.trialSession.state)) {
      throw new AppError(409, '请用另一个浏览器或隐私窗口打开评审邀请。');
    }
    const key = trialKey(config, 'reviewer', invite + ':' + id);
    const session = await transaction(pool, async db => {
      const row = (await db.query<TrialSession & { previousKey: string | null; joinId: string | null }>(`SELECT id,project_id AS "projectId",
        'reviewer' AS role,status AS state,expires_at AS "expiresAt",export_until AS "exportUntil",
        reviewer_key AS "previousKey",join_id AS "joinId" FROM trial_workspaces
        WHERE invite_key=$1 AND status='active' AND expires_at>clock_timestamp() FOR UPDATE`, [sha256(invite)])).rows[0];
      if (!row?.projectId || (row.previousKey && (row.joinId !== id || row.previousKey !== sha256(key)))) {
        throw new AppError(410, '评审邀请已用过或过期。');
      }
      if (!row.previousKey) {
        await db.query("INSERT INTO project_members(project_id,login,role) VALUES ($1,$2,'reviewer')", [row.projectId, reviewerLogin(row.id)]);
        await db.query('UPDATE trial_workspaces SET reviewer_key=$2,join_id=$3 WHERE id=$1', [row.id, sha256(key), id]);
      }
      return row;
    });
    trialCookie(config, reply, key, session.exportUntil);
    return trialBootstrap(pool, session, config);
  });

  app.get('/api/projects/:projectId/trial-export', async (request, reply) => {
    const { projectId } = z.object({ projectId: identifier }).parse(request.params);
    const project = await requireProject(pool, projectId, request.login);
    const versions = (await pool.query<{ sha256: string; mime: string }>(`SELECT a.id AS "assetId",a.name,a.folder,v.id AS "versionId",
      v.filename,v.ordinal,v.published_at IS NOT NULL AS published,f.sha256,f.mime,f.width,f.height,f.bytes::float8 AS bytes
      FROM assets a JOIN asset_versions v ON v.asset_id=a.id JOIN file_objects f ON f.sha256=v.sha256
      WHERE a.project_id=$1 ORDER BY a.id,v.ordinal`, [projectId])).rows;
    const ext: Record<string, string> = { 'image/png': 'png', 'image/jpeg': 'jpg', 'image/webp': 'webp' };
    const entries: Record<string, Uint8Array> = {};
    const manifest = [];
    for (const version of versions) {
      const path = 'files/' + version.sha256 + '.' + ext[version.mime];
      if (!entries[path]) {
        const bytes = await files.read(version.sha256);
        if (sha256(bytes) !== version.sha256) throw new AppError(409, '有文件未通过哈希校验。');
        entries[path] = bytes;
      }
      manifest.push({ ...version, path });
    }
    entries['manifest.json'] = strToU8(JSON.stringify({ schema: 'gamesparker.trial-export.v1', projectId, name: project.name, versions: manifest }, null, 2));
    return reply.type('application/zip').header('Content-Disposition', 'attachment; filename="GameSparker-trial.zip"').send(Buffer.from(zipSync(entries, { level: 0 })));
  });
}

const cleanupItems = z.object({ runs: z.array(identifier), objects: z.array(z.string().regex(/^[a-f0-9]{64}$/)) });

async function trialSweep(pool: pg.Pool, files: FileObjects, agents: AgentWorker) {
  await pool.query("UPDATE trial_workspaces SET status='expired_readonly' WHERE status='active' AND expires_at<=clock_timestamp()");
  await pool.query(`UPDATE agent_runs r SET state='cancelled',stage_bytes=0,updated_at=now() FROM conversations c,trial_workspaces t
    WHERE c.id=r.conversation_id AND c.project_id=t.project_id AND r.state='queued' AND t.status<>'active'`);
  const running = await pool.query<{ id: string }>(`SELECT r.id FROM agent_runs r JOIN conversations c ON c.id=r.conversation_id
    JOIN trial_workspaces t ON t.project_id=c.project_id WHERE r.state='running' AND t.status<>'active'`);
  for (const { id } of running.rows) await agents.cancel(id);
  await pool.query(`UPDATE tag_jobs j SET state='superseded' FROM asset_versions v,assets a,trial_workspaces t
    WHERE v.id=j.version_id AND a.id=v.asset_id AND a.project_id=t.project_id AND j.state='queued' AND t.status<>'active'`);
  await pool.query("UPDATE trial_workspaces SET status='cleanup_pending' WHERE status='expired_readonly' AND export_until<=clock_timestamp()");
  const expired = (await pool.query<{ id: string; projectId: string }>(
    'SELECT id,project_id AS "projectId" FROM trial_workspaces WHERE status=$1 AND project_id IS NOT NULL', ['cleanup_pending'])).rows;
  for (const entry of expired) await transaction(pool, async db => {
    const locked = await db.query('SELECT id FROM projects WHERE id=$1 FOR UPDATE', [entry.projectId]);
    if (!locked.rowCount) return;
    const jobs = (await db.query<{ id: string; active: boolean }>(`SELECT r.id,r.state IN ('queued','running') AS active
      FROM agent_runs r JOIN conversations c ON c.id=r.conversation_id WHERE c.project_id=$1`, [entry.projectId])).rows;
    if (jobs.some(job => job.active || agents.isActive(job.id))) return;
    if ((await db.query(`SELECT 1 FROM tag_jobs j JOIN asset_versions v ON v.id=j.version_id
      JOIN assets a ON a.id=v.asset_id WHERE a.project_id=$1 AND j.state='running' LIMIT 1`, [entry.projectId])).rowCount) return;
    const objects = (await db.query<{ sha256: string }>(`SELECT DISTINCT v.sha256 FROM asset_versions v JOIN assets a ON a.id=v.asset_id
      WHERE a.project_id=$1`, [entry.projectId])).rows.map(item => item.sha256);
    await db.query('DELETE FROM onboarding WHERE login=ANY($1::text[])', [[ownerLogin(entry.id), reviewerLogin(entry.id)]]);
    await db.query('DELETE FROM assets WHERE project_id=$1', [entry.projectId]);
    await db.query('DELETE FROM projects WHERE id=$1', [entry.projectId]);
    await db.query(`UPDATE trial_workspaces SET status='reclaiming',cleanup_after=clock_timestamp()+interval '1 minute',cleanup_files=$2
      WHERE id=$1`, [entry.id, { runs: jobs.map(item => item.id), objects }]);
  });

  const reclaim = (await pool.query<{ id: string; cleanup_files: unknown }>(`SELECT id,cleanup_files FROM trial_workspaces
    WHERE status='reclaiming' AND cleanup_after<=clock_timestamp()`)).rows;
  for (const row of reclaim) await transaction(pool, async db => {
    const { runs, objects } = cleanupItems.parse(row.cleanup_files);
    for (const id of runs) {
      const root = resolve(agents.config.dataDir, 'agent-runs');
      const directory = resolve(agents.directory(id));
      if (dirname(directory) !== root) throw new Error('Invalid trial task directory.');
      await rm(directory, { recursive: true, force: true });
    }
    await files.lockWrites(db);
    for (const hash of objects) {
      const referenced = await db.query(`SELECT 1 FROM asset_versions WHERE sha256=$1
        UNION ALL SELECT 1 FROM trial_baseline_objects WHERE sha256=$1 LIMIT 1`, [hash]);
      if (referenced.rowCount) continue;
      try { await unlink(files.path(hash)); }
      catch (error) { if ((error as NodeJS.ErrnoException).code !== 'ENOENT') throw error; }
      await db.query('DELETE FROM file_objects WHERE sha256=$1', [hash]);
    }
    await db.query(`UPDATE trial_workspaces SET status='reclaimed',reclaimed_at=clock_timestamp(),cleanup_files='{"runs":[],"objects":[]}'
      WHERE id=$1`, [row.id]);
  });
  await pool.query("DELETE FROM trial_workspaces WHERE status='reclaimed' AND reclaimed_at<clock_timestamp()-interval '1 day'");
}

async function pruneDetachedFiles(pool: pg.Pool, files: FileObjects) {
  await transaction(pool, async db => {
    await files.lockWrites(db);
    const known = new Set((await db.query<{ sha256: string }>('SELECT sha256 FROM file_objects')).rows.map(item => item.sha256));
    const cutoff = Date.now() - 60_000;
    const buckets = await readdir(files.root, { withFileTypes: true }).catch((error: NodeJS.ErrnoException) => {
      if (error.code === 'ENOENT') return [];
      throw error;
    });
    for (const bucket of buckets) {
      if (!bucket.isDirectory() || !/^[a-f0-9]{2}$/.test(bucket.name)) continue;
      const folder = join(files.root, bucket.name);
      for (const item of await readdir(folder, { withFileTypes: true })) {
        const detached = /^[a-f0-9]{64}$/.test(item.name) && item.name.startsWith(bucket.name) && !known.has(item.name);
        const partial = /^\.[a-f0-9-]{36}\.tmp$/.test(item.name);
        const file = join(folder, item.name);
        if (item.isFile() && (detached || partial) && (await stat(file)).mtimeMs < cutoff) await unlink(file);
      }
    }
  });
}

export function startTrialSweep(pool: pg.Pool, files: FileObjects, agents: AgentWorker, report: (error: unknown) => void) {
  let stopped = false, timer: ReturnType<typeof setTimeout>;
  let pending: Promise<void>;
  let detachedAt = 0;
  const tick = () => {
    pending = trialSweep(pool, files, agents).then(async () => {
      if (detachedAt <= Date.now()) {
        await pruneDetachedFiles(pool, files);
        detachedAt = Date.now() + 60_000;
      }
    }).catch(report).finally(() => {
      if (!stopped) timer = setTimeout(tick, 3000);
    });
  };
  tick();
  return async () => { stopped = true; clearTimeout(timer); await pending; };
}
