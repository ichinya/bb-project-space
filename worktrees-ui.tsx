import {useEffect,useState} from 'react';
import {experimental_NewThreadComposer as Composer,useSdk,type NewThreadRequest} from '@get-bb/plugin-sdk/app';
import {profileSeeds,type Profile} from './profiles.ts';
import type {Project} from './model.ts';
import {workingFolders,relatedProjects,withWorktrees,pathKey} from './worktrees.ts';

type Props={primary:string;projects:Project[];hosts:{id:string;name:string}[];profile?:Profile;
  draftKey:string;onSubmit:(request:NewThreadRequest)=>Promise<void>};
type Folders=Awaited<ReturnType<typeof workingFolders>>;

export function SpaceComposer({primary,projects,hosts,profile,draftKey,onSubmit}:Props){
  const sdk=useSdk();
  const sources=projects.find(p=>p.id===primary)?.sources??[];
  const [multi,setMulti]=useState(false);
  const [hostId,setHostId]=useState(profile?.hostId??sources[0]?.hostId??'');
  const [loaded,setLoaded]=useState<Folders|null>(null);
  const [error,setError]=useState(''),[busy,setBusy]=useState(false);
  const [revision,setRevision]=useState(0);
  const [selected,setSelected]=useState<string[]>([]);
  const [pendingAdd,setPendingAdd]=useState<{name:string;path:string}|null>(null);
  const [pendingRemove,setPendingRemove]=useState<{name:string;path:string;folderId:string;projectId?:string}|null>(null);
  const canRemove=typeof sdk.projects.sources.experimental_folders?.remove==='function';
  const choices=relatedProjects(primary,projects,hostId,loaded?.folders??[]);
  const chosen=choices.flatMap(c=>selected.includes(c.id)&&c.registered?[{id:c.id,path:c.registered}]:[]);
  useEffect(()=>{
    if(!multi)return;
    let cancelled=false;
    setError('');setLoaded(null);
    void workingFolders(sdk,primary,hostId).then(r=>{if(!cancelled)setLoaded(r);},e=>{if(!cancelled)setError(String(e));});
    return ()=>{cancelled=true;};
  },[primary,hostId,sdk,multi,revision]);
  function reset(){
    setSelected([]);setError('');setPendingAdd(null);setPendingRemove(null);setLoaded(null);
  }
  async function addFolder(){
    if(!loaded||!pendingAdd||busy)return;
    setBusy(true);setError('');
    try{
      await sdk.projects.sources.experimental_folders.add({projectId:primary,sourceId:loaded.source.id,path:pendingAdd.path});
      setPendingAdd(null);setRevision(n=>n+1);
    }catch(cause){setError(String(cause));}
    finally{setBusy(false);}
  }
  async function removeFolder(){
    if(!loaded||!pendingRemove||busy||!canRemove)return;
    setBusy(true);setError('');
    try{
      await sdk.projects.sources.experimental_folders.remove({projectId:primary,sourceId:loaded.source.id,folderId:pendingRemove.folderId});
      if(pendingRemove.projectId)setSelected(prev=>prev.filter(id=>id!==pendingRemove.projectId));
      setPendingRemove(null);setRevision(n=>n+1);
    }catch(cause){setError(String(cause));}
    finally{setBusy(false);}
  }
  async function submit(request:NewThreadRequest){
    if(!multi)return onSubmit(request);
    if(!loaded||busy||pendingAdd||pendingRemove||chosen.length!==selected.length)
      throw new Error('Проверьте рабочие папки и завершите выбор репозиториев.');
    const ready=await withWorktrees(request,sdk,{projectId:primary,hostId,sourceId:loaded.source.id,chosen});
    await onSubmit(ready);
  }
  const seeds=profileSeeds(multi?{...profile,id:profile?.id??'',name:'',environment:'git-worktree'}:profile,multi?hostId:undefined);
  return <>
    {projects.length>1&&sources.length>0&&<label className="ps-check">
      <input type="checkbox" checked={multi} disabled={busy} onChange={e=>{reset();setMulti(e.target.checked);}}/>
      <span>Несколько worktree<small>Выбрать репозитории для изолированной работы на одной ветке</small></span>
    </label>}
    {multi&&<fieldset className="ps-worktrees">
      <legend>Рабочие копии</legend>
      <label>Устройство для worktree<select value={hostId} disabled={busy} onChange={e=>{reset();setHostId(e.target.value);}}>
        {sources.map(s=><option key={s.hostId} value={s.hostId}>{hosts.find(h=>h.id===s.hostId)?.name??s.hostId}</option>)}
      </select></label>
      <p className="ps-muted">BB создаст отдельные рабочие копии для основного и отмеченных Git-репозиториев. Остальные рабочие папки BB могут быть доступны для записи в исходной папке.</p>
      {loaded?<><strong>{projects.find(p=>p.id===primary)?.name} · основной worktree</strong>
        {choices.map(c=><div key={c.id} className="ps-worktree-item">
          <label className="ps-check">
            <input type="checkbox" disabled={!c.registered||busy} checked={!!c.registered&&selected.includes(c.id)}
              onChange={e=>setSelected(e.target.checked?[...selected,c.id]:selected.filter(id=>id!==c.id))}/>
            <span>{c.name}<small>{!c.path?'Нет на устройстве':c.registered?(selected.includes(c.id)?'Отдельный worktree':'Общая рабочая папка BB'):'Справочный контекст'}</small></span>
          </label>
          {c.path&&!c.registered&&<button type="button" disabled={busy} onClick={()=>{setPendingRemove(null);setPendingAdd({name:c.name,path:c.path!});}}>Подключить…</button>}
          {c.registered&&c.folderId&&canRemove&&<button type="button" disabled={busy} onClick={()=>{setPendingAdd(null);setPendingRemove({name:c.name,path:c.registered!,folderId:c.folderId!,projectId:c.id});}}>Отключить…</button>}
        </div>)}
        {loaded.folders.filter(f=>!choices.some(c=>c.registered&&pathKey(c.registered)===pathKey(f.path))).map(f=>
          <div key={f.id} className="ps-worktree-item">
            <span className="ps-muted">Другая рабочая папка BB · <code>{f.path}</code></span>
            {canRemove&&<button type="button" disabled={busy} onClick={()=>{setPendingAdd(null);setPendingRemove({name:f.path,path:f.path,folderId:f.id});}}>Отключить…</button>}
          </div>)}
      </>:!error&&<p role="status">Загрузка папок…</p>}
      {pendingAdd&&<div className="ps-folder-confirm" role="group" aria-label="Подтверждение подключения">
        <strong>Подключить {pendingAdd.name} к проекту BB?</strong>
        <p><code>{pendingAdd.path}</code></p>
        <p>Папка останется в настройках проекта на этом устройстве. Другие чаты проекта могут получить доступ к записи со следующего хода. Отключение режима worktree этого не отменит.</p>
        <div className="ps-actions"><button type="button" disabled={busy} onClick={()=>setPendingAdd(null)}>Отмена</button>
          <button type="button" disabled={busy} onClick={()=>void addFolder()}>Добавить рабочую папку</button></div>
      </div>}
      {pendingRemove&&<div className="ps-folder-confirm" role="group" aria-label="Подтверждение отключения">
        <strong>Отключить рабочую папку {pendingRemove.name}?</strong>
        <p><code>{pendingRemove.path}</code></p>
        <p>Папка будет убрана из рабочих папок основного проекта BB на этом устройстве. Файлы на диске и сам проект сохранятся.</p>
        <div className="ps-actions"><button type="button" disabled={busy} onClick={()=>setPendingRemove(null)}>Отмена</button>
          <button type="button" disabled={busy} onClick={()=>void removeFolder()}>Отключить папку</button></div>
      </div>}
      {error&&<p role="alert" className="ps-error">{error}</p>}
      <div className="ps-actions"><span>Отдельных копий · {1+chosen.length}</span>
        <button type="button" disabled={busy} onClick={()=>{reset();setRevision(n=>n+1);}}>Обновить папки</button></div>
    </fieldset>}
    <Composer {...seeds} defaultProjectId={primary} draftKey={draftKey} onSubmit={submit}/>
  </>;
}
