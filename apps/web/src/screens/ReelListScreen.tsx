import { useEffect, useRef, useState } from 'react';
import type { KeyboardEvent as ReactKeyboardEvent, MouseEvent as ReactMouseEvent } from 'react';
import '../ui/tokens.css';
import type { ReelListItemView, ReelListScreenProps, ReelQuickActionsProps } from '../ui/screen-contracts.js';
import { Avatar, AttentionStrip, CoverIndicator, FloatingAddButton, PriorityGlyph, StatusBanner, StreamMarker } from '../ui/primitives.js';
import { StatusSelector } from '../ui/StatusSelector.js';
import { useRowGesture, prefersReducedMotion } from '../ui/gestures.js';
import { RadialQuickMenu, ReelQuickActionsSheet, UndoSnackbar, quickAdvanceLabel } from './ReelQuickActions.js';
import { BroadcastIcon, OverflowIcon } from '../ui/icons.js';
import { COPY } from '../ui/screen-contracts.js';
import { STATUS_LABELS } from '../ui/screen-contracts.js';
import styles from './ReelListScreen.module.css';
import quickStyles from './ReelQuickActions.module.css';

/** "Rolki" — frozen-visual-spec.md sec. 2. Controlled: all state and intents come from props. */
export function ReelListScreen(props: ReelListScreenProps & { onOpenMonitoring?: () => void }) {
  const { currentUser, statusTabs, selectedStatus, onSelectStatus, searchQuery, onChangeSearchQuery, attentionCount, onOpenAttention, loadState, items, selectedReelId, onOpenReel, onAddNew, onRetry, quickActions } = props;
  const [localQuery, setLocalQuery] = useState('');
  const query = searchQuery ?? localQuery;
  const updateQuery = onChangeSearchQuery ?? setLocalQuery;

  // "may be surfaced where operationally useful, especially Montaż/Gotowe" (sec. 2) —
  // a presentational choice, not a data decision, so it lives here rather than in props.
  const showFeedCover = selectedStatus === 'editing' || selectedStatus === 'ready';

  // Only one row's swipe reveal is open at a time; a new one opening closes the previous —
  // this is what LIST-01 means by closing revealed actions when opening another row.
  const [revealedId, setRevealedId] = useState<string | null>(null);
  const normalizedQuery = query.trim().toLocaleLowerCase('pl-PL');
  const visibleItems = items.filter((item) => item.title.toLocaleLowerCase('pl-PL').includes(normalizedQuery));
  // ARCHIVE-01: archived Reels sit in a collapsed `Archiwum` section below the active list.
  // A search opens it, so a match is never hidden behind the collapsed header.
  const activeItems = visibleItems.filter((item) => !item.archived);
  const archivedItems = visibleItems.filter((item) => item.archived);
  const [archiveOpen, setArchiveOpen] = useState(false);
  const archiveExpanded = archiveOpen || normalizedQuery.length > 0;
  const openItem = quickActions && quickActions.openReelId !== null
    ? items.find((item) => item.id === quickActions.openReelId) ?? null
    : null;

  const renderRow = (item: ReelListItemView) => (
    <ReelRow
      key={item.id}
      item={item}
      selected={item.id === selectedReelId}
      showFeedCover={showFeedCover}
      showStatus={selectedStatus === 'all'}
      onOpen={() => onOpenReel(item.id)}
      quickActions={quickActions}
      revealed={revealedId === item.id}
      onRevealChange={setRevealedId}
    />
  );

  return (
    <div className={styles.screen} data-embedded={props.embedded ? 'true' : undefined}>
      <header className={styles.header}>
        <h1 className={styles.title}>Rolki</h1>
        <span className={styles.headerLinks}>
          {props.onOpenPlan ? (
            <button type="button" className={styles.planLink} onClick={props.onOpenPlan}>Plan</button>
          ) : null}
          {props.onOpenStreams ? (
            <button type="button" className={styles.planLink} onClick={props.onOpenStreams}>Streamy</button>
          ) : null}
          {props.onOpenLive ? (
            <button type="button" className={styles.planLink} onClick={props.onOpenLive}>Na żywo</button>
          ) : null}
          {props.onOpenMonitoring ? (
            <button type="button" className={styles.planLink} onClick={props.onOpenMonitoring}>Monitoring</button>
          ) : null}
        </span>
        {/* Quiet secondary entry, per the frozen batch: never a sixth status tab. */}
        <button type="button" className={styles.headerMenu} onClick={props.onOpenDeleted} aria-label="Usunięte"><OverflowIcon /></button>
        <Avatar user={currentUser} size={32} />
        {props.onSignOut ? <button type="button" className={styles.signOutButton} onClick={props.onSignOut}>Wyloguj</button> : null}
      </header>

      <StatusSelector tabs={statusTabs} selected={selectedStatus} onSelect={onSelectStatus} />
      <input className={styles.search} type="search" aria-label="Szukaj rolki" placeholder="Szukaj rolki…" value={query} onChange={(event) => updateQuery(event.target.value)} />

      {typeof attentionCount === 'number' && attentionCount > 0 ? (
        <AttentionStrip count={attentionCount} onClick={onOpenAttention ?? (() => {})} />
      ) : null}

      {loadState === 'loading' ? (
        <div className={styles.emptyOrLoading}>
          <StatusBanner tone="loading" message="Wczytywanie…" />
        </div>
      ) : loadState === 'offline' ? (
        <div className={styles.emptyOrLoading}>
          <StatusBanner tone="offline" message="Brak sieci" actionLabel={onRetry ? 'Spróbuj ponownie' : undefined} onAction={onRetry} />
        </div>
      ) : loadState === 'error' ? (
        <div className={styles.emptyOrLoading}>
          <StatusBanner tone="error" message="Nie udało się wczytać" actionLabel={onRetry ? 'Spróbuj ponownie' : undefined} onAction={onRetry} />
        </div>
      ) : visibleItems.length === 0 ? (
        <div className={styles.emptyOrLoading}>
          <StatusBanner tone="empty" message={items.length ? 'Brak wyników wyszukiwania' : 'Brak rolek w tym widoku'} />
        </div>
      ) : (
        <>
          {activeItems.length > 0 ? (
            <ul className={styles.list} style={{ listStyle: 'none', margin: 0, padding: 0 }}>
              {activeItems.map(renderRow)}
            </ul>
          ) : null}
          {archivedItems.length > 0 ? (
            <section className={styles.archive} aria-label="Archiwum">
              <button
                type="button"
                className={styles.archiveToggle}
                aria-expanded={archiveExpanded}
                aria-controls="reel-archive-list"
                onClick={() => setArchiveOpen((open) => !open)}
              >
                <span className={styles.archiveChevron} data-open={archiveExpanded ? 'true' : undefined} aria-hidden>›</span>
                <span>Archiwum</span>
                <span className={styles.archiveCount}>{archivedItems.length}</span>
              </button>
              {archiveExpanded ? (
                <ul id="reel-archive-list" className={styles.list} style={{ listStyle: 'none', margin: 0, padding: 0 }}>
                  {archivedItems.map(renderRow)}
                </ul>
              ) : null}
            </section>
          ) : null}
        </>
      )}

      <FloatingAddButton onClick={onAddNew} label="Nowy pomysł" />

      {openItem && quickActions ? <ReelQuickActionsSheet item={openItem} quickActions={quickActions} /> : null}
      {openItem && quickActions ? <RadialQuickMenu item={openItem} quickActions={quickActions} /> : null}
      {quickActions?.undo ? <UndoSnackbar undo={quickActions.undo} /> : null}
    </div>
  );
}

function ReelRow({
  item, selected, showFeedCover, showStatus, onOpen, quickActions, revealed, onRevealChange,
}: {
  item: ReelListItemView;
  selected: boolean;
  showFeedCover: boolean;
  showStatus: boolean;
  onOpen: () => void;
  quickActions: ReelQuickActionsProps | undefined;
  revealed: boolean;
  onRevealChange: (id: string | null) => void;
}) {
  const isUrgent = item.priority === 'urgent';
  const gesturesEnabled = quickActions !== undefined;

  const { offset, close, handlers } = useRowGesture({
    disabled: !gesturesEnabled,
    // Touch: the radial menu at the finger. Mouse/pen, or a host without it: the full sheet.
    onLongPress: ({ x, y, pointerType }) => {
      if (pointerType === 'touch' && quickActions?.onOpenRadial) quickActions.onOpenRadial(item.id, { x, y });
      else quickActions?.onOpenSheet(item.id);
    },
    onSwipeOpen: () => onRevealChange(item.id),
  });

  // Another row committed its own swipe reveal (`revealed` went true→false for this one):
  // this row's reveal must close too, rather than being left visually open with nothing
  // behind it anymore. This must NOT fire on every nonzero `offset` — `revealed` only
  // becomes true on release (`onSwipeOpen`), so during an in-progress drag it stays false
  // the whole time; keying off `offset !== 0` directly closed the row mid-drag, on every
  // pointermove, before the swipe could ever be released and open.
  const wasRevealed = useRef(revealed);
  useEffect(() => {
    if (wasRevealed.current && !revealed) close();
    wasRevealed.current = revealed;
  }, [revealed, close]);

  const reduceMotion = prefersReducedMotion();
  const dragging = offset !== 0 && !revealed;

  const advance = quickAdvanceLabel(item.status);

  const onRowClick = () => {
    if (offset !== 0) { close(); onRevealChange(null); return; }
    onOpen();
  };

  const onContextMenu = (event: ReactMouseEvent) => {
    if (!gesturesEnabled) return;
    event.preventDefault();
    quickActions?.onOpenSheet(item.id);
  };

  const onKeyDown = (event: ReactKeyboardEvent) => {
    if (!gesturesEnabled) return;
    // Keyboard-operable, non-gesture route to every quick action (standard OS context-menu
    // key/chord) — required since long-press and swipe have no keyboard equivalent.
    if (event.key === 'ContextMenu' || (event.shiftKey && event.key === 'F10')) {
      event.preventDefault();
      quickActions?.onOpenSheet(item.id);
    }
  };

  return (
    <li className={styles.rowWrapper} data-has-more={gesturesEnabled ? 'true' : undefined}>
      <div className={quickStyles.revealTrack} data-active={offset !== 0 ? 'true' : undefined} aria-hidden={offset === 0}>
        <div className={quickStyles.revealRight}>
          {advance ? (
            <button
              type="button"
              className={quickStyles.revealButton}
              tabIndex={-1}
              onClick={() => { quickActions?.onQuickAdvanceStatus(item.id, advance.status); close(); onRevealChange(null); }}
            >
              {advance.label}
            </button>
          ) : (
            <button
              type="button"
              className={quickStyles.revealButton}
              tabIndex={-1}
              onClick={() => { quickActions?.onOpenStatus(item.id); close(); onRevealChange(null); }}
            >
              {COPY.changeStatus}
            </button>
          )}
        </div>
        <div className={quickStyles.revealLeft}>
          <button
            type="button"
            className={quickStyles.revealButton}
            tabIndex={-1}
            onClick={() => { quickActions?.onOpenSheet(item.id); close(); onRevealChange(null); }}
          >
            {COPY.moreActions}
          </button>
        </div>
      </div>

      <button
        type="button"
        className={selected ? `${styles.row} ${styles.rowSelected}` : styles.row}
        aria-current={selected ? 'true' : undefined}
        data-selected={selected ? 'true' : undefined}
        style={{
          transform: offset !== 0 ? `translateX(${offset}px)` : undefined,
          transition: dragging || reduceMotion ? 'none' : 'transform 160ms ease',
        }}
        onClick={onRowClick}
        onContextMenu={onContextMenu}
        onKeyDown={onKeyDown}
        {...handlers}
      >
        {/* Pilne keeps one rail and one word; the extra `!` glyph is dropped as redundant. */}
        {isUrgent ? <span className={styles.urgentRail} aria-hidden /> : null}
        <div className={styles.rowMain}>
          <div className={styles.titleLine}>
            {/* STREAM-01 (D1): before the title, paired with the "Stream" word in metaLine below. */}
            {item.format === 'stream' ? <BroadcastIcon size={14} aria-hidden="true" className={styles.streamGlyph} /> : null}
            {/* A derived label sits in the same slot at the same size — only quieter, so it
                does not read as a title someone wrote. Layout and row height are unchanged. */}
            <span className={item.titleIsDerived ? `${styles.rowTitle} ${styles.rowTitleDerived}` : styles.rowTitle}>
              {item.title}
            </span>
            {item.priority === 'evergreen' ? <PriorityGlyph priority={item.priority} /> : null}
          </div>
          <div className={styles.metaLine}>
            {/* D1: ranks directly after the title; it never yields to narrower widths. */}
            {item.format === 'stream' ? <span className={styles.metaItem}><StreamMarker /></span> : null}
            {item.sourceDomain ? <span className={styles.metaItem}>{item.sourceDomain}</span> : null}
            {showStatus ? <span className={item.status === 'ready' || item.status === 'published' ? `${styles.metaItem} ${styles.metaReady}` : styles.metaItem}>
              {item.status === 'ready' || item.status === 'published' ? `✓ ${STATUS_LABELS[item.status]}` : STATUS_LABELS[item.status]}
            </span> : null}
            {isUrgent ? (
              <span className={`${styles.metaItem} ${styles.metaUrgent}`}>Pilne</span>
            ) : item.elapsedLabel ? (
              <span className={styles.metaItem}>{item.elapsedLabel}</span>
            ) : null}
            {item.editor ? (
              <span className={styles.metaItem}>
                <Avatar user={item.editor} size={18} />
                <span className={styles.editorName}>{item.editor.name}</span>
              </span>
            ) : null}
            {item.verificationState ? (
              <span
                className={`${styles.metaItem} ${item.verificationState === 'verified' ? styles.metaVerified : item.verificationState === 'outdated' ? styles.metaOutdated : ''}`}
              >
                {item.verificationState === 'verified' ? '✓ Zweryfikowano' : item.verificationState === 'outdated' ? '◷ Sprawdź ponownie' : 'Nie sprawdzone'}
              </span>
            ) : null}
            {item.planLabel ? (
              <span className={`${styles.metaItem} ${styles.metaPlan}`}>{item.planLabel}</span>
            ) : null}
            {item.programmeState === 'matched' ? (
              <span className={`${styles.metaItem} ${styles.metaProgramme}`}>✓ Program</span>
            ) : null}
            {item.memeName ? (
              <span className={`${styles.metaItem} ${styles.metaMeme}`}>{item.memeName}</span>
            ) : null}
          </div>
        </div>
        {showFeedCover ? (
          <span className={styles.rowCover}>
            <CoverIndicator done={item.feedCoverDone} size={17} />
          </span>
        ) : null}
      </button>
      {/* UI-02: a quiet, always-visible route to the same quick actions; gestures stay shortcuts. */}
      {gesturesEnabled && offset === 0 ? (
        <button
          type="button"
          className={styles.rowMore}
          aria-label={`${COPY.quickActionsHeading}: ${item.title}`}
          aria-haspopup="dialog"
          onClick={() => quickActions?.onOpenSheet(item.id)}
        >
          <OverflowIcon />
        </button>
      ) : null}
    </li>
  );
}
