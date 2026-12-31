/**
 * PLAN-KEY-01 HTTP surface under /api/v1/plan: the publication plan for Kuba's assistant (Varian).
 *
 * Only a `plan` access key is accepted, under the STREAM-LIVE-01 device rules (Bearer only, refused
 * with a cookie or an Origin). It can list the plan, add an entry and change an entry's title,
 * status, date and slot, or link the entry to the kDrive folder of its finished film. Nothing here
 * returns a script, notes, hooks, files or a folder listing, and nothing deletes.
 *
 * Writes are recorded as NOXAVA, whose assistant holds the key, and go through CoreRepository, so
 * version checks, idempotency, the cover gate and idea promotion stay the ones the app uses.
 */

import type { FastifyInstance, FastifyReply, FastifyRequest } from 'fastify';

import type { PlanEntry, PublicationSlot, ReelFormat, ReelStatus } from '@szronox/contracts';

import { rateLimited } from '../auth/service.js';
import { createThrottle, type Throttle } from '../auth/throttle.js';
import { findUserByName } from '../auth/users.js';
import { CoreError, internalError, validationError } from '../core/errors.js';
import { type Actor, CoreRepository } from '../core/repository.js';
import type { Database, Queryable } from '../db/client.js';
import { authenticateDevice } from '../live/keys.js';
import { type KdriveClient, KdriveError, httpKdriveClient } from '../kdrive/client.js';
import type { KdriveConfig } from '../kdrive/config.js';
import { initialSourceMetadata } from '../source/metadata.js';

export interface PlanDependencies {
  db: Database;
  now?: () => number;
  deviceThrottle?: Throttle;
  kdrive?: KdriveConfig | null;
  /** Tests only. */
  kdriveClient?: KdriveClient;
}

export const DEFAULT_PLAN_DEVICE_THROTTLE = { limit: 120, windowMs: 60_000 } as const;
export const PLAN_LIST_LIMIT = 300;
export const PLAN_TITLE_MAX = 300;
/** Same moment as ARCHIVE-01 in apps/web/src/data/reel-archive.ts: older undated ideas are archived. */
export const PLAN_ARCHIVE_CUTOFF = '2026-12-09T11:16:00Z';

const CHANGEABLE = ['title', 'status', 'plannedPublicationDate', 'plannedPublicationSlot'];
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

interface PlanRow {
  id: string; title: string; label: string | null; format: ReelFormat; status: ReelStatus;
  planned_date: string | null; slot: PublicationSlot | null; version: number;
}

const PLAN_COLUMNS = `
  r.id, r.title, r.format, r.status, r.version,
  to_char(r.planned_publication_date, 'YYYY-MM-DD') as planned_date, r.planned_publication_slot as slot,
  left(coalesce(
    nullif(btrim(r.title), ''),
    (select nullif(btrim(h.text), '') from app.reel_hooks h where h.id = r.selected_hook_id),
    nullif(btrim(r.source_metadata->>'headline'), ''),
    nullif(btrim(r.original_input->>'text'), ''),
    nullif(btrim(r.original_input->>'url'), '')
  ), 160) as label`;

function entryOf(row: PlanRow): PlanEntry {
  return {
    id: row.id, title: row.title, label: row.label, format: row.format, status: row.status,
    plannedPublicationDate: row.planned_date, plannedPublicationSlot: row.slot, version: Number(row.version),
  };
}

async function loadEntry(db: Queryable, id: string): Promise<PlanEntry> {
  const result = await db.query<PlanRow>(`select ${PLAN_COLUMNS} from app.reels r where r.id = $1`, [id]);
  return entryOf(result.rows[0]);
}

function uuid(value: unknown, field: string): string {
  if (typeof value !== 'string' || !UUID.test(value)) throw validationError(`${field} must be a UUID`, { field });
  return value.toLowerCase();
}

function titleOf(value: unknown): string {
  if (typeof value !== 'string' || value.trim() === '' || value.trim().length > PLAN_TITLE_MAX) {
    throw validationError(`title must be 1–${PLAN_TITLE_MAX} characters`, { field: 'title' });
  }
  return value.trim();
}

export function registerPlanRoutes(app: FastifyInstance, dependencies: PlanDependencies): void {
  const { db } = dependencies;
  const now = dependencies.now ?? (() => Date.now());
  const throttle = dependencies.deviceThrottle ?? createThrottle({ ...DEFAULT_PLAN_DEVICE_THROTTLE, now });
  const kdrive = dependencies.kdrive ?? null;
  const drive = kdrive ? dependencies.kdriveClient ?? httpKdriveClient({ driveId: kdrive.driveId, token: kdrive.token }) : null;
  // No capture-draft hook: an entry added here never starts a paid AI run.
  const core = new CoreRepository(db);

  const handle = (body: (request: FastifyRequest, reply: FastifyReply) => Promise<unknown>) =>
    async (request: FastifyRequest, reply: FastifyReply) => {
      reply.header('cache-control', 'no-store');
      try {
        const key = await authenticateDevice(db, request, 'plan', now);
        const decision = throttle.consume(key.id);
        if (!decision.allowed) throw rateLimited(decision.retryAfterSeconds);
        return await body(request, reply);
      } catch (error) {
        if (error instanceof CoreError) {
          const retryAfter = error.details?.retryAfterSeconds;
          if (error.code === 'RATE_LIMITED' && typeof retryAfter === 'number') reply.header('retry-after', String(retryAfter));
          return reply.code(error.status).send(error.toEnvelope());
        }
        request.log.error(error);
        return reply.code(500).send(internalError().toEnvelope());
      }
    };

  async function owner(): Promise<Actor> {
    const user = await findUserByName(db, 'NOXAVA');
    if (!user) throw internalError();
    return { id: user.id, name: 'NOXAVA' };
  }

  // Open entries plus the last 30 days of published or planned ones; archived ideas only when dated.
  app.get('/api/v1/plan/entries', handle(async () => {
    const result = await db.query<PlanRow>(
      `select ${PLAN_COLUMNS} from app.reels r
        where r.deleted_at is null and r.absorbed_into is null
          and case when r.planned_publication_date is not null
                then r.status <> 'published' or r.planned_publication_date >= ($1::timestamptz at time zone 'Europe/Warsaw')::date - 30
                else r.status <> 'published' and r.created_at >= $2::timestamptz end
        order by r.planned_publication_date nulls last,
                 array_position(array['morning', 'afternoon', 'evening'], r.planned_publication_slot),
                 r.created_at desc, r.id
        limit ${PLAN_LIST_LIMIT}`,
      [new Date(now()).toISOString(), PLAN_ARCHIVE_CUTOFF],
    );
    return { items: result.rows.map(entryOf) };
  }));

  app.post('/api/v1/plan/entries', handle(async (request, reply) => {
    const body = (request.body ?? {}) as Record<string, unknown>;
    const operationId = uuid(body.operationId, 'operationId');
    const reelId = uuid(body.reelId, 'reelId');
    const title = titleOf(body.title);
    const format = body.format ?? 'reel';
    if (format !== 'reel' && format !== 'stream') throw validationError('format must be "reel" or "stream"', { field: 'format' });
    const actor = await owner();
    const input = { text: title, images: [] };
    const entry = await core.idempotent(actor, operationId, 'POST /plan/entries', { reelId, title, format }, async (tx) => {
      await tx.query(
        `insert into app.reels (id, format, title, original_input, input_note, script, script_revision, priority, created_by, source_metadata)
         values ($1, $2, $3, $4, '', '', 0, 'normal', $5, $6)`,
        [reelId, format, title, JSON.stringify(input), actor.id, JSON.stringify(initialSourceMetadata(input))],
      );
      return loadEntry(tx, reelId);
    });
    return reply.code(201).send(entry);
  }));

  // The film's folder is given as a parent id and its path below it (`2026/Title`), because Varian's
  // computer sees names, not kDrive ids. The folder must already be there; nothing is created in
  // kDrive. A folder linked from somewhere else than beside this one is someone's choice and stays.
  app.put('/api/v1/plan/entries/:id/kdrive-folder', handle(async (request) => {
    const id = uuid((request.params as { id: string }).id, 'id');
    const body = (request.body ?? {}) as Record<string, unknown>;
    const operationId = uuid(body.operationId, 'operationId');
    const expectedVersion = body.expectedVersion;
    if (typeof expectedVersion !== 'number' || !Number.isInteger(expectedVersion) || expectedVersion < 1) {
      throw validationError('expectedVersion must be a positive integer', { field: 'expectedVersion' });
    }
    const { parentFolderId, name } = body;
    if (typeof parentFolderId !== 'string' || !/^\d{1,20}$/.test(parentFolderId)) {
      throw validationError('parentFolderId must be a numeric kDrive id', { field: 'parentFolderId' });
    }
    if (typeof name !== 'string' || name === '' || name.length > 255) throw validationError('name is required', { field: 'name' });
    const parts = name.split('/');
    if (parts.length > 3) throw validationError('name is at most three folders deep', { field: 'name' });
    if (!kdrive || !drive) {
      throw new CoreError({ status: 503, code: 'PROVIDER_UNAVAILABLE', retryable: false,
        message: 'kDrive integration is not configured', details: { reason: 'kdrive_not_configured' } });
    }
    let folderId = parentFolderId;
    let beside: string[] = [];
    try {
      for (const part of parts) {
        const children = (await drive.listChildren(folderId)).filter((child) => child.type === 'dir' && child.status === 'ok');
        // NFC: macOS and Windows may spell the same Polish letters differently.
        const found = children.find((child) => child.name.normalize('NFC') === part.normalize('NFC'));
        // Also while the computer is still uploading it.
        if (!found) throw new CoreError({ status: 422, code: 'PROVIDER_RESOURCE_MISSING', message: 'kDrive folder not found' });
        beside = children.map((child) => child.id);
        folderId = found.id;
      }
    } catch (error) {
      if (!(error instanceof KdriveError)) throw error;
      throw new CoreError({ status: 503, code: 'PROVIDER_UNAVAILABLE', retryable: true, message: 'kDrive did not answer',
        details: { provider: 'kdrive', reason: error.failure } });
    }
    const current = (await core.getReel(id)).kdriveFolder;
    if (current && (current.folderId === folderId || !beside.includes(current.folderId))) return loadEntry(db, id);
    const folder = { driveId: kdrive.driveId, folderId };
    await core.setKdriveFolder(await owner(), id, { operationId, expectedVersion }, { parentFolderId, name }, folder, () => ({ id }));
    return loadEntry(db, id);
  }));

  app.patch('/api/v1/plan/entries/:id', handle(async (request) => {
    const id = uuid((request.params as { id: string }).id, 'id');
    const body = (request.body ?? {}) as Record<string, unknown>;
    const operationId = uuid(body.operationId, 'operationId');
    const expectedVersion = body.expectedVersion;
    if (typeof expectedVersion !== 'number' || !Number.isInteger(expectedVersion) || expectedVersion < 1) {
      throw validationError('expectedVersion must be a positive integer', { field: 'expectedVersion' });
    }
    if (body.changes === null || typeof body.changes !== 'object') throw validationError('changes is required');
    const changes = { ...(body.changes as Record<string, unknown>) };
    for (const field of Object.keys(changes)) {
      if (!CHANGEABLE.includes(field)) throw validationError(`Field is not part of the plan: ${field}`, { field });
    }
    if (Object.hasOwn(changes, 'title')) changes.title = titleOf(changes.title);
    await core.patchReel(await owner(), id, { operationId, expectedVersion, changes });
    return loadEntry(db, id);
  }));
}
