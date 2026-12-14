import { useContext, useCallback, useEffect, useMemo, useRef, useState, type ReactNode } from 'react';
import { gitRepository, type Repository } from './repository.ts';
import { RepositoryIcon } from './repository-icon.tsx';
import {
  useRpc, useRealtime, useSdk, useBbNavigate, ThreadTitle,
  experimental_useSidebarThreads as useSidebarThreads,
  experimental_ThreadActionsContextMenu as ThreadContextMenu,
  experimental_ThreadActionsMenu as ThreadMenu,
  experimental_ThreadStatusGlyph as StatusGlyph,
  experimental_ThreadRowMetadata as ThreadRowMetadata,
  experimental_resolveThreadStatus as resolveStatus,
  experimental_Icon as Icon,
  experimental_ProviderIcon as ProviderIcon,
  experimental_usePluginId,
  experimental_useProviders as useProviders,
  experimental_useThreadActions as useThreadActions,
  experimental_useRpcKeyedQuery as useRpcKeyedQuery,
  experimental_useSidebarThreadSplit as useSidebarThreadSplit,
  useSidebarThreadDraftIds,
  useSidebarThreadRowStatus,
  useSidebarThreadShortcut,
  type PluginSidebarSplitPane,
  type PluginSidebarThread, type PluginThreadListProps,
} from '@get-bb/plugin-sdk/app';
import type { rpcContract } from './server';
import type { Space } from './model';
import { notificationLevel } from './profiles.ts';
import { hasRuntimeMember } from './runtime.ts';
import { RowContext, useSelection, type DropTarget } from './selection-ui.tsx';
import { flattenThreads, groupThreads, type ThreadBinding, type ThreadNode } from './threads.ts';
import './thread-list.css';
import { githubPrStatus, githubPullRequestUrl } from './github.ts';
import { AttentionCenter, useTones } from './attention-ui.tsx';
import { machineGroups, attentionCount, quietProject, unreadToMarkRead, visibleRoots, type Row } from './sidebar.ts';
import { threadFamilyAttention, type ThreadAttention } from './thread-attention.ts';
import { ProjectTransferDialog, type ProjectTransferSelection } from './thread-transfer-ui.tsx';
import { ProjectActions } from './project-actions-ui.tsx';

const activeOnly = { experimental_lifecycles: ['active'] as const };
const allLifecycles = { experimental_lifecycles: ['active', 'archived'] as const };

function SplitMiniMap({ panes }: { panes: readonly PluginSidebarSplitPane[] }) {
  if (panes.length <= 1) return null;
  return (
    <span className="pst-split-minimap" role="img" aria-label="Открыто в разделённом окне" title="Открыто в разделённом окне">
      <svg viewBox="0 0 18 12" width="18" height="12" aria-hidden="true">
        {panes.map(pane => (
          <rect
            key={pane.paneId}
            x={pane.rect.x * 16 + 1}
            y={pane.rect.y * 10 + 1}
            width={Math.max(2, pane.rect.width * 16 - 1)}
            height={Math.max(2, pane.rect.height * 10 - 1)}
            rx={1}
            className={'pst-split-pane' + (pane.isMe ? ' pst-split-pane-me' : '') + (pane.isFocused ? ' pst-split-pane-focused' : '')}
          />
        ))}
      </svg>
    </span>
  );
}

function PullRequestLink({ thread }: { thread: PluginSidebarThread }) {
  const navigate = useBbNavigate();
  const environmentId = thread.environment?.id;
  const { data } = useRpcKeyedQuery({ pluginId: 'bb--github-pr-status', contract: githubPrStatus, method: 'pullRequests', keys: environmentId ? [environmentId] : [], enabled: !!environmentId });
  const row = environmentId ? data?.[environmentId] : undefined;
  const pr = row?.outcome === 'available' ? row.pullRequest : null;
  const url = pr ? githubPullRequestUrl(pr.url) : null;
  return pr && url ? <a className="pst-pr-link" href={url} target="_blank" rel="noopener noreferrer" title={`PR #${pr.number}: ${pr.title}`} aria-label={`Открыть PR #${pr.number} на GitHub`} onClick={event => { event.stopPropagation(); if (!event.ctrlKey && !event.metaKey && !event.shiftKey && event.button === 0 && navigate.openUrl(url)) event.preventDefault(); }}><Icon name="Github" /></a> : null;
}

export function useGroupedThreads(spaces: readonly Space[], includeArchived = false, query = '', separatePinned = true) {
  const state = useSidebarThreads(includeArchived ? allLifecycles : activeOnly);
  const rpc = useRpc<typeof rpcContract>(), sdk = useSdk();
  const [epoch, setEpoch] = useState(0);
  const [loaded, setLoaded] = useState<{ key: string; bindings: Record<string, ThreadBinding> } | null>(null);
  const [error, setError] = useState('');
  const retry = useCallback(() => setEpoch(e => e + 1), []);
  const key = state.threads.filter(t => !t.isHidden).map(t => t.id).sort().join('|');
  useRealtime('thread-bindings-changed', retry);
  useEffect(() => sdk.subscribe({ event: 'realtime:connection', callback: event => { if (event.reconnected) retry(); } }), [sdk, retry]);
  useEffect(() => {
    if (state.status !== 'ready') return;
    let cancelled = false;
    async function load() {
      try {
        const ids = key ? key.split('|') : [];
        const bindings: Record<string, ThreadBinding> = {};
        // Read only the live sidebar's IDs, in bounded batches. Never download chat histories.
        for (let offset = 0; offset < ids.length; offset += 200) {
          if (cancelled) return;
          const result = await rpc.call('thread_bindings', { threadIds: ids.slice(offset, offset + 200) });
          for (const row of result.bindings) bindings[row.threadId] = { spaceId: row.spaceId, scope: row.scope };
        }
        if (!cancelled) { setLoaded({ key, bindings }); setError(''); }
      } catch (cause) { if (!cancelled) setError(cause instanceof Error ? cause.message : String(cause)); }
    }
    void load();
    return () => { cancelled = true; };
  }, [state.status, key, epoch, rpc]);
  const ready = state.status === 'ready' && loaded !== null;
  const grouped = useMemo(() => groupThreads(state.threads, spaces, loaded?.bindings ?? {}, { includeArchived, query, separatePinned }), [state.threads, spaces, loaded, includeArchived, query, separatePinned]);
  return { state, grouped, ready, error, retry, bindings: loaded?.bindings };
}

function ThreadRow({ node, activeThreadId, onNavigate, attention, query }: { query: string; node: ThreadNode<PluginSidebarThread>; activeThreadId?: string | null; onNavigate?: () => void; attention: ReadonlyMap<string, ThreadAttention> }) {
  const navigate = useBbNavigate(), sdk = useSdk();
  const [expanded, setExpanded] = useState(false);
  const [editing, setEditing] = useState(false);
  const [draftTitle, setDraftTitle] = useState('');
  const [savingRename, setSavingRename] = useState(false);
  const renameInputRef = useRef<HTMLInputElement>(null);
  const renameCancelledRef = useRef(false);
  const renamePendingRef = useRef(false);
  const thread = node.thread;
  const selection = useContext(RowContext);
  const picked = Boolean(selection?.ids.includes(thread.id));
  const isBulk = Boolean(picked && selection && selection.ids.length >= 2);
  const bulkIds = useMemo(() => (isBulk && selection ? selection.ids : undefined), [isBulk, selection]);
  const bulkRefs = useMemo(() => (bulkIds ? bulkIds.map(id => ({ id })) : undefined), [bulkIds]);
  const split = hasRuntimeMember('experimental_useSidebarThreadSplit')
    ? useSidebarThreadSplit(thread.id, bulkIds ? { dragThreadIds: bulkIds } : undefined)
    : null;
  const location = selection?.location?.(thread);
  const { providers } = useProviders();
  const provider = providers.find(value => value.id === thread.providerId) ?? { id: thread.providerId };
  const draftIds = useSidebarThreadDraftIds();
  const rowStatus = useSidebarThreadRowStatus(thread.id);
  const shortcut = useSidebarThreadShortcut(thread.id);
  const quickAction = useThreadActions(thread, { keys: ['bb--core/archive'] })[0]?.action;
  const hidden = expanded ? [] : flattenThreads(node.children);
  const reveal = useMemo(() => flattenThreads(node.children).some(t => query ? t.displayTitle.toLocaleLowerCase().includes(query) : t.id === activeThreadId)
    ? query || activeThreadId : null, [node, query, activeThreadId]);
  useEffect(() => { if (reveal) setExpanded(true); }, [reveal]);
  useEffect(() => {
    if (editing) {
      renameInputRef.current?.focus();
      renameInputRef.current?.select();
    }
  }, [editing]);
  const beginRename = useCallback(() => {
    renameCancelledRef.current = false;
    setDraftTitle(thread.title || thread.titleFallback || '');
    setEditing(true);
  }, [thread.title, thread.titleFallback]);
  const saveRename = useCallback(async () => {
    if (renameCancelledRef.current || renamePendingRef.current) return;
    const title = draftTitle.trim();
    if (!title || title === thread.title) { setEditing(false); return; }
    renamePendingRef.current = true;
    setSavingRename(true);
    try {
      await sdk.threads.update({ threadId: thread.id, title });
      setEditing(false);
    } catch {
      renameInputRef.current?.focus();
    } finally {
      renamePendingRef.current = false;
      setSavingRename(false);
    }
  }, [draftTitle, sdk, thread.id, thread.title]);
  const hasUnsubmittedDraft = draftIds.has(thread.id) || hidden.some(child => draftIds.has(child.id));
  const status = resolveStatus({ thread, hiddenThreads: hidden, hasUnsubmittedDraft, rowStatus });
  const threadAttention = attention.get(thread.id);
  return <div className="pst-family">
    <ThreadContextMenu
      thread={thread}
      experimental_bulkThreads={bulkRefs}
      dragging={selection?.isDragging}
      disabled={editing}
      requestRename={beginRename}
      onEscapeKeyDown={() => selection?.reset()}
      onCloseAutoFocus={event => {
        if (editing) { event.preventDefault(); renameInputRef.current?.focus(); }
      }}
    >
      <div
        data-pst-id={thread.id}
        data-picked={picked || undefined}
        aria-selected={picked || undefined}
        data-unread-tone={threadAttention?.tone ?? undefined}
        data-attention-source={threadAttention?.fromDescendant ? 'descendant' : undefined}
        className={'pst-row' + (thread.id === activeThreadId ? ' pst-active' : '')}
        onPointerDown={event => {
          if (editing) return;
          split?.splitProps.onPointerDown?.(event);
          selection?.onRowPointerDown(thread.id, event);
        }}
      >
        {selection?.selecting && <input type="checkbox" checked={picked} aria-label={'Выбрать ' + thread.displayTitle} onChange={() => selection.select(thread.id, false)} />}
        <span className="pst-leading">
          <ProviderIcon providerKind="agent" provider={provider} className="pst-provider" />
          {node.children.length > 0 && <button type="button" className="pst-expand" title={expanded ? 'Свернуть дочерние треды' : 'Развернуть дочерние треды'} aria-label={expanded ? 'Свернуть дочерние треды' : 'Развернуть дочерние треды'} aria-expanded={expanded} onClick={() => setExpanded(!expanded)}><Icon name="ChevronRight" className={expanded ? 'pst-chevron pst-rotated' : 'pst-chevron'} /></button>}
        </span>
        {editing ? (
          <input
            ref={renameInputRef}
            className="pst-inline-rename"
            aria-label="Переименовать тред"
            value={draftTitle}
            disabled={savingRename}
            onChange={e => setDraftTitle(e.target.value)}
            onBlur={() => void saveRename()}
            onKeyDown={e => {
              if (e.key === 'Enter') { e.preventDefault(); void saveRename(); }
              if (e.key === 'Escape') { e.preventDefault(); e.stopPropagation(); renameCancelledRef.current = true; setEditing(false); }
            }}
          />
        ) : (
          <a
            draggable={false}
            href={thread.href}
            title={thread.displayTitle}
            data-sidebar-thread-shortcut-target=""
            data-sidebar-thread-id={thread.id}
            aria-keyshortcuts={shortcut?.ariaKeyshortcuts}
            aria-current={thread.id === activeThreadId ? 'page' : undefined}
            onClick={event => {
              if (event.button !== 0 || event.altKey) return;
              event.preventDefault();
              if (selection?.shouldSuppressClick()) return;
              const mod = event.ctrlKey || event.metaKey;
              if (selection && event.shiftKey) {
                selection.select(thread.id, !mod);
                return;
              }
              if (selection?.selecting && !mod) {
                selection.select(thread.id, false);
                return;
              }
              // Persist acknowledgement even when the target pane is not focused yet.
              if (thread.isUnread) void sdk.threads.markRead({ threadId: thread.id }).catch(() => undefined);
              navigate.toThread(thread.id, { split: mod }); onNavigate?.();
            }}
          >
            <span
              className="pst-thread-title"
              onDoubleClick={event => {
                event.preventDefault();
                event.stopPropagation();
                beginRename();
              }}
            >
              <ThreadTitle threadId={thread.id} />
            </span>
            {location && <small className="pst-location">{location}</small>}
            <span className="pst-row-metadata"><ThreadRowMetadata thread={thread} /></span>
          </a>
        )}
        <span className="pst-trailing">
          <PullRequestLink thread={thread} />
          {split?.layout && <SplitMiniMap panes={split.layout.panes} />}
          {shortcut && <kbd className="pst-shortcut" aria-hidden="true">{shortcut.label}</kbd>}
          <span className="pst-indicators">
            <span className="pst-status" title={status.label ?? undefined}>
              {node.children.length > 0 && !expanded && <small>{node.children.length}</small>}
              <StatusGlyph indicator={status.indicator} archived={thread.isArchived} rowStatus={status.rowStatus} />
            </span>
            <span className="pst-row-actions">
              {quickAction && <button type="button" className="pst-quick-action" title={quickAction.label} aria-label={quickAction.label} disabled={quickAction.disabled} onClick={() => void quickAction.run()}><Icon name={quickAction.icon} /></button>}
              <ThreadMenu
                thread={thread}
                requestRename={beginRename}
                onCloseAutoFocus={event => {
                  if (editing) { event.preventDefault(); renameInputRef.current?.focus(); }
                }}
                trigger={props => <button {...props} className={[props.className, 'pst-menu'].filter(Boolean).join(' ')} title={`Действия: ${thread.displayTitle}`} aria-label={`Действия: ${thread.displayTitle}`}><Icon name="MoreHorizontal" /></button>}
              />
            </span>
          </span>
        </span>
      </div>
    </ThreadContextMenu>
    {expanded && <div className="pst-children">{node.children.map(child => <ThreadRow key={child.thread.id} node={child} activeThreadId={activeThreadId} onNavigate={onNavigate} attention={attention} query={query} />)}</div>}
  </div>;
}

export function ThreadRows({ nodes, activeThreadId, onNavigate, initialLimit = 12, query = '' }: { query?: string; nodes: ThreadNode<PluginSidebarThread>[]; activeThreadId?: string | null; onNavigate?: () => void; initialLimit?: number }) {
  const [limit, setLimit] = useState(initialLimit);
  const all = useMemo(() => flattenThreads(nodes), [nodes]);
  const tones = useTones(all, activeThreadId);
  const attention = useMemo(() => threadFamilyAttention(nodes, t => tones.get(t.id) ?? null), [nodes, tones]);
  const shown = query.trim() ? nodes : visibleRoots(nodes, limit, activeThreadId, tones);
  const rest = nodes.length - shown.length;
  return <div className="pst-rows">
    {shown.map(node => <ThreadRow key={node.thread.id} node={node} activeThreadId={activeThreadId} onNavigate={onNavigate} attention={attention} query={query.trim().toLocaleLowerCase()} />)}
    {rest > 0 && <button type="button" className="pst-more" onClick={() => setLimit(limit + initialLimit)}>Показать ещё ({rest})</button>}
  </div>;
}

function Group({ id, target, title, count, alerts, reveal, muted, unreadThreads, children, open = true, icon, onNew, onSettings, repository, project, onTransfer }: {
  id: string; target?: DropTarget; title: string; count?: number; alerts?: number; reveal?: string | null;
  muted?: boolean; unreadThreads?: readonly PluginSidebarThread[];
  children: ReactNode; open?: boolean; icon?: string; onNew?: () => void; onSettings?: () => void;
  repository?: Repository | null; project?: { id: string; name: string }; onTransfer?: () => void;
}) {
  const navigate = useBbNavigate(), sdk = useSdk(), pluginId = experimental_usePluginId();
  const selection = useContext(RowContext);
  const [markingRead, setMarkingRead] = useState(false);
  const dropKey = target ? `group:${id}` : undefined;
  const registerDrop = selection?.registerDropTarget;
  const targetKind = target?.kind;
  const targetSpaceId = target?.kind === 'space' ? target.spaceId : undefined;
  const targetProjectId = target?.kind === 'space' ? target.projectId : undefined;
  const targetScope = target?.kind === 'space' ? target.scope : undefined;
  const targetLabel = target?.label;
  useEffect(() => {
    if (!dropKey || !targetKind || !targetLabel || !registerDrop) return;
    const entry: DropTarget = targetKind === 'outside'
      ? { kind: 'outside', label: targetLabel }
      : { kind: 'space', spaceId: targetSpaceId!, projectId: targetProjectId, scope: targetScope!, label: targetLabel };
    registerDrop(dropKey, entry);
    return () => registerDrop(dropKey, null);
  }, [dropKey, targetKind, targetSpaceId, targetProjectId, targetScope, targetLabel, registerDrop]);
  const isDropActive = Boolean(dropKey && selection?.activeDropKey === dropKey);
  const dropState = isDropActive ? (selection?.activeDropAccepted ? 'accept' : 'reject') : undefined;
  const storageKey = `${pluginId}.group.${id}`;
  const [expanded, setExpanded] = useState(() => { try { const value = localStorage.getItem(storageKey) ?? localStorage.getItem('project-spaces.group.' + id); return value === null ? open : value === 'open'; } catch { return open; } });
  useEffect(() => { if (reveal) setExpanded(true); }, [reveal]);
  const toggle = () => { setExpanded(prev => { const next = !prev; try { localStorage.setItem(storageKey, next ? 'open' : 'closed'); } catch {/* Storage may be unavailable in an embedded client. */ } return next; }); };
  const markAllRead = async () => {
    if (markingRead || !unreadThreads?.length) return;
    setMarkingRead(true);
    try {
      await Promise.allSettled(unreadThreads.map(t => sdk.threads.markRead({ threadId: t.id })));
    } finally {
      setMarkingRead(false);
    }
  };
  return <section className={'pst-group' + (icon ? ' pst-project-group' : '')}>
    <div className="pst-heading" data-pst-drop-key={dropKey} data-drop={dropState}>
      <button type="button" className="pst-group-toggle" onClick={toggle} aria-expanded={expanded} title={title}>
        {icon && <Icon name={icon} fallback="Folder" className="pst-group-icon" />}<span>{title}</span>
        {muted && <span className="pst-muted-badge" title="Уведомления отключены" aria-label="Уведомления отключены"><Icon name="push-notifications/off" fallback="BellOff" /></span>}
        <Icon name="ChevronRight" className={expanded ? 'pst-chevron pst-rotated' : 'pst-chevron'} />
      </button>
      {!!alerts && !expanded && <small className="pst-alert-count" title="Требуют внимания">{alerts}</small>}
      {count !== undefined && count > 0 && <small className="pst-count">{count}</small>}
      <span className="pst-heading-actions">
        {!!unreadThreads?.length && <button type="button" disabled={markingRead} onClick={() => void markAllRead()} title={`Прочитать всё (${unreadThreads.length})`} aria-label={`Прочитать всё в «${title}»`}><Icon name="CheckCheck" fallback="Check" /></button>}
        {repository && <a href={repository.url} target="_blank" rel="noopener noreferrer" title={`${repository.label}: ${title}`} aria-label={`Открыть репозиторий ${title} (${repository.label})`} onClick={event => { if (!event.ctrlKey && !event.metaKey && !event.shiftKey && event.button === 0 && navigate.openUrl(repository.url)) event.preventDefault(); }}><RepositoryIcon provider={repository.provider} /></a>}
        {onNew && <button type="button" onClick={onNew} title={`Новый тред: ${title}`} aria-label={`Новый тред: ${title}`}><Icon name="MessageSquarePlus" /></button>}
        {onSettings && <button type="button" onClick={onSettings} title={`Настройки: ${title}`} aria-label={`Настройки: ${title}`}><Icon name="Settings" /></button>}
        {project && <ProjectActions project={project} onTransfer={onTransfer} />}
      </span>
    </div>
    {expanded && <div className="pst-group-body">{children}</div>}
  </section>;
}

function OutsideDropZone({ visible, hasLoose }: { visible: boolean; hasLoose: boolean }) {
  const selection = useContext(RowContext);
  const registerDrop = selection?.registerDropTarget;
  const dropKey = 'outside';
  useEffect(() => {
    if (!visible || !registerDrop) return;
    registerDrop(dropKey, { kind: 'outside', label: 'Вне пространств' });
    return () => registerDrop(dropKey, null);
  }, [visible, registerDrop]);
  if (!visible) return null;
  const active = selection?.activeDropKey === dropKey;
  return (
    <div
      className={'pst-loose-label' + (!hasLoose ? ' pst-loose-drop-hint' : '')}
      data-pst-drop-key={dropKey}
      data-drop={active ? (selection?.activeDropAccepted ? 'accept' : 'reject') : undefined}
    >
      {hasLoose ? 'Треды вне пространств' : 'Перенести вне пространств'}
    </div>
  );
}

export function SpaceThreadSidebar(props: PluginThreadListProps) {
  const rpc = useRpc<typeof rpcContract>(), navigate = useBbNavigate();
  const [spaces, setSpaces] = useState<Space[]>([]), [catalogReady, setCatalogReady] = useState(false), [catalogError, setCatalogError] = useState('');
  const [repositories, setRepositories] = useState<Record<string, Repository | null>>({});
  const [query, setQuery] = useState(''), [archived, setArchived] = useState(false);
  const [transferSelection, setTransferSelection] = useState<ProjectTransferSelection | null>(null);
  const refresh = useCallback(() => { rpc.call('catalog').then(result => { setSpaces(result.spaces); setRepositories(Object.fromEntries(result.projects.map(p => [p.id, p.repository ?? gitRepository(p.githubUrl)]))); setCatalogReady(true); setCatalogError(''); }, cause => setCatalogError(String(cause))); }, [rpc]);
  useEffect(refresh, [refresh]); useRealtime('spaces-changed', refresh); useRealtime('catalog-changed', refresh);
  const sdk = useSdk();
  useEffect(() => sdk.subscribe({ event: 'project:changed', callback: refresh }), [sdk, refresh]);
  useEffect(() => sdk.subscribe({ event: 'realtime:connection', callback: event => { if (event.reconnected) refresh(); } }), [sdk, refresh]);
  const { state, grouped, ready, error, retry, bindings } = useGroupedThreads(spaces, archived, query);
  type View = 'spaces' | 'recent' | 'hosts';
  const [view, setView] = useState<View>(() => {
    try { const saved = localStorage.getItem('project-spaces.view'); if (saved === 'recent' || saved === 'hosts') return saved; } catch {}
    return 'spaces';
  });
  const selection = useSelection(state.threads, spaces, props.activeThreadId, setTransferSelection);
  const switchView = (mode: View) => {
    setView(mode); selection.reset();
    try { localStorage.setItem('project-spaces.view', mode); } catch {}
  };
  const views = (threads: readonly PluginSidebarThread[]) => groupThreads(threads, [], bindings ?? {}, { includeArchived: archived, query, separatePinned: false }).loose;
  const [showQuiet, setShowQuiet] = useState(false);
  const [now, setNow] = useState(Date.now);
  useEffect(() => {
    const timer = setInterval(() => setNow(Date.now()), 60_000);
    return () => clearInterval(timer);
  }, []);
  const tones = useTones(state.threads, props.activeThreadId);
  const projectNames = new Map(state.projects.map(p => [p.id, p.isPersonal ? 'Личные треды' : p.name]));
  const locations = new Map(spaces.map(s => [s.id, s.name]));
  const location = (t: PluginSidebarThread) => {
    const binding = bindings?.[t.id], space = binding?.spaceId && locations.get(binding.spaceId);
    return [space, binding?.scope === 'space' ? 'Общие треды' : projectNames.get(t.projectId)].filter(Boolean).join(' / ');
  };
  const openSpace = (space: Space, projectId?: string) => { navigate.toPluginPanel('spaces', { subPath: space.id + (projectId ? '/project/' + projectId : '/common') }); props.onNavigate(); };
  const rows = (nodes: Row[], limit = 12) => <ThreadRows nodes={nodes} activeThreadId={props.activeThreadId} onNavigate={props.onNavigate} initialLimit={limit} query={query} />;
  const searching = !!query.trim();
  const stats = (nodes: Row[]) => ({
    count: flattenThreads(nodes).length,
    alerts: attentionCount(nodes, tones),
    unreadThreads: unreadToMarkRead(nodes),
    reveal: searching ? query : flattenThreads(nodes).some(t => t.id === props.activeThreadId) ? props.activeThreadId : null,
  });
  const quiet = (nodes: Row[]) => !searching && !archived && quietProject(nodes, props.activeThreadId, tones, now);
  const loose = state.projects.map(p => ({ projectId: p.id, threads: grouped.loose.filter(n => n.thread.projectId === p.id) })).filter(p => p.threads.length);
  const other = grouped.loose.filter(n => !projectNames.has(n.thread.projectId));
  // Keep projects of a brand-new empty space visible so users can immediately launch chats in them.
  const spaceHasThreads = (group: (typeof grouped.spaces)[number]) => group.common.length > 0 || group.projects.some(p => p.threads.length > 0);
  const quietCount = [
    ...grouped.spaces.flatMap(g => spaceHasThreads(g) ? g.projects : []),
    ...loose,
  ].filter(p => quiet(p.threads)).length;
  function projectGroup({ projectId, threads }: { projectId: string; threads: Row[] }, space?: Space, allowQuiet = true) {
    const meta = state.projects.find(p => p.id === projectId);
    if ((searching && !threads.length) || (allowQuiet && !showQuiet && quiet(threads))) return null;
    const project = meta && !meta.isPersonal ? { id: projectId, name: meta.name } : undefined;
    const title = projectNames.get(projectId) ?? 'Недоступный проект';
    return <Group
      target={space ? { kind: 'space', spaceId: space.id, scope: 'project', projectId, label: `${space.name} / ${title}` } : undefined}
      key={projectId}
      id={space ? space.id + '-' + projectId : 'project-' + projectId}
      title={title}
      muted={space ? notificationLevel(space, projectId) === 'muted' : false}
      {...stats(threads)}
      icon={meta?.isPersonal ? undefined : 'Folder'}
      repository={repositories[projectId]}
      project={project}
      onNew={meta ? () => { if (space) openSpace(space, projectId); else { navigate.toCompose({ projectId }); props.onNavigate(); } } : undefined}
      onTransfer={project && threads.length ? () => setTransferSelection({ projectId, threadIds: threads.map(n => n.thread.id), currentSpaceId: space?.id }) : undefined}
    >
      {rows(threads)}
    </Group>;
  }
  const hasVisibleLoose = other.length > 0 || loose.some(p => showQuiet || !quiet(p.threads));
  const failure = catalogError || error || (state.status === 'error' ? 'Не удалось загрузить треды BB.' : '');
  return <RowContext.Provider value={{ ...selection.controls, location: view === 'spaces' ? undefined : location }}>
    <div ref={selection.root} onKeyDown={e => { if (e.key === 'Escape') selection.reset(); }} className="pst-sidebar" aria-label="Треды по пространствам и проектам">
      <div className="pst-toolbar"><label className="pst-search"><Icon name="Search" /><input aria-label="Поиск тредов" placeholder="Поиск тредов" value={query} onChange={e => { selection.reset(); setQuery(e.target.value); }} /></label>
        <button type="button" className="pst-archive-filter" title="Выбрать треды" aria-label="Выбрать треды" aria-pressed={selection.controls.selecting} onClick={selection.toggle}><Icon name="Check" /></button>
        <button type="button" className="pst-archive-filter" aria-label="Показать архивные треды" title="Показать архивные треды" aria-pressed={archived} onClick={() => { selection.reset(); setArchived(!archived); }}><Icon name="Archive" /></button>
      </div>
      {failure ? <div role="alert" className="pst-notice">{failure}<button type="button" onClick={() => { refresh(); retry(); }}>Повторить</button></div> : !ready || !catalogReady ? <p role="status" className="pst-notice">Загрузка тредов…</p> : <>
        <AttentionCenter threads={state.threads} tones={tones} location={location} onNavigate={props.onNavigate} />
        <div className="pst-views" role="group" aria-label="Режим списка">{(['spaces', 'recent', 'hosts'] as const).map(v =>
          <button type="button" key={v} aria-pressed={view === v} onClick={() => switchView(v)}>{({ spaces: 'Пространства', recent: 'Недавние', hosts: 'Устройства' })[v]}</button>)}</div>
        {selection.toolbar}
        {view === 'recent' ? rows(views(state.threads), 30) : view === 'hosts' ? machineGroups(state.threads).map(host => {
          const nodes = views(host.threads);
          return nodes.length ? <Group key={host.id || 'none'} id={'host-' + host.id} title={host.name} icon={host.icon || 'Monitor'} {...stats(nodes)}>{rows(nodes)}</Group> : null;
        }) : <>
          {quietCount > 0 && <button type="button" className="pst-more" aria-expanded={showQuiet} onClick={() => setShowQuiet(!showQuiet)}>{showQuiet ? 'Скрыть неактивные проекты' : 'Показать неактивные проекты'} ({quietCount})</button>}
          {grouped.pinned.length > 0 && <Group id="pinned" title="Закреплённые" {...stats(grouped.pinned)}>{rows(grouped.pinned)}</Group>}
          {grouped.spaces.map(group => {
            const nodes = [...group.common, ...group.projects.flatMap(p => p.threads)];
            if (searching && !nodes.length) return null;
            const allowQuiet = nodes.length > 0;
            return <Group
              target={{ kind: 'space', spaceId: group.space.id, scope: 'project', label: group.space.name }}
              key={group.space.id}
              id={'space-' + group.space.id}
              title={group.space.name}
              muted={group.space.preferences?.defaults.notifications === 'muted'}
              {...stats(nodes)}
              onNew={() => openSpace(group.space)}
              onSettings={() => { navigate.toPluginPanel('spaces', { subPath: group.space.id + '/settings' }); props.onNavigate(); }}
            >
              {(!searching || group.common.length > 0) && <Group
                target={{ kind: 'space', spaceId: group.space.id, scope: 'space', label: `${group.space.name} / Общие треды` }}
                id={'common-' + group.space.id}
                title="Общие треды"
                {...stats(group.common)}
                icon="MessageSquare"
                onNew={() => openSpace(group.space)}
              >{rows(group.common)}</Group>}
              {group.projects.map(p => projectGroup(p, group.space, allowQuiet))}
            </Group>;
          })}
          <OutsideDropZone visible={hasVisibleLoose || selection.controls.isDragging} hasLoose={hasVisibleLoose} />
          {loose.map(p => projectGroup(p))}
          {other.length > 0 && <Group id="other" title="Другие треды" {...stats(other)}>{rows(other)}</Group>}
        </>}
        {state.experimental_archived?.hasNextPage && <button type="button" className="pst-more" disabled={state.experimental_archived.isFetchingNextPage} onClick={() => void state.experimental_archived?.fetchNextPage()}>Загрузить ещё архивные треды</button>}
        {state.experimental_archived?.isFetchNextPageError && <p role="alert">Архив загружен частично. Повторите загрузку.</p>}
      </>}
      {selection.ghost}
      {transferSelection && <ProjectTransferDialog {...transferSelection} spaces={spaces} onClose={() => { selection.reset(); setTransferSelection(null); }} />}
    </div>
  </RowContext.Provider>;
}
