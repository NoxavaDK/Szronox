import assert from 'node:assert/strict';
import test from 'node:test';
import { ARCHIVE_CUTOFF, isArchivedReel } from '../reel-archive.ts';

test('a Reel created before the cutoff is archived', () => {
  assert.equal(isArchivedReel({ createdAt: '2026-11-01T10:00:00Z' }), true);
  assert.equal(isArchivedReel({ createdAt: '2026-12-09T11:15:59.999Z' }), true);
});

test('a Reel created at or after the cutoff stays active', () => {
  assert.equal(isArchivedReel({ createdAt: ARCHIVE_CUTOFF }), false);
  assert.equal(isArchivedReel({ createdAt: '2026-12-10T08:00:00+01:00' }), false);
});

test('an unparseable creation time never hides a Reel in the archive', () => {
  assert.equal(isArchivedReel({ createdAt: '' }), false);
  assert.equal(isArchivedReel({ createdAt: 'not a date' }), false);
});
