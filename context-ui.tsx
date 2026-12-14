import {useCallback,useEffect,useState} from 'react';
import {useRpc,useRealtime,experimental_useSidebarThreads as useThreads, type ExperimentalThreadHeaderRowProps} from '@get-bb/plugin-sdk/app';
import type {rpcContract} from './server.ts';

export function ContextHeader({threadId,projectId,environment}:ExperimentalThreadHeaderRowProps){
  const rpc=useRpc<typeof rpcContract>();
  const {threads,projects}=useThreads();
  const thread=threads.find(t=>t.id===threadId);
  const [binding,setBinding]=useState<{id:string;name:string;group:string;common:boolean}|null>(null);
  const [epoch,setEpoch]=useState(0),[open,setOpen]=useState(false);
  const [status,setStatus]=useState('');
  const refresh=useCallback(()=>setEpoch(n=>n+1),[]);
  useRealtime('thread-bindings-changed',refresh);useRealtime('spaces-changed',refresh);
  useEffect(()=>{
    let cancelled=false;
    void rpc.call('thread_bindings',{threadIds:[threadId]}).then(async({bindings})=>{
      const row=bindings[0];
      if(!row?.spaceId)return null;
      const space=(await rpc.call('catalog')).spaces.find(s=>s.id===row.spaceId&&s.projectIds.includes(projectId));
      return space?{id:threadId,name:space.name,group:space.contextGroup,common:row.scope==='space'}:null;
    }).then(result=>{if(!cancelled)setBinding(result);},()=>{if(!cancelled)setBinding(null);});
    return ()=>{cancelled=true;};
  },[threadId,projectId,epoch,rpc]);
  useEffect(()=>{
    if(!open||!environment?.id)return;
    let cancelled=false;
    setStatus('Проверка индексов…');
    void rpc.call('thread_indexes',{threadId}).then(result=>{
      if(cancelled)return;
      const label=result.busy?'обновление':result.error?'ошибка':!result.available?'не установлен':result.stale?'устарел':result.freshnessWarning?'нужна проверка':result.prepared?'готов':'не подготовлен';
      setStatus('Repowise · '+label+' · '+result.roots.filter(r=>r.indexed).length+' из '+result.roots.length);
    },()=>{if(!cancelled)setStatus('Индексы не проверены');});
    return ()=>{cancelled=true;};
  },[threadId,environment?.id,epoch,open,rpc]);
  if(binding?.id!==threadId||!thread)return null;
  return <div className="ps-context">
    <button aria-expanded={open} onClick={()=>setOpen(!open)}>
      {binding.name} / {binding.common?'Общие треды':projects.find(p=>p.id===projectId)?.name}
      {thread.host&&' · '+thread.host.name}{thread.environment?.branchName&&' · '+thread.environment.branchName} {open?'▴':'▾'}
    </button>
    {open&&<div>
      <code>{thread.environment?.path??'Без рабочей папки'}</code>
      {binding.group&&<span>ai-workspace · {binding.group}</span>}
      {environment?.id&&<span>{status} <button onClick={refresh}>Проверить</button></span>}
    </div>}
  </div>;
}
