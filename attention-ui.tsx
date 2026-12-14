import { useCallback, useEffect, useMemo, useState, useSyncExternalStore } from 'react';
import {
  ThreadTitle,
  experimental_Icon as Icon,
  experimental_resolveThreadStatus as resolveStatus,
  experimental_useSidebarThreads as useSidebarThreads,
  useBbNavigate,
  useRealtime,
  useRpc,
  useSdk,
  useSidebarThreadDraftIds,
  useSidebarThreadRowStatuses,
  type ExperimentalSidebarFooterDisclosureProps,
  type PluginSidebarThread,
} from '@get-bb/plugin-sdk/app';
import type { rpcContract } from './server.ts';
import type { Space } from './model.ts';
import type { ThreadBinding } from './threads.ts';
import { attentionItems, formatRelativeTime, type Tones } from './sidebar.ts';
import { threadAttentionTone, type ThreadAttentionTone } from './thread-attention.ts';
import { hasRuntimeMember } from './runtime.ts';

export function useTones(threads: readonly PluginSidebarThread[], active?: string | null): Tones {
  const statuses = useSidebarThreadRowStatuses(), drafts = useSidebarThreadDraftIds();
  return useMemo(() => new Map(threads.map(thread => {
    const status = resolveStatus({
      thread, hiddenThreads: [], hasUnsubmittedDraft: drafts.has(thread.id),
      rowStatus: statuses.get(thread.id) ?? null,
    });
    return [thread.id, threadAttentionTone(thread.isUnread, status, thread.id === active, thread.hasPendingInteraction)];
  })), [threads, statuses, drafts, active]);
}

const labels: Record<ThreadAttentionTone, string> = { question: 'Ждут ответа', error: 'Ошибки', success: 'Завершены' };

type FooterSummary = { count: number; tone: ThreadAttentionTone | 'neutral' };
const EMPTY_SUMMARY: FooterSummary = { count: 0, tone: 'neutral' };
let footerSummary: FooterSummary = EMPTY_SUMMARY;
const summaryListeners = new Set<() => void>();

function setFooterSummary(next: FooterSummary) {
  if (footerSummary.count === next.count && footerSummary.tone === next.tone) return;
  footerSummary = next;
  for (const listener of summaryListeners) listener();
}

function subscribeFooterSummary(listener: () => void) {
  summaryListeners.add(listener);
  return () => { summaryListeners.delete(listener); };
}

function getFooterSummary(): FooterSummary {
  return footerSummary;
}

/** Keeps the sidebar footer bell badge synced with live threads across all views. */
export function AttentionFooterCounter() {
  const { threads } = useSidebarThreads();
  const tones = useTones(threads, null);
  const items = useMemo(() => attentionItems(threads, tones), [threads, tones]);
  const count = items.length;
  const tone: FooterSummary['tone'] = items[0]?.tone ?? 'neutral';
  useEffect(() => {
    setFooterSummary({ count, tone });
  }, [count, tone]);
  return null;
}

/** Live urgency-colored bell badge icon for BB's sidebar footer disclosure. */
export function AttentionBellIcon({ className }: { className?: string }) {
  const { count, tone } = useSyncExternalStore(subscribeFooterSummary, getFooterSummary, () => EMPTY_SUMMARY);
  return (
    <span className={`pst-footer-bell ${className ?? ''}`} aria-hidden="true">
      <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth={1.7} strokeLinecap="round" strokeLinejoin="round">
        <path d="M6 9.5a6 6 0 0 1 12 0c0 4.6 1.8 6.2 2.5 6.9H3.5c.7-.7 2.5-2.3 2.5-6.9z" />
        <path d="M10 19.6a2.2 2.2 0 0 0 4 0" />
      </svg>
      {count > 0 && <span className="pst-footer-bell-badge" data-tone={tone}>{count > 9 ? '9+' : count}</span>}
    </span>
  );
}

function closeMobileDrawer() {
  document.querySelector<HTMLElement>('[data-sidebar-mobile-backdrop][data-state="open"]')?.click();
}

function AttentionList({
  items,
  location,
  now,
  onSelect,
  onAcknowledge,
  busy,
  error,
}: {
  items: ReturnType<typeof attentionItems>;
  location: (t: PluginSidebarThread) => string;
  now: number;
  onSelect: (thread: PluginSidebarThread) => void;
  onAcknowledge: () => void;
  busy: boolean;
  error: string;
}) {
  const completed = items.filter(item => item.tone === 'success');
  const hasThreadTitle = hasRuntimeMember('ThreadTitle');
  return <div className="pst-inbox">
    {!items.length && <p>Всё просмотрено</p>}
    {items.map(({ thread, tone }, i) => <div key={thread.id}>
      {tone !== items[i - 1]?.tone && <h4 data-tone={tone}>{labels[tone]}</h4>}
      <button type="button" className="pst-source" onClick={() => onSelect(thread)}>
        <small>{[location(thread), formatRelativeTime(thread.latestAttentionAt || thread.updatedAt, now)].filter(Boolean).join(' · ')}</small>
        <span>{hasThreadTitle ? <ThreadTitle threadId={thread.id} /> : thread.displayTitle}</span>
      </button>
    </div>)}
    {!!completed.length && <button type="button" className="pst-more" disabled={busy} onClick={onAcknowledge}>Отметить завершённые прочитанными</button>}
    {error && <p role="alert">{error}</p>}
  </div>;
}

export function AttentionCenter({ threads, tones, location, onNavigate }: {
  threads: readonly PluginSidebarThread[]; tones: Tones;
  location: (t: PluginSidebarThread) => string; onNavigate: () => void;
}) {
  const sdk = useSdk(), navigate = useBbNavigate();
  const [open, setOpen] = useState(false), [busy, setBusy] = useState(false), [error, setError] = useState('');
  const [now, setNow] = useState(Date.now);
  useEffect(() => {
    if (!open) return;
    setNow(Date.now());
    const timer = setInterval(() => setNow(Date.now()), 60_000);
    return () => clearInterval(timer);
  }, [open]);
  const items = attentionItems(threads, tones);
  const completed = items.filter(item => item.tone === 'success');
  async function acknowledge() {
    setBusy(true); setError('');
    let failures = 0;
    for (const { thread } of completed) {
      try { await sdk.threads.markRead({ threadId: thread.id }); } catch { failures++; }
    }
    if (failures) setError('Не удалось отметить прочитанными: ' + failures);
    setBusy(false);
  }
  return <section className="pst-attention" onKeyDown={e => { if (e.key === 'Escape') setOpen(false); }}>
    <button type="button" className="pst-bell" aria-expanded={open} onClick={() => setOpen(!open)}>
      <Icon name="BellDot" /><span>Требуют внимания</span>
      <strong data-tone={items[0]?.tone}>{items.length}</strong>
      <Icon name={open ? 'ChevronUp' : 'ChevronDown'} />
    </button>
    {open && <AttentionList
      items={items}
      location={location}
      now={now}
      busy={busy}
      error={error}
      onAcknowledge={() => void acknowledge()}
      onSelect={thread => {
        if (thread.isUnread) void sdk.threads.markRead({ threadId: thread.id }).catch(() => undefined);
        navigate.toThread(thread.id); setOpen(false); onNavigate();
      }}
    />}
  </section>;
}

/** Persistent upward disclosure tray in BB's sidebar footer (BB 0.52+). */
export function AttentionFooterTray({ dismiss }: ExperimentalSidebarFooterDisclosureProps) {
  const { threads, projects } = useSidebarThreads();
  const rpc = useRpc<typeof rpcContract>(), sdk = useSdk(), navigate = useBbNavigate();
  const [spaces, setSpaces] = useState<Space[]>([]);
  const [bindings, setBindings] = useState<Record<string, ThreadBinding>>({});
  const [epoch, setEpoch] = useState(0);
  const [busy, setBusy] = useState(false), [error, setError] = useState('');
  const [now, setNow] = useState(Date.now);
  const refresh = useCallback(() => setEpoch(n => n + 1), []);
  useRealtime('spaces-changed', refresh);
  useRealtime('thread-bindings-changed', refresh);
  useEffect(() => {
    const timer = setInterval(() => setNow(Date.now()), 60_000);
    return () => clearInterval(timer);
  }, []);
  const tones = useTones(threads, null);
  const items = useMemo(() => attentionItems(threads, tones), [threads, tones]);
  const idKey = items.map(i => i.thread.id).sort().join('|');
  useEffect(() => {
    let cancelled = false;
    void (async () => {
      try {
        const [catalog, bindingResult] = await Promise.all([
          rpc.call('catalog'),
          idKey ? rpc.call('thread_bindings', { threadIds: idKey.split('|').slice(0, 200) }) : Promise.resolve({ bindings: [] }),
        ]);
        if (cancelled) return;
        setSpaces(catalog.spaces);
        setBindings(Object.fromEntries(bindingResult.bindings.map(b => [b.threadId, { spaceId: b.spaceId, scope: b.scope }])));
      } catch { /* Keep project names if RPC fails transiently. */ }
    })();
    return () => { cancelled = true; };
  }, [rpc, idKey, epoch]);
  const projectNames = useMemo(() => new Map(projects.map(p => [p.id, p.isPersonal ? 'Личные треды' : p.name])), [projects]);
  const spaceNames = useMemo(() => new Map(spaces.map(s => [s.id, s.name])), [spaces]);
  const location = useCallback((t: PluginSidebarThread) => {
    const binding = bindings[t.id];
    const space = binding?.spaceId && spaceNames.get(binding.spaceId);
    return [space, binding?.scope === 'space' ? 'Общие треды' : projectNames.get(t.projectId)].filter(Boolean).join(' / ');
  }, [bindings, spaceNames, projectNames]);
  const completed = items.filter(item => item.tone === 'success');
  async function acknowledge() {
    setBusy(true); setError('');
    let failures = 0;
    for (const { thread } of completed) {
      try { await sdk.threads.markRead({ threadId: thread.id }); } catch { failures++; }
    }
    if (failures) setError('Не удалось отметить прочитанными: ' + failures);
    setBusy(false);
  }
  return <div className="pst-attention pst-footer-tray">
    <div className="pst-footer-tray-head">
      <strong>Требуют внимания</strong>
      <span className="pst-count">{items.length}</span>
    </div>
    <AttentionList
      items={items}
      location={location}
      now={now}
      busy={busy}
      error={error}
      onAcknowledge={() => void acknowledge()}
      onSelect={thread => {
        if (thread.isUnread) void sdk.threads.markRead({ threadId: thread.id }).catch(() => undefined);
        navigate.toThread(thread.id);
        dismiss();
        closeMobileDrawer();
      }}
    />
  </div>;
}
