import type { PluginSidebarThread } from '@get-bb/plugin-sdk/app';
import { flattenThreads, type ThreadNode } from './threads.ts';
import type { ThreadAttentionTone } from './thread-attention.ts';

export type Row = ThreadNode<PluginSidebarThread>;
export type Tones = ReadonlyMap<string, ThreadAttentionTone | null>;
const rank = {question: 0, error: 1, success: 2};

export function attentionItems(threads: readonly PluginSidebarThread[], tones: Tones) {
  const sources = new Set<string>();
  return threads.flatMap(thread => {
    const tone = tones.get(thread.id);
    if (!tone || thread.isArchived || thread.isHidden || sources.has(thread.id)) return [];
    sources.add(thread.id);
    return [{thread, tone}];
  }).sort((a,b) => rank[a.tone] - rank[b.tone] ||
    (b.thread.latestAttentionAt || b.thread.updatedAt) - (a.thread.latestAttentionAt || a.thread.updatedAt));
}

export function important(t: PluginSidebarThread, active: string | null | undefined, tones: Tones) {
  return t.id === active || t.isPinned || t.isUnread || t.hasPendingInteraction || tones.get(t.id) ||
    t.queuedWork !== 'none' || (t.status !== 'idle' && t.status !== 'error') ||
    Object.values(t.activity).some(count => count > 0);
}

export function visibleRoots(nodes: Row[], limit: number, active: string | null | undefined, tones: Tones) {
  return nodes.filter((node, index) => index < limit ||
    flattenThreads([node]).some(t => important(t,active,tones)));
}

export function quietProject(nodes: Row[], active: string | null, tones: Tones, now: number) {
  return !flattenThreads(nodes).some(t =>
    important(t,active,tones) || Math.max(t.updatedAt,t.latestAttentionAt) >= now - 14 * 86400000);
}

export function attentionCount(nodes: Row[], tones: Tones) {
  return flattenThreads(nodes).filter(t => !t.isArchived && tones.get(t.id)).length;
}
