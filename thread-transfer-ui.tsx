import { useCallback, useEffect, useId, useMemo, useState } from 'react';
import {
  experimental_THREAD_ACTION_GROUPS,
  experimental_copyToClipboard as copyToClipboard,
  experimental_showErrorToast as showErrorToast,
  experimental_threadDisplayTitle,
  experimental_useActiveComposer,
  experimental_useSidebarThreads as useSidebarThreads,
  useRealtime,
  useRpc,
  useSdk,
  type ComposerInsertPart,
  type PluginAppBuilder,
  type PluginComposerApi,
  type PluginSidebarThread,
  type PluginThreadActionDataInput,
  type PluginThreadActionTarget,
} from '@get-bb/plugin-sdk/app';
import type { rpcContract } from './server.ts';
import type { Space } from './model.ts';
import type { ThreadBinding } from './threads.ts';
import { hasRuntimeMember } from './runtime.ts';
import { Dialog, DialogContent, DialogHeader, DialogTitle, DialogDescription } from './components/ui/dialog.tsx';
import './thread-transfer.css';

function useTransferData({ threadIds }: PluginThreadActionDataInput) {
  const rpc = useRpc<typeof rpcContract>(), sdk = useSdk();
  const [spaces, setSpaces] = useState<Space[]>([]), [bindings, setBindings] = useState<Record<string, ThreadBinding>>({});
  const [busy, setBusy] = useState(false), [ready, setReady] = useState(false), [error, setError] = useState('');
  const [epoch, setEpoch] = useState(0);
  const key = threadIds.join('|');
  const refresh = useCallback(() => setEpoch(value => value + 1), []);
  useEffect(() => {
    let cancelled = false;
    void (async () => {
      try {
        const catalog = await rpc.call('catalog'); const next: Record<string, ThreadBinding> = {};
        const ids = key ? key.split('|') : [];
        for (let offset = 0; offset < ids.length; offset += 200) {
          const result = await rpc.call('thread_bindings', { threadIds: ids.slice(offset, offset + 200) });
          for (const row of result.bindings) next[row.threadId] = { spaceId: row.spaceId, scope: row.scope };
        }
        if (!cancelled) { setSpaces(catalog.spaces); setBindings(next); setReady(true); setError(''); }
      } catch (cause) { if (!cancelled) setError(String(cause)); }
    })(); return () => { cancelled = true; };
  }, [rpc, key, epoch]);
  useRealtime('spaces-changed', refresh); useRealtime('thread-bindings-changed', refresh);
  useEffect(() => sdk.subscribe({ event: 'realtime:connection', callback: event => { if (event.reconnected) refresh(); } }), [sdk, refresh]);
  return { rpc, spaces, bindings, ready, busy, setBusy, error };
}

function buildMentionParts(
  targets: readonly PluginThreadActionTarget[],
  byId: ReadonlyMap<string, PluginSidebarThread>,
): ComposerInsertPart[] {
  const parts: ComposerInsertPart[] = [];
  for (let i = 0; i < targets.length; i++) {
    const target = targets[i]!;
    if (i > 0) parts.push(' ');
    const live = byId.get(target.id);
    const label = (hasRuntimeMember('experimental_threadDisplayTitle')
      ? experimental_threadDisplayTitle({ id: target.id, title: live?.title ?? null, titleFallback: live?.titleFallback ?? null }).trim()
      : (live?.displayTitle ?? '').trim()) || `@thread:${target.id}`;
    const projectId = target.projectId || live?.projectId || null;
    parts.push({
      kind: 'thread',
      threadId: target.id,
      ...(projectId ? { projectId } : {}),
      label,
      from: 0,
      to: label.length,
    });
  }
  return parts;
}

function insertRefsIntoComposer(
  targets: readonly PluginThreadActionTarget[],
  contextComposer: PluginComposerApi | null | undefined,
  activeComposer: PluginComposerApi | null,
  byId: ReadonlyMap<string, PluginSidebarThread>,
) {
  const composer = contextComposer ?? activeComposer ?? null;
  if (!composer) {
    showErrorToast({ error: new Error('Откройте чат или поле ввода, чтобы вставить ссылку.'), fallbackMessage: 'Поле ввода недоступно' });
    return;
  }
  const parts = buildMentionParts(targets, byId);
  try {
    try { composer.insert(parts, { at: 'cursor' }); } catch { composer.insert(parts, { at: 'end' }); }
    composer.focus();
  } catch {
    const fallback = targets.map(t => `@thread:${t.id}`).join(' ');
    try {
      try { composer.insert(fallback, { at: 'cursor' }); } catch { composer.insert(fallback, { at: 'end' }); }
      composer.focus();
    } catch (cause) {
      showErrorToast({ error: cause, fallbackMessage: 'Не удалось вставить ссылку в чат' });
    }
  }
}

async function copyRefsToClipboard(ids: readonly string[]) {
  if (!ids.length) return;
  try {
    const ok = await copyToClipboard({ text: ids.map(id => `@thread:${id}`).join(' ') });
    if (!ok) showErrorToast({ error: new Error('Не удалось скопировать в буфер обмена.'), fallbackMessage: 'Не удалось скопировать' });
  } catch (cause) {
    showErrorToast({ error: cause, fallbackMessage: 'Не удалось скопировать в буфер обмена' });
  }
}

async function runTransfer(
  data: ReturnType<typeof useTransferData>,
  threadIds: readonly string[],
  value: string | undefined,
  mode: 'move' | 'copy',
) {
  if (!value || !threadIds.length) return;
  data.setBusy(true);
  try {
    const failures: { sourceThreadId: string; error?: string }[] = [];
    let total = 0;
    for (let offset = 0; offset < threadIds.length; offset += 200) {
      const batch = threadIds.slice(offset, offset + 200);
      const result = await data.rpc.call('thread_transfer', { threadIds: batch, spaceId: value === 'outside' ? null : value, mode });
      total += result.results.length;
      for (const row of result.results) if (row.error) failures.push(row);
    }
    if (failures.length) {
      showErrorToast({
        error: new Error(`Выполнено: ${total - failures.length}. Ошибки:\n${failures.map(r => `${r.sourceThreadId}: ${r.error}`).join('\n')}`),
        fallbackMessage: 'Не удалось обработать все треды',
      });
    }
  } catch (cause) {
    showErrorToast({ error: cause, fallbackMessage: mode === 'move' ? 'Не удалось переместить треды' : 'Не удалось скопировать треды' });
  } finally {
    data.setBusy(false);
  }
}

export function registerThreadTransferActions(app: PluginAppBuilder) {
  for (const mode of ['move', 'copy'] as const) app.slots.experimental_threadAction({
    id: `${mode}-space`, title: mode === 'move' ? 'Переместить в пространство' : 'Копировать в пространство',
    icon: mode === 'move' ? 'Folder' : 'Copy', group: 'project-spaces', order: mode === 'move' ? 0 : 1,
    useData: useTransferData,
    item({ thread, data }) {
      const candidates = data.spaces.filter(s => s.projectIds.includes(thread.projectId));
      const binding = data.bindings[thread.id];
      const current = binding ? binding.spaceId : thread.parentThreadId ? undefined : null;
      return {
        label: mode === 'move' ? 'Переместить в пространство…' : 'Копировать в пространство…', icon: mode === 'move' ? 'Folder' : 'Copy',
        disabled: !data.ready || data.busy, detail: data.error || undefined,
        choices: {
          hint: mode === 'move' ? 'Переносится вместе с дочерними тредами. Новый контекст применяется при новом запуске сессии.' : 'Отдельный тред с историей, без дочерних тредов. Рабочая папка остаётся общей.',
          items: [...candidates.map(s => ({ id: s.id, label: s.name, icon: 'Folder', selected: mode === 'move' && s.id === current, disabled: mode === 'move' && s.id === current })),
            { id: 'outside', label: 'Вне пространств', selected: mode === 'move' && current === null, disabled: mode === 'move' && current === null }],
        },
        run: ({ value }) => runTransfer(data, [thread.id], value, mode),
      };
    },
    experimental_bulkItem({ threads, data }) {
      const projectIds = [...new Set(threads.map(t => t.projectId))];
      const candidates = data.spaces.filter(s => projectIds.every(pid => s.projectIds.includes(pid)));
      return {
        label: mode === 'move' ? 'Переместить выбранные в пространство…' : 'Копировать выбранные в пространство…',
        icon: mode === 'move' ? 'Folder' : 'Copy',
        disabled: !data.ready || data.busy, detail: data.error || undefined,
        choices: {
          hint: mode === 'move' ? 'Доступны пространства со всеми выбранными проектами. Дочерние треды переносятся вместе с родителем.' : 'Отдельные треды с историей без дочерних тредов.',
          items: [
            ...candidates.map(s => ({ id: s.id, label: s.name, icon: 'Folder' })),
            { id: 'outside', label: 'Вне пространств' },
          ],
        },
        run: ({ value }) => runTransfer(data, threads.map(t => t.id), value, mode),
      };
    },
  });

  const openGroup = hasRuntimeMember('experimental_THREAD_ACTION_GROUPS') ? experimental_THREAD_ACTION_GROUPS.open : 'project-spaces';

  app.slots.experimental_threadAction({
    id: 'copy-thread-ref',
    title: 'Скопировать @thread:ID',
    icon: 'Copy',
    group: openGroup,
    order: 40,
    item({ thread }) {
      return {
        label: 'Скопировать @thread:ID',
        icon: 'Copy',
        run: () => copyRefsToClipboard([thread.id]),
      };
    },
    experimental_bulkItem({ threads }) {
      return {
        label: 'Скопировать @thread:ID',
        icon: 'Copy',
        run: () => copyRefsToClipboard(threads.map(t => t.id)),
      };
    },
  });

  app.slots.experimental_threadAction({
    id: 'insert-thread-ref',
    title: 'Вставить в текущий чат',
    icon: 'MessageSquarePlus',
    group: openGroup,
    order: 41,
    useData() {
      const { threads } = useSidebarThreads();
      const activeComposer = hasRuntimeMember('experimental_useActiveComposer') ? experimental_useActiveComposer() : null;
      const byId = useMemo(() => new Map(threads.map(t => [t.id, t])), [threads]);
      return { activeComposer, byId };
    },
    item({ thread, composer, data }) {
      return {
        label: 'Вставить в текущий чат',
        icon: 'MessageSquarePlus',
        run: () => insertRefsIntoComposer([thread], composer, data.activeComposer, data.byId),
      };
    },
    experimental_bulkItem({ threads, composer, data }) {
      return {
        label: 'Вставить в текущий чат',
        icon: 'MessageSquarePlus',
        run: () => insertRefsIntoComposer(threads, composer, data.activeComposer, data.byId),
      };
    },
  });
}

/** Bulk operations use the displayed roots, never a history download or a hidden all-project sweep. */
export type ProjectTransferSelection = { projectId: string; threadIds: string[]; currentSpaceId?: string; projectIds?: string[]; selected?: boolean; targetSpaceId?: string; targetScope?: 'space' | 'project' };
export function ProjectTransferDialog({ projectId, threadIds, spaces, currentSpaceId, onClose, projectIds, selected, targetSpaceId, targetScope: initialScope }: ProjectTransferSelection & { spaces: Space[]; onClose: () => void }) {
  const rpc = useRpc<typeof rpcContract>();
  const formId = useId();
  const candidates = spaces.filter(s => (projectIds ?? [projectId]).every(id => s.projectIds.includes(id)));
  const [mode, setMode] = useState<'move' | 'copy'>('move'), [target, setTarget] = useState(() => targetSpaceId ?? candidates.find(s => s.id !== currentSpaceId)?.id ?? 'outside'), [scope, setScope] = useState<'project' | 'space'>(initialScope ?? 'project');
  const [busy, setBusy] = useState(false), [error, setError] = useState(''), [completed, setCompleted] = useState<string[]>([]);
  const pending = threadIds.filter(id => !completed.includes(id));
  const targetScope = target === 'outside' ? 'project' : scope;
  if (!threadIds.length) return null;
  return <Dialog open onOpenChange={value => { if (!busy && !value) onClose(); }}>
    <DialogContent className="pst-transfer-dialog">
      <DialogHeader><DialogTitle>Треды проекта</DialogTitle><DialogDescription>{selected ? 'Выбрано тредов' : 'В текущем списке'}: {threadIds.length}. {selected ? 'Доступны пространства со всеми выбранными проектами.' : 'Для архивных включите их отображение и загрузите нужные строки.'}</DialogDescription></DialogHeader>
      <form onSubmit={async event => {
        event.preventDefault(); setBusy(true); setError(''); let done = [...completed];
        try {
          // A retry only touches failed/unprocessed sources, especially for copies.
          for (let offset = 0; offset < pending.length; offset += 200) {
            const result = await rpc.call('thread_transfer', { threadIds: pending.slice(offset, offset + 200), spaceId: target === 'outside' ? null : target, mode, scope: targetScope });
            done = [...done, ...result.results.filter(r => r.threadId).map(r => r.sourceThreadId)]; setCompleted(done);
            const failures = result.results.filter(r => r.error); if (failures.length) throw new Error(failures.map(r => `${r.sourceThreadId}: ${r.error}`).join('\n'));
          }
          onClose();
        } catch (cause) { setError(cause instanceof Error ? cause.message : String(cause)); } finally { setBusy(false); }
      }}>
        <div className="pst-transfer-field"><label htmlFor={formId + '-mode'}>Действие</label><select id={formId + '-mode'} disabled={busy || completed.length > 0} value={mode} onChange={e => { const next = e.target.value as 'move' | 'copy'; setMode(next); if (!selected && next === 'move' && target === (currentSpaceId ?? 'outside')) setTarget(candidates.find(s => s.id !== currentSpaceId)?.id ?? (currentSpaceId ? 'outside' : '')); }}><option value="move">Переместить</option><option value="copy">Копировать с историей</option></select></div>
        <div className="pst-transfer-field"><label htmlFor={formId + '-space'}>Пространство</label><select id={formId + '-space'} disabled={busy || completed.length > 0} value={target} onChange={e => setTarget(e.target.value)}>{candidates.map(s => <option key={s.id} value={s.id} disabled={mode === 'move' && s.id === currentSpaceId}>{s.name}</option>)}<option value="outside" disabled={!selected && mode === 'move' && !currentSpaceId}>Вне пространств</option></select></div>
        {target !== 'outside' && <div className="pst-transfer-field"><label htmlFor={formId + '-scope'}>Назначение в пространстве</label><select id={formId + '-scope'} disabled={busy || completed.length > 0} value={scope} onChange={e => setScope(e.target.value as 'project' | 'space')}><option value="project">В проекте</option><option value="space">В общих тредах</option></select></div>}
        <p>{mode === 'move' ? 'Рабочая папка сохранится. Вместе с родителем будут перенесены все дочерние треды, включая скрытые и архивные. Контекст пространства применяется при новом запуске сессии.' : 'Создаются отдельные треды с историей без запуска агента и копирования дочерних тредов. Рабочая папка остаётся общей.'}</p>
        {error && <p role="alert">{error}</p>}{completed.length > 0 && <p role="status">Выполнено: {completed.length}</p>}
        <div className="pst-transfer-buttons"><button type="button" disabled={busy} onClick={onClose}>Отмена</button><button type="submit" disabled={busy || !pending.length || !target || (!selected && mode === 'move' && target === (currentSpaceId ?? 'outside'))}>{busy ? 'Выполняется…' : mode === 'move' ? 'Переместить' : 'Копировать'}</button></div>
      </form>
    </DialogContent>
  </Dialog>;
}
