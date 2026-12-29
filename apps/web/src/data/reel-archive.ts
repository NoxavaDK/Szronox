/**
 * ARCHIVE-01: Kuba asked (2026-12-09) for every Reel idea that existed at that moment to be
 * moved into an `Archiwum` section on the main list, collapsed by default and openable.
 *
 * This is deliberately a presentation rule, not a data change: a Reel created before the
 * cutoff is shown in the archive section, everything newer is shown normally. No column,
 * contract, status or migration is added, so it is compatible with the frozen T00 contracts
 * and the planned unification; a per-Reel archive flag can replace it later.
 */
export const ARCHIVE_CUTOFF = '2026-12-09T11:16:00Z';

const cutoffMs = Date.parse(ARCHIVE_CUTOFF);

/** True when the Reel was created before the archive cutoff. Unparseable dates stay active. */
export function isArchivedReel(reel: { createdAt: string }): boolean {
  const created = Date.parse(reel.createdAt);
  return Number.isFinite(created) && created < cutoffMs;
}
