import {useCallback,useEffect,useState} from 'react';
import {useRpc,useRealtime,useSdk,useBbNavigate,type ExperimentalThreadHeaderRowProps} from '@get-bb/plugin-sdk/app';
import type {rpcContract} from './server.ts';

type ThreadContextInfo={
  threadId:string;spaceId:string;spaceName:string;projectName:string;
  scope:'space'|'project';contextGroup:string;
  hostName:string|null;branchName:string|null;path:string|null;
};

export function ContextHeader({threadId,projectId,environment}:ExperimentalThreadHeaderRowProps){
  const rpc=useRpc<typeof rpcContract>(),sdk=useSdk(),navigate=useBbNavigate();
  const [info,setInfo]=useState<ThreadContextInfo|null>(null);
  const [epoch,setEpoch]=useState(0),[open,setOpen]=useState(false);
  const [status,setStatus]=useState('');
  const refresh=useCallback(()=>setEpoch(n=>n+1),[]);
  useRealtime('thread-bindings-changed',refresh);
  useRealtime('spaces-changed',refresh);
  useEffect(()=>sdk.subscribe({event:'project:changed',callback:refresh}),[sdk,refresh]);
  useEffect(()=>sdk.subscribe({event:'realtime:connection',callback:event=>{if(event.reconnected)refresh();}}),[sdk,refresh]);
  useEffect(()=>{
    let cancelled=false;
    void rpc.call('thread_context',{threadId}).then(result=>{
      if(cancelled)return;
      setInfo(result&&result.projectId===projectId?{threadId,...result}:null);
    },()=>{if(!cancelled)setInfo(null);});
    return ()=>{cancelled=true;};
  },[threadId,projectId,environment?.id,epoch,rpc]);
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
  if(info?.threadId!==threadId)return null;
  return <div className="ps-context">
    <button type="button" aria-expanded={open} onClick={()=>setOpen(!open)}>
      {info.spaceName} / {info.scope==='space'?'Общие треды':info.projectName}
      {info.hostName&&' · '+info.hostName}{info.branchName&&' · '+info.branchName} {open?'▴':'▾'}
    </button>
    {open&&<div>
      <code>{info.path??'Без рабочей папки'}</code>
      {info.contextGroup&&<span>ai-workspace · {info.contextGroup}</span>}
      {environment?.id&&<span>{status} <button type="button" onClick={refresh}>Проверить</button></span>}
      <button type="button" onClick={()=>navigate.toPluginPanel('spaces',{subPath:info.spaceId})}>Открыть пространство</button>
    </div>}
  </div>;
}
