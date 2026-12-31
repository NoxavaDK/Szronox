import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import test from 'node:test';

import { PGlite } from '@electric-sql/pglite';

import { buildApp } from './app.js';
import { sessionHarness } from './auth/test-support.js';
import { memoryStorageAdapter } from './core/storage.js';
import { pgliteDatabase } from './db/client.js';
import type { KdriveClient } from './kdrive/client.js';
import { migrate, seedUsers } from './db/migrate.js';
import { createAccessKey, revokeAccessKey } from './live/key-admin.js';
import { runAccessKeyCommand } from './runtime/access-key-cli.js';

const NOXAVA = { id: '11111111-1111-4111-8111-111111111111', name: 'NOXAVA' as const };
const SZRON = { id: '22222222-2222-4222-8222-222222222222', name: 'SZRON' as const };
const ENTRIES = '/api/v1/plan/entries';

const DRIVE = { driveId: '100', rootFolderId: '200', token: 'test-token' };

/** Two kDrive folders under the films folder "7"; nothing is created or changed. */
const films: KdriveClient = {
  getFolder: async () => { throw new Error('not used'); },
  createFolder: async () => { throw new Error('the plan never creates a folder'); },
  listChildren: async (parent) => (parent === '7' ? [
    { id: '71', name: '2026-12-31 Film o AI', parentId: '7', type: 'dir', status: 'ok' },
    { id: '72', name: '2026-12-31 W koszu', parentId: '7', type: 'dir', status: 'trashed' },
    { id: '73', name: '2026-12-31 Film o AI, wersja 2', parentId: '7', type: 'dir', status: 'ok' },
    { id: '8', name: '2026', parentId: '7', type: 'dir', status: 'ok' },
  ] : parent === '8' ? [{ id: '81', name: 'Stary układ', parentId: '8', type: 'dir', status: 'ok' }] : []),
};

async function fixture(kdrive = true) {
  const db = pgliteDatabase(await PGlite.create());
  await migrate(db);
  await seedUsers(db, [NOXAVA, SZRON]);
  const harness = sessionHarness(db);
  const app = buildApp({
    auth: { service: harness.service },
    core: {
      db, storage: memoryStorageAdapter(), authenticate: harness.authenticate,
      allowlist: [{ ...NOXAVA, avatarUrl: null }, { ...SZRON, avatarUrl: null }],
      aiAutoDraft: { enabled: true, dailyLimit: 50 },
      kdrive: kdrive ? DRIVE : null,
    },
    planKdriveClient: films,
  });
  await app.ready();
  const { id: keyId, secret } = await createAccessKey(db, 'Varian', 'plan');
  const headers = { authorization: `Bearer ${secret}` };
  const session = await harness.issue(SZRON.id);
  const call = (method: 'GET' | 'POST' | 'PATCH' | 'PUT', url: string, payload?: Record<string, unknown>) =>
    app.inject({ method, url, headers, ...(payload ? { payload } : {}) });
  const asSzron = (method: 'GET' | 'POST' | 'PATCH' | 'DELETE', url: string, payload?: Record<string, unknown>) =>
    app.inject({ method, url, headers: harness.headers(session, method), ...(payload ? { payload } : {}) });
  const add = async (over: Record<string, unknown> = {}) => {
    const reply = await call('POST', ENTRIES, { operationId: randomUUID(), reelId: randomUUID(), title: 'Film o AI', ...over });
    assert.equal(reply.statusCode, 201, reply.body);
    return reply.json();
  };
  const patch = (id: string, expectedVersion: number, changes: Record<string, unknown>) =>
    call('PATCH', `${ENTRIES}/${id}`, { operationId: randomUUID(), expectedVersion, changes });
  return { db, app, keyId, headers, call, asSzron, add, patch, close: async () => { await app.close(); await db.close(); } };
}

test('the key and the app share one plan', async () => {
  const f = await fixture();
  try {
    const added = await f.add();
    assert.deepEqual(added, { id: added.id, title: 'Film o AI', label: 'Film o AI', format: 'reel', status: 'idea',
      plannedPublicationDate: null, plannedPublicationSlot: null, version: 1 });
    // A dated idea becomes "to record", exactly as in the app.
    const planned = await f.patch(added.id, 1, { plannedPublicationDate: '2027-01-08', plannedPublicationSlot: 'evening' });
    assert.equal(planned.statusCode, 200, planned.body);
    assert.equal(planned.json().status, 'to_record');

    const seen = (await f.asSzron('GET', `/api/v1/reels/${added.id}`)).json();
    assert.equal(seen.plannedPublicationDate, '2027-01-08');
    assert.equal(seen.plannedPublicationSlot, 'evening');
    const moved = await f.asSzron('PATCH', `/api/v1/reels/${added.id}`,
      { operationId: randomUUID(), expectedVersion: seen.version, changes: { plannedPublicationDate: '2027-01-09' } });
    assert.equal(moved.statusCode, 200, moved.body);
    const items = (await f.call('GET', ENTRIES)).json().items;
    assert.equal(items.length, 1);
    assert.equal(items[0].plannedPublicationDate, '2027-01-09');

    // Varian's older version loses instead of overwriting Szron's change.
    assert.equal((await f.patch(added.id, planned.json().version, { plannedPublicationDate: null })).statusCode, 409);
    const runs = await f.db.query<{ n: number }>('select count(*)::int as n from app.ai_runs');
    assert.equal(runs.rows[0].n, 0);
  } finally { await f.close(); }
});

test('a retried add is one entry; a stream keeps its format', async () => {
  const f = await fixture();
  try {
    const body = { operationId: randomUUID(), reelId: randomUUID(), title: 'Podsumowanie', format: 'stream' };
    const first = await f.call('POST', ENTRIES, body);
    const second = await f.call('POST', ENTRIES, body);
    assert.deepEqual(second.json(), first.json());
    assert.equal(first.json().format, 'stream');
    assert.equal((await f.call('GET', ENTRIES)).json().items.length, 1);
  } finally { await f.close(); }
});

test('only plan fields can be changed, and publishing still needs the cover', async () => {
  const f = await fixture();
  try {
    const { id } = await f.add();
    for (const changes of [{ script: 'x' }, { inputNote: 'x' }, { publicationDescription: 'x' }, { feedCoverDone: true },
      { editorId: SZRON.id }, { title: ' ' }, { title: 'x'.repeat(301) }, { plannedPublicationDate: '2027-02-30' }, {}]) {
      assert.equal((await f.patch(id, 1, changes)).statusCode, 422, JSON.stringify(changes));
    }
    const publish = await f.patch(id, 1, { status: 'published' });
    assert.equal(publish.statusCode, 422);
    assert.equal(publish.json().error.code, 'FEED_COVER_REQUIRED');
    assert.equal((await f.patch(randomUUID(), 1, { title: 'x' })).statusCode, 404);
    assert.equal((await f.app.inject({ method: 'DELETE', url: `${ENTRIES}/${id}`, headers: f.headers })).statusCode, 404);
  } finally { await f.close(); }
});

test('the list shows no script or notes, and leaves out archived, deleted and long published entries', async () => {
  const f = await fixture();
  try {
    const row = async (title: string, set: string) => {
      const { id } = await f.add({ title });
      await f.db.query(`update app.reels set ${set} where id = $1`, [id]);
    };
    await row('szkic', `script = 'TAJNE', input_note = 'TAJNE', editing_notes = 'TAJNE'`);
    await row('stary pomysł', `created_at = '2026-11-01'`);
    await row('stary z datą', `created_at = '2026-11-01', planned_publication_date = '2026-11-20'`);
    await row('usunięty', 'deleted_at = now()');
    await row('dawno', `status = 'published', planned_publication_date = '2020-01-01'`);
    await row('bez daty, wyszedł', `status = 'published'`);
    const reply = await f.call('GET', ENTRIES);
    assert.deepEqual(reply.json().items.map((item: { label: string }) => item.label).sort(), ['stary z datą', 'szkic']);
    assert.ok(!reply.body.includes('TAJNE'));
    assert.equal(reply.headers['cache-control'], 'no-store');
  } finally { await f.close(); }
});

test('an untitled capture gets a label, not an invented title', async () => {
  const f = await fixture();
  try {
    const { id } = await f.add();
    await f.db.query(`update app.reels set title = '', original_input = '{"text":"Tekst z telefonu","images":[]}' where id = $1`, [id]);
    const [item] = (await f.call('GET', ENTRIES)).json().items;
    assert.deepEqual([item.title, item.label], ['', 'Tekst z telefonu']);
  } finally { await f.close(); }
});

test('the key opens nothing else, and nothing else opens the plan', async () => {
  const f = await fixture();
  try {
    const { id } = await f.add();
    for (const url of ['/api/v1/me', '/api/v1/reels', `/api/v1/reels/${id}`, '/api/v1/stream-plans', '/api/v1/live/feed',
      '/api/v1/monitor/posts', '/api/v1/monitor/collect/sources', '/api/v1/memes', `/api/v1/reels/${id}/kdrive-folder`]) {
      assert.equal((await f.call('GET', url)).statusCode, 401, url);
    }
    assert.equal((await f.call('PATCH', `/api/v1/reels/${id}`, { operationId: randomUUID(), expectedVersion: 1, changes: { title: 'x' } })).statusCode, 401);
    assert.equal((await f.app.inject({ method: 'GET', url: ENTRIES })).statusCode, 401);
    assert.equal((await f.asSzron('GET', ENTRIES)).statusCode, 401);
    assert.equal((await f.app.inject({ method: 'GET', url: ENTRIES, headers: { ...f.headers, origin: 'https://x.pl' } })).statusCode, 401);
    const { secret } = await createAccessKey(f.db, 'Stream PC', 'live_feed');
    assert.equal((await f.app.inject({ method: 'GET', url: ENTRIES, headers: { authorization: `Bearer ${secret}` } })).statusCode, 401);
    await revokeAccessKey(f.db, f.keyId);
    assert.equal((await f.call('GET', ENTRIES)).statusCode, 401);
    assert.match(await runAccessKeyCommand(f.db, ['create', 'Varian', '--scope', 'plan']), /^created plan key/);
  } finally { await f.close(); }
});

test('a film folder is linked to its entry by name', async () => {
  const f = await fixture();
  try {
    const added = await f.add();
    const link = (name: string, expectedVersion: number, operationId: string = randomUUID()) =>
      f.call('PUT', `${ENTRIES}/${added.id}/kdrive-folder`, { operationId, expectedVersion, parentFolderId: '7', name });

    assert.equal((await link('2026-12-31 Nie ma', added.version)).statusCode, 422);
    assert.equal((await link('2026-12-31 W koszu', added.version)).statusCode, 422);
    const operationId = randomUUID();
    const linked = await link('2026-12-31 Film o AI', added.version, operationId);
    assert.equal(linked.statusCode, 200, linked.body);
    assert.equal(linked.json().version, added.version + 1);
    assert.equal((await link('2026-12-31 Film o AI', added.version, operationId)).statusCode, 200);
    assert.equal((await link('2026-12-31 Film o AI, wersja 2', added.version)).statusCode, 409);

    const seen = (await f.asSzron('GET', `/api/v1/reels/${added.id}`)).json();
    assert.deepEqual(seen.kdriveFolder, { driveId: '100', folderId: '71' });
    assert.equal(seen.version, added.version + 1);

    // A newer version of the film replaces its folder; the same one again changes nothing.
    assert.equal((await link('2026-12-31 Film o AI', seen.version)).json().version, seen.version);
    assert.equal((await link('2026-12-31 Film o AI, wersja 2', seen.version)).json().version, seen.version + 1);
    // A folder that is not beside the new one was chosen by a person and stays.
    assert.equal((await link('2026/Stary układ', seen.version + 1)).json().version, seen.version + 1);
    assert.equal((await f.asSzron('GET', `/api/v1/reels/${added.id}`)).json().kdriveFolder.folderId, '73');
  } finally { await f.close(); }
});

test('without kDrive on the website nothing is linked', async () => {
  const f = await fixture(false);
  try {
    const added = await f.add();
    const reply = await f.call('PUT', `${ENTRIES}/${added.id}/kdrive-folder`,
      { operationId: randomUUID(), expectedVersion: added.version, parentFolderId: '7', name: 'x' });
    assert.equal(reply.statusCode, 503, reply.body);
  } finally { await f.close(); }
});
