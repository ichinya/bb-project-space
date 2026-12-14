import { createContext, useCallback, useEffect, useRef, useState, type PointerEvent as ReactPointerEvent } from 'react';
import { experimental_copyToClipboard as copyText, type PluginSidebarThread } from '@get-bb/plugin-sdk/app';
import type { Space } from './model.ts';
import { canDropThreads, selectIds, type DropTarget } from './sidebar.ts';
import type { ProjectTransferSelection } from './thread-transfer-ui.tsx';

export { canDropThreads, type DropTarget };

export type ActiveDrag = {
  ids: readonly string[];
  x: number;
  y: number;
  dropKey: string | null;
  target: DropTarget | null;
  accepted: boolean;
  outsideSidebar: boolean;
};

type RowControls = {
  selecting: boolean;
  ids: string[];
  isDragging: boolean;
  activeDropKey: string | null;
  activeDropAccepted: boolean;
  select: (id: string, range: boolean) => void;
  reset: () => void;
  onRowPointerDown: (id: string, event: ReactPointerEvent<HTMLElement>) => void;
  shouldSuppressClick: () => boolean;
  registerDropTarget: (key: string, target: DropTarget | null) => void;
  location?: (thread: PluginSidebarThread) => string;
};

export const RowContext = createContext<RowControls | null>(null);

const DRAG_THRESHOLD_PX = 5;
const AUTOSCROLL_EDGE_PX = 32;
const AUTOSCROLL_STEP_PX = 10;

function isInteractiveControl(target: EventTarget | null): boolean {
  if (!(target instanceof Element)) return false;
  return Boolean(target.closest('button, input, textarea, select, [role="menu"], [role="menuitem"]'));
}

function isOutsideRect(element: HTMLElement | null | undefined, x: number, y: number): boolean {
  if (!element) return false;
  const rect = element.getBoundingClientRect();
  if (rect.width <= 0 || rect.height <= 0) return false;
  return x < rect.left || x > rect.right || y < rect.top || y > rect.bottom;
}

function hitDropKey(x: number, y: number): string | null {
  if (typeof document.elementFromPoint !== 'function') return null;
  const hit = document.elementFromPoint(x, y);
  if (!(hit instanceof Element)) return null;
  return hit.closest('[data-pst-drop-key]')?.getAttribute('data-pst-drop-key') ?? null;
}

export function useSelection(
  threads: readonly PluginSidebarThread[],
  spaces: Space[],
  active: string | null,
  open: (selection: ProjectTransferSelection) => void,
) {
  const root = useRef<HTMLDivElement>(null);
  const [ids, setIds] = useState<string[]>([]);
  const [mode, setMode] = useState(false);
  const [status, setStatus] = useState('');
  const [drag, setDrag] = useState<ActiveDrag | null>(null);
  const anchor = useRef<string | null>(null);
  const suppressClickRef = useRef(false);
  const cleanupRef = useRef<(() => void) | null>(null);
  const targetsRef = useRef(new Map<string, DropTarget>());

  const selectable = new Map(threads.filter(t => !t.isHidden).map(t => [t.id, t]));
  const selected = ids.filter(id => selectable.has(id));
  const selecting = mode || selected.length > 0;

  const latestRef = useRef({ spaces, selectable, selected, open });
  latestRef.current = { spaces, selectable, selected, open };

  useEffect(() => () => cleanupRef.current?.(), []);

  const reset = useCallback(() => {
    setIds([]);
    setMode(false);
    setStatus('');
    anchor.current = null;
  }, []);

  const select = useCallback((id: string, range: boolean) => {
    const order = Array.from(root.current?.querySelectorAll<HTMLElement>('[data-pst-id]') ?? [], el => el.dataset.pstId!);
    setIds(prev => {
      const live = prev.filter(item => latestRef.current.selectable.has(item));
      return selectIds(live, order, id, anchor.current ?? active, range);
    });
    setStatus('');
    if (!range || !(anchor.current ?? active)) anchor.current = id;
  }, [active]);

  const registerDropTarget = useCallback((key: string, target: DropTarget | null) => {
    if (target) targetsRef.current.set(key, target);
    else targetsRef.current.delete(key);
  }, []);

  const transfer = useCallback((items: readonly string[], target?: DropTarget) => {
    const map = latestRef.current.selectable;
    const validIds = items.filter(id => map.has(id));
    const projectIds = [...new Set(validIds.map(id => map.get(id)!.projectId))];
    if (!projectIds.length) return;
    latestRef.current.open({
      threadIds: validIds,
      projectId: projectIds[0]!,
      projectIds,
      selected: true,
      targetSpaceId: target ? (target.kind === 'outside' ? 'outside' : target.spaceId) : undefined,
      targetScope: target?.kind === 'space' ? target.scope : 'project',
    });
  }, []);

  const shouldSuppressClick = useCallback(() => suppressClickRef.current, []);

  const onRowPointerDown = useCallback((id: string, event: ReactPointerEvent<HTMLElement>) => {
    if (event.button !== 0 || event.pointerType === 'touch') return;
    if (event.shiftKey || event.metaKey || event.ctrlKey || event.altKey) return;
    if (isInteractiveControl(event.target)) return;

    // Never call preventDefault or setPointerCapture here so BB's native split/mention
    // drag receives the same gesture and engages once the pointer leaves the sidebar.
    cleanupRef.current?.();

    const dragIds = latestRef.current.selected.includes(id) ? [...latestRef.current.selected] : [id];
    const dragThreads = dragIds.flatMap(tid => {
      const row = latestRef.current.selectable.get(tid);
      return row ? [row] : [];
    });
    if (!dragThreads.length) return;

    const startX = event.clientX;
    const startY = event.clientY;
    const pointerId = event.pointerId;
    let started = false;
    let current: ActiveDrag | null = null;
    let rafId: number | null = null;
    let scrollDelta = 0;

    const stopAutoscroll = () => {
      scrollDelta = 0;
      if (rafId !== null) {
        cancelAnimationFrame(rafId);
        rafId = null;
      }
    };

    const resolveAt = (x: number, y: number): ActiveDrag => {
      const outside = isOutsideRect(root.current, x, y);
      let dropKey: string | null = null;
      let target: DropTarget | null = null;
      let accepted = false;
      if (!outside) {
        const key = hitDropKey(x, y);
        if (key) {
          const entry = targetsRef.current.get(key);
          if (entry) {
            dropKey = key;
            target = entry;
            accepted = canDropThreads(dragThreads, entry, latestRef.current.spaces);
          }
        }
      }
      return { ids: dragIds, x, y, dropKey, target, accepted, outsideSidebar: outside };
    };

    const tickAutoscroll = () => {
      rafId = null;
      const container = root.current;
      if (!container || scrollDelta === 0) return;
      const before = container.scrollTop;
      container.scrollTop += scrollDelta;
      if (current && container.scrollTop !== before) {
        current = resolveAt(current.x, current.y);
        setDrag(current);
      }
      rafId = requestAnimationFrame(tickAutoscroll);
    };

    const updateAutoscroll = (y: number, outside: boolean) => {
      const container = root.current;
      if (outside || !container) {
        stopAutoscroll();
        return;
      }
      const rect = container.getBoundingClientRect();
      if (rect.height <= 0) {
        stopAutoscroll();
        return;
      }
      if (y - rect.top < AUTOSCROLL_EDGE_PX) scrollDelta = -AUTOSCROLL_STEP_PX;
      else if (rect.bottom - y < AUTOSCROLL_EDGE_PX) scrollDelta = AUTOSCROLL_STEP_PX;
      else {
        stopAutoscroll();
        return;
      }
      if (rafId === null) rafId = requestAnimationFrame(tickAutoscroll);
    };

    const cleanup = () => {
      stopAutoscroll();
      window.removeEventListener('pointermove', handleMove);
      window.removeEventListener('pointerup', handleUp);
      window.removeEventListener('pointercancel', handleCancel);
      window.removeEventListener('keydown', handleKeyDown);
      cleanupRef.current = null;
    };

    const finish = (armClickSuppression: boolean) => {
      cleanup();
      setDrag(null);
      current = null;
      if (armClickSuppression) {
        suppressClickRef.current = true;
        window.setTimeout(() => {
          suppressClickRef.current = false;
        }, 0);
      }
    };

    const handleMove = (moveEvent: PointerEvent) => {
      if (pointerId !== undefined && moveEvent.pointerId !== undefined && moveEvent.pointerId !== pointerId) return;
      const x = moveEvent.clientX;
      const y = moveEvent.clientY;
      if (!started) {
        if (Math.hypot(x - startX, y - startY) < DRAG_THRESHOLD_PX) return;
        started = true;
      }
      current = resolveAt(x, y);
      updateAutoscroll(y, current.outsideSidebar);
      setDrag(current);
    };

    const handleUp = (upEvent: PointerEvent) => {
      if (pointerId !== undefined && upEvent.pointerId !== undefined && upEvent.pointerId !== pointerId) return;
      const snapshot = started ? resolveAt(upEvent.clientX, upEvent.clientY) : null;
      finish(started);
      if (snapshot && !snapshot.outsideSidebar && snapshot.target && snapshot.accepted) {
        transfer(snapshot.ids, snapshot.target);
      }
    };

    const handleCancel = () => finish(started);

    const handleKeyDown = (keyEvent: KeyboardEvent) => {
      if (keyEvent.key !== 'Escape') return;
      if (started) keyEvent.preventDefault();
      finish(started);
    };

    window.addEventListener('pointermove', handleMove);
    window.addEventListener('pointerup', handleUp);
    window.addEventListener('pointercancel', handleCancel);
    window.addEventListener('keydown', handleKeyDown);
    cleanupRef.current = cleanup;
  }, [transfer]);

  const controls: RowControls = {
    selecting,
    ids: selected,
    isDragging: Boolean(drag),
    activeDropKey: drag && !drag.outsideSidebar ? drag.dropKey : null,
    activeDropAccepted: Boolean(drag && !drag.outsideSidebar && drag.accepted),
    select,
    reset,
    onRowPointerDown,
    shouldSuppressClick,
    registerDropTarget,
  };

  async function copy() {
    try {
      const ok = await copyText({ text: selected.map(id => '@thread:' + id).join(' ') });
      setStatus(ok ? 'Скопировано' : 'Не удалось скопировать');
    } catch {
      setStatus('Не удалось скопировать');
    }
  }

  const toolbar = selecting && <div className="pst-selection">
    <strong>Выбрано {selected.length}</strong>
    <button disabled={!selected.length} onClick={() => transfer(selected)}>Перенос / копия</button>
    <button disabled={!selected.length} onClick={() => void copy()}>Ссылки</button>
    <button onClick={reset}>Отмена</button>
    {status && <span role="status">{status}</span>}
  </div>;

  const ghost = drag && !drag.outsideSidebar ? (
    <div
      className="pst-drag-ghost"
      data-accepted={drag.target ? String(drag.accepted) : undefined}
      style={{ transform: `translate3d(${Math.round(drag.x + 14)}px, ${Math.round(drag.y + 14)}px, 0)` }}
      aria-hidden="true"
    >
      <span>{drag.ids.length === 1 ? '1 тред' : `Тредов: ${drag.ids.length}`}</span>
      {drag.target && <small>{drag.accepted ? `→ ${drag.target.label}` : 'Проект не входит в пространство'}</small>}
    </div>
  ) : null;

  return { root, controls, toolbar, ghost, reset, toggle: () => (selecting ? reset() : setMode(true)) };
}
