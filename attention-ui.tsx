import { useMemo, useState } from 'react';
import { experimental_Icon as Icon, experimental_resolveThreadStatus as resolveStatus,
  useSidebarThreadDraftIds, useSidebarThreadRowStatuses, useSdk, useBbNavigate,
  type PluginSidebarThread } from '@get-bb/plugin-sdk/app';
import { attentionItems, type Tones } from './sidebar.ts';
import { threadAttentionTone } from './thread-attention.ts';

export function useTones(threads: readonly PluginSidebarThread[], active?: string | null): Tones {
  const statuses = useSidebarThreadRowStatuses(), drafts = useSidebarThreadDraftIds();
  return useMemo(() => new Map(threads.map(thread => {
    const status = resolveStatus({thread, hiddenThreads: [], hasUnsubmittedDraft: drafts.has(thread.id),
      rowStatus: statuses.get(thread.id) ?? null});
    return [thread.id, threadAttentionTone(thread.isUnread,status,thread.id===active,thread.hasPendingInteraction)];
  })), [threads, statuses, drafts, active]);
}

const labels = {question: 'Ждут ответа', error: 'Ошибки', success: 'Завершены'};

export function AttentionCenter({threads,tones,location,onNavigate}:{
  threads: readonly PluginSidebarThread[]; tones:Tones;
  location:(t:PluginSidebarThread)=>string; onNavigate:()=>void;
}) {
  const sdk = useSdk(), navigate = useBbNavigate();
  const [open,setOpen] = useState(false), [busy,setBusy] = useState(false), [error,setError] = useState('');
  const items = attentionItems(threads,tones);
  const completed = items.filter(item => item.tone === 'success');
  async function acknowledge() {
    setBusy(true); setError('');
    let failures = 0;
    for (const {thread} of completed) {
      try { await sdk.threads.markRead({threadId:thread.id}); } catch { failures++; }
    }
    if (failures) setError('Не удалось отметить прочитанными: '+failures);
    setBusy(false);
  }
  return <section className="pst-attention" onKeyDown={e=>{if(e.key==='Escape')setOpen(false);}}>
    <button className="pst-bell" aria-expanded={open} onClick={()=>setOpen(!open)}>
      <Icon name="BellDot"/><span>Требуют внимания</span>
      <strong data-tone={items[0]?.tone}>{items.length}</strong>
      <Icon name={open?'ChevronUp':'ChevronDown'}/>
    </button>
    {open && <div className="pst-inbox">
      {!items.length && <p>Всё просмотрено</p>}
      {items.map(({thread,tone},i)=><div key={thread.id}>
        {tone!==items[i-1]?.tone && <h4 data-tone={tone}>{labels[tone]}</h4>}
        <button className="pst-source" onClick={()=>{
          if(thread.isUnread)void sdk.threads.markRead({threadId:thread.id}).catch(()=>undefined);
          navigate.toThread(thread.id);setOpen(false);onNavigate();
        }}>
          <small>{location(thread)}</small><span>{thread.displayTitle}</span>
        </button>
      </div>)}
      {!!completed.length && <button className="pst-more" disabled={busy} onClick={()=>void acknowledge()}>Отметить завершённые прочитанными</button>}
      {error && <p role="alert">{error}</p>}
    </div>}
  </section>;
}
