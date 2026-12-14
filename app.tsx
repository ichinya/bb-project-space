import { useCallback, useEffect, useRef, useState } from 'react';
import { definePluginApp, useRpc, useRealtime, useSdk, useBbNavigate, type NewThreadRequest, type PluginNavPanelProps } from '@get-bb/plugin-sdk/app';
import type { rpcContract } from './server';
import type { Space, Project } from './model';
import { threadMetadata, type ThreadScope } from './threads';
import { SpaceThreadSidebar, ThreadRows, useGroupedThreads } from './thread-ui';
import './style.css';
import { WorkspaceSettings } from './workspace-ui.tsx';
import { AddFolderProject } from './add-folder-project.tsx';
import { FolderBrowser } from './folder-browser.tsx';
import { AttentionBellIcon, AttentionFooterCounter, AttentionFooterTray } from './attention-ui.tsx';
import {ContextHeader} from './context-ui.tsx';
import {ProfileSettings,NotificationStatus} from './profiles-ui.tsx';
import {SpaceComposer} from './worktrees-ui.tsx';
import {defaultProfile} from './profiles.ts';
import { launchHostId } from './launch.ts';
import { registerThreadTransferActions } from './thread-transfer-ui.tsx';
import { RepowiseSettings } from './repowise-ui.tsx';
import { SettingsSection } from './settings-section.tsx';
import { AgentSettings } from './agent-settings.tsx';
import { PagePreview } from './page-preview-ui.tsx';
import { BrowserComplete } from './browser-complete-ui.tsx';
import { ProjectActions } from './project-actions-ui.tsx';
import { Dialog, DialogContent, DialogDescription, DialogHeader, DialogTitle } from './components/ui/dialog.tsx';
type Catalog={spaces:Space[];projects:Project[];hosts:{id:string;name:string}[];revision:number;workspaceFolderCounts:Record<string,Record<string,number>>};
const empty=(projectId:string):Space=>({id:crypto.randomUUID(),name:'',projectIds:projectId?[projectId]:[],primaryProjectId:projectId,folders:[],instructions:'',contextGroup:''});
function SpacesPage({subPath}:PluginNavPanelProps){
  const rpc=useRpc<typeof rpcContract>(),sdk=useSdk(),navigate=useBbNavigate();
  const [data,setData]=useState<Catalog|null>(null),[selected,setSelected]=useState<string|null>(null),[draft,setDraft]=useState<Space|null>(null);
  const [editing,setEditing]=useState(false),[editRevision,setEditRevision]=useState(0),[launch,setLaunch]=useState(false),[primary,setPrimary]=useState('');
  const [error,setError]=useState(''),[busy,setBusy]=useState(false),[folderPath,setFolderPath]=useState(''),[folderHost,setFolderHost]=useState(''),[browsingFolder,setBrowsingFolder]=useState(false);
  const [launchScope,setLaunchScope]=useState<ThreadScope>('space'),[showArchived,setShowArchived]=useState(false);
  const [profileId,setProfileId]=useState<string|null>(null);
  const [composerRequest,setComposerRequest]=useState(0);
  const [projectSearch,setProjectSearch]=useState('');
  const [confirmRemove,setConfirmRemove]=useState<Space|null>(null);
  const composerRef=useRef<HTMLDivElement|null>(null);
  const appliedRoute=useRef<string|null>(null);
  const report=(e:unknown)=>setError(e instanceof Error?e.message:String(e));
  const refresh=useCallback(()=>{rpc.call('catalog').then(r=>{setData(r);setError('');},report);},[rpc]);
  useEffect(refresh,[refresh]);useRealtime('spaces-changed',refresh);useRealtime('catalog-changed',refresh);
  useEffect(()=>sdk.subscribe({event:'project:changed',callback:refresh}),[sdk,refresh]);
  useEffect(()=>sdk.subscribe({event:'realtime:connection',callback:event=>{if(event.reconnected)refresh();}}),[sdk,refresh]);
  const space=data?.spaces.find(s=>s.id===selected)??null,hosts=data?.hosts??[];
  useEffect(()=>{if(hosts.length&&!hosts.some(h=>h.id===folderHost))setFolderHost(hosts[0]!.id);},[hosts,folderHost]);
  const profile=space&&(profileId===null?defaultProfile(space,primary):space.preferences?.profiles.find(p=>p.id===profileId));
  const hostName=(id:string)=>hosts.find(h=>h.id===id)?.name??id;
  const savedDraft=data?.spaces.find(s=>s.id===draft?.id);
  const dirty=!!draft&&JSON.stringify(draft)!==JSON.stringify(savedDraft);
  const threadView=useGroupedThreads(data?.spaces??[],showArchived,'',false);
  const spaceThreads=threadView.grouped.spaces.find(group=>group.space.id===space?.id);
  const clearSubRoute=(targetSubPath?:string)=>{appliedRoute.current=null;if((subPath??'')!==(targetSubPath??''))navigate.toPluginPanel('spaces',{subPath:targetSubPath,replace:true});};
  useEffect(()=>{
    if(!data||!subPath||appliedRoute.current===subPath)return;
    let route:string[];try{route=subPath.split('/').filter(Boolean).map(decodeURIComponent);}catch{return;}
    const target=data.spaces.find(s=>s.id===route[0]);if(!target)return;
    appliedRoute.current=subPath;setSelected(target.id);
    if(route[1]==='settings'){setDraft(structuredClone(target));setProjectSearch('');setEditing(true);setLaunch(false);setEditRevision(data.revision);setError('');return;}
    setEditing(false);
    const projectId=route[1]==='project'&&target.projectIds.includes(route[2]??'')?route[2]!:target.primaryProjectId;
    setProfileId(null);setPrimary(projectId);setLaunchScope(route[1]==='project'?'project':'space');setLaunch(route[1]==='common'||route[1]==='project');setComposerRequest(value=>value+1);
  },[subPath,data]);
  useEffect(()=>{if(launch&&!editing)composerRef.current?.scrollIntoView({block:'start',behavior:'auto'});},[launch,editing,primary,launchScope,selected,composerRequest]);
  const openComposer=(projectId:string,scope:ThreadScope)=>{setProfileId(null);setPrimary(projectId);setLaunchScope(scope);setLaunch(true);setComposerRequest(value=>value+1);};
  const closeComposer=()=>{setLaunch(false);if(space)clearSubRoute(space.id);};
  const edit=(s:Space)=>{setDraft(structuredClone(s));setProjectSearch('');setEditing(true);setLaunch(false);setEditRevision(data?.revision??0);setError('');};
  const closeEditing=()=>{setEditing(false);if(selected)clearSubRoute(selected);else clearSubRoute();};
  const select=(s:Space)=>{setSelected(s.id);setPrimary(s.primaryProjectId);setEditing(false);setLaunch(false);setError('');clearSubRoute(s.id);};
  const save=async()=>{if(!draft)return;setBusy(true);setError('');try{const payload=structuredClone(draft);
    if(payload.preferences)for(const id of Object.keys(payload.preferences.projects))if(!payload.projectIds.includes(id))delete payload.preferences.projects[id];
    const s=await rpc.call('save',{space:payload,revision:editRevision});const catalog=await rpc.call('catalog');setData(catalog);setEditRevision(catalog.revision);setDraft(structuredClone(s));setSelected(s.id);setPrimary(s.primaryProjectId);}catch(e){report(e);}finally{setBusy(false);}};
  const submit=async(request:NewThreadRequest)=>{if(!space)throw new Error('Выберите пространство.');setError('');try{
    if(!space.projectIds.includes(request.projectId))throw new Error('В композере выбран проект вне этого пространства. Выберите проект пространства.');
    const hostId=await launchHostId(request.environment,sdk);
    const context=await rpc.call('context',{id:space.id,projectId:request.projectId,hostId});
    const env=request.environment;
    const multi=env.type==='provider'&&env.environmentProviderId==='git-worktree'&&env.inputs&&typeof env.inputs==='object'
      &&'folders' in env.inputs&&Array.isArray(env.inputs.folders)&&env.inputs.folders.length>0;
    const instructions=multi?'Resolve active worktrees from the BB environment and Repowise context before using project paths.':context.instructions;
    const thread=await sdk.threads.spawn({...request,pluginMetadata:threadMetadata(space,launchScope,instructions)});
    navigate.toThread(thread.id);setLaunch(false);
  }catch(e){report(e);throw e;}};
  const composer=launch&&space&&data?<section className="ps-composer" aria-label="Новый чат"><div className="ps-composer-header"><h3>{launchScope==='space'?'Общий тред пространства':'Тред проекта'} {launchScope==='space'?space.name:data.projects.find(project=>project.id===primary)?.name}</h3></div><p className="ps-muted">Основной проект можно изменить в композере. Для изоляции выберите штатный worktree BB. Для связанных проектов выберите дополнительные рабочие копии ниже.</p>
    {!!space.preferences?.profiles.length&&<label>Профиль запуска<select value={profile?.id??''} onChange={e=>setProfileId(e.target.value)}>
      <option value="">Настройки BB</option>{space.preferences.profiles.map(p=><option key={p.id} value={p.id}>{p.name}</option>)}
    </select></label>}
    {profile?.hostId&&!data.projects.find(p=>p.id===primary)?.sources.some(s=>s.hostId===profile.hostId)?
      <p role="alert">Устройство профиля недоступно для этого проекта. Выберите другой профиль или настройки BB.</p>:
      <SpaceComposer key={space.id+primary+launchScope+(profile?.id??'')} primary={primary} hosts={hosts}
        projects={data.projects.filter(p=>space.projectIds.includes(p.id))} profile={profile??undefined}
        draftKey={'space-'+space.id+'-'+primary+'-'+launchScope+(profile?'-'+profile.id:'')} onSubmit={submit}/>}
    </section>:null;
  return <div className="ps-root"><header className="ps-header"><div><span className="ps-kicker">PROJECT SPACES</span><h1>Работа в контексте проекта</h1><p>Связанные проекты и папки в одном пространстве. Чаты и Git остаются в BB.</p></div><button onClick={()=>edit(empty(data?.projects[0]?.id??''))} disabled={!data}>Создать пространство</button></header>
  {error&&<div role="alert" className="ps-error">{error}</div>}
  {!data?<p role="status">Загрузка…</p>:<div className="ps-layout"><aside><button onClick={refresh}>Обновить</button>{data.spaces.map(s=><button key={s.id} aria-current={selected===s.id?'page':undefined} className="ps-space" onClick={()=>select(s)}><strong>{s.name}</strong><small>Проекты: {s.projectIds.length} · Папки: {s.folders.length}</small></button>)}{!data.spaces.length&&<p className="ps-muted">Создайте пространство и добавьте существующие проекты BB.</p>}</aside><main>
  {editing&&draft?<form className="ps-settings-form" key={draft.id} onSubmit={e=>{e.preventDefault();void save();}}>
    <div className="ps-settings-toolbar"><h2>{savedDraft?'Настройки пространства':'Новое пространство'}</h2><div className="ps-actions ps-save-actions"><button type="submit" disabled={busy||!dirty||!draft.name.trim()||!draft.projectIds.length}>{busy?'Сохранение…':'Сохранить настройки'}</button><button type="button" disabled={busy} onClick={closeEditing}>{dirty?'Отмена':'Закрыть настройки'}</button></div></div>
    <div className={dirty?'ps-save-required':'ps-save-ready'} role="status"><strong>{dirty?'Сначала сохраните настройки.':'Настройки сохранены.'}</strong><span>{dirty?'Выберите проекты, папки и группу, затем нажмите «Сохранить настройки». После этого можно инициализировать папки и подготовить индексы.':'Раскройте нужную интеграцию, чтобы установить CLI, настроить папки или обновить индексы.'}</span></div>
    <label>Название<input autoFocus required maxLength={100} value={draft.name} onChange={e=>setDraft({...draft,name:e.target.value})}/></label>
    <SettingsSection title="Проекты" summary={'Выбрано: '+draft.projectIds.length+' · основной: '+(data.projects.find(p=>p.id===draft.primaryProjectId)?.name??'не выбран')} defaultOpen={!savedDraft}>
      <label>Найти проект<input type="search" placeholder="Название или путь" value={projectSearch} onChange={event=>setProjectSearch(event.target.value)}/></label>
      {!data.projects.length&&<p className="ps-muted">Добавьте первый проект из папки на вашем устройстве.</p>}
      <div className="ps-settings-list ps-project-options">{draft.projectIds.filter(id=>!data.projects.some(p=>p.id===id)&&('недоступный проект '+id).toLowerCase().includes(projectSearch.trim().toLowerCase())).map(id=><label className="ps-check" key={id}><input type="checkbox" checked onChange={()=>{const ids=draft.projectIds.filter(candidate=>candidate!==id);setDraft({...draft,projectIds:ids,primaryProjectId:ids.includes(draft.primaryProjectId)?draft.primaryProjectId:ids[0]??''});}}/><span>Недоступный проект <small><code>{id}</code></small></span></label>)}{data.projects.filter(p=>(p.name+' '+p.sources.map(source=>source.path).join(' ')).toLowerCase().includes(projectSearch.trim().toLowerCase())).sort((a,b)=>Number(draft.projectIds.includes(b.id))-Number(draft.projectIds.includes(a.id))||a.name.localeCompare(b.name)).map(p=><label className="ps-check" key={p.id}><input type="checkbox" checked={draft.projectIds.includes(p.id)} onChange={e=>{const ids=e.target.checked?[...draft.projectIds,p.id]:draft.projectIds.filter(id=>id!==p.id);setDraft({...draft,projectIds:ids,primaryProjectId:ids.includes(draft.primaryProjectId)?draft.primaryProjectId:ids[0]??''});}}/><span>{p.name}<small>{p.sources.map(s=>s.path).join(' · ')}</small></span></label>)}</div>
      <label>Основной проект<select required value={draft.primaryProjectId} onChange={e=>setDraft({...draft,primaryProjectId:e.target.value})}>{draft.projectIds.map(id=><option key={id} value={id}>{data.projects.find(p=>p.id===id)?.name??id}</option>)}</select></label>
      <AddFolderProject key={draft.id} hosts={hosts} onBusy={setBusy} onCreated={project=>{setData(current=>current?{...current,projects:[...current.projects.filter(p=>p.id!==project.id),project]}:current);setDraft(current=>current?.id===draft.id?{...current,projectIds:[...new Set([...current.projectIds,project.id])],primaryProjectId:current.primaryProjectId||project.id}:current);}}/>
    </SettingsSection>
    <ProfileSettings space={draft} hosts={hosts} projects={data.projects} onChange={setDraft}/>
    <NotificationStatus/>
    <SettingsSection title="Дополнительные папки" summary={draft.folders.length?'Папок: '+draft.folders.length:'Не добавлены'}>
      <p className="ps-muted">Справочные пути на выбранном устройстве. Доступ агента определяется разрешениями BB.</p>
      <div className="ps-settings-list">{draft.folders.map((f,i)=><div className="ps-folder" key={`${f.hostId}:${f.path}:${i}`}><span className="ps-badge ps-host-badge">{hostName(f.hostId)}</span><code>{f.path}</code><button type="button" aria-label={'Убрать '+f.path} onClick={()=>setDraft({...draft,folders:draft.folders.filter((_,n)=>i!==n)})}>Убрать</button></div>)}</div>
      <div className="ps-folder"><select aria-label="Устройство папки" value={folderHost||hosts[0]?.id||''} onChange={e=>{setFolderHost(e.target.value);setBrowsingFolder(false);}}>{hosts.map(h=><option key={h.id} value={h.id}>{h.name}</option>)}</select><input aria-label="Путь дополнительной папки" placeholder="Путь к папке" value={folderPath} onChange={e=>setFolderPath(e.target.value)}/><button type="button" disabled={!(folderHost||hosts[0]?.id)} onClick={()=>setBrowsingFolder(v=>!v)}>{browsingFolder?'Скрыть выбор':'Выбрать папку…'}</button><button type="button" disabled={!folderPath.trim()} onClick={()=>{setDraft({...draft,folders:[...draft.folders,{hostId:folderHost||hosts[0]?.id||'',path:folderPath.trim()}]});setFolderPath('');setBrowsingFolder(false);}}>Добавить</button></div>
      {browsingFolder&&(folderHost||hosts[0]?.id)&&<FolderBrowser hostId={folderHost||hosts[0]!.id} initialPath={folderPath||undefined} onPick={picked=>{setFolderPath(picked);setBrowsingFolder(false);}} onCancel={()=>setBrowsingFolder(false)}/>}
    </SettingsSection>
    <SettingsSection title="Общий контекст" summary={(draft.instructions?'Инструкции добавлены':'Без инструкций')+' · группа: '+(draft.contextGroup||'не задана')}>
      <label>Общие инструкции<textarea rows={5} maxLength={12000} value={draft.instructions} onChange={e=>setDraft({...draft,instructions:e.target.value})} placeholder="Связи проектов, общие соглашения, порядок проверок"/></label>
      <label>Группа ai-workspace <span className="ps-muted">необязательно</span><input maxLength={100} value={draft.contextGroup} onChange={e=>setDraft({...draft,contextGroup:e.target.value})} placeholder="aifhub"/></label><p className="ps-muted">Группа будет создана при инициализации папок, если её ещё нет.</p>
    </SettingsSection>
    {savedDraft&&<><AgentSettings key={draft.id+'-agents'} space={draft} dirty={dirty} hosts={hosts} revision={data.revision} onHosts={agentsHosts=>setDraft({...draft,agentsHosts})}/><WorkspaceSettings key={draft.id+'-workspace'} id={draft.id} group={savedDraft.contextGroup} hosts={hosts} folderCounts={data.workspaceFolderCounts?.[draft.id]} revision={data.revision} dirty={dirty}/><RepowiseSettings key={draft.id+'-repowise'} id={draft.id} hosts={hosts} revision={data.revision} dirty={dirty} autoRefresh={draft.repowiseAutoRefresh!==false} onAutoRefresh={value=>setDraft({...draft,repowiseAutoRefresh:value})}/></>}
  </form>:space?<>
  <div className="ps-detail-header"><div><h2>{space.name}</h2><p className="ps-muted">{space.contextGroup?`Общий контекст: ${space.contextGroup}`:'Контекст из настроек пространства'}</p></div><div className="ps-actions ps-compose-actions" ref={launch&&launchScope==='space'?composerRef:undefined}><button onClick={()=>openComposer(space.primaryProjectId,'space')}>Новый чат пространства</button>{launch&&launchScope==='space'&&<button onClick={closeComposer}>Закрыть</button>}<button onClick={()=>edit(space)}>Настройки</button></div></div>
  {launchScope==='space'&&composer}
  <div className="ps-thread-filter"><label><input type="checkbox" checked={showArchived} onChange={event=>setShowArchived(event.target.checked)}/> Показать архивные треды</label></div>
  {threadView.error&&<p role="alert" className="ps-error">{threadView.error} <button onClick={threadView.retry}>Повторить</button></p>}
  <section className="ps-common-threads"><h3>Общие треды пространства</h3>{!threadView.ready?<p role="status" className="ps-muted">Загрузка тредов…</p>:spaceThreads?.common.length?<ThreadRows key={space.id} nodes={spaceThreads.common}/>:<p className="ps-muted">Общих тредов пока нет.</p>}</section>
  <div className="ps-projects">{space.projectIds.map(id=>{const p=data.projects.find(p=>p.id===id),isComposerHere=launch&&launchScope==='project'&&primary===id;return <section key={id} className="ps-project-card"><div className="ps-project-card-heading"><strong>{p?.name??'Недоступный проект'}</strong>{id===space.primaryProjectId&&<span className="ps-badge">Основной</span>}{p&&<ProjectActions project={p} onRenamed={refresh}/>}</div>{p?.sources.map(s=><code key={s.hostId}>{s.path}</code>)}<div className="ps-actions ps-compose-actions ps-project-compose-actions" ref={isComposerHere?composerRef:undefined}><button onClick={()=>openComposer(id,'project')}>Новый чат здесь</button>{isComposerHere&&<button onClick={closeComposer}>Закрыть</button>}</div>{isComposerHere&&composer}{threadView.ready&&<div className="ps-project-threads"><ThreadRows key={space.id+'-'+id} nodes={spaceThreads?.projects.find(project=>project.projectId===id)?.threads??[]}/></div>}</section>;})}</div>
  {!!space.folders.length&&<section><h3>Дополнительные папки</h3>{space.folders.map((f,i)=><p key={`${f.hostId}:${f.path}:${i}`}><span className="ps-badge ps-host-badge">{hostName(f.hostId)}</span> <code>{f.path}</code></p>)}</section>}{space.instructions&&<section><h3>Общие инструкции</h3><p className="ps-pre">{space.instructions}</p></section>}<div className="ps-actions"><button disabled={busy} onClick={()=>setConfirmRemove(space)}>Убрать пространство</button></div>
  <Dialog open={!!confirmRemove} onOpenChange={open=>{if(!busy&&!open)setConfirmRemove(null);}}>
    <DialogContent className="ps-confirm-dialog">
      <DialogHeader><DialogTitle>Убрать пространство «{confirmRemove?.name}»?</DialogTitle><DialogDescription>Проекты, файлы и чаты сохранятся в BB.</DialogDescription></DialogHeader>
      <div className="ps-dialog-actions">
        <button type="button" disabled={busy} onClick={()=>setConfirmRemove(null)}>Отмена</button>
        <button type="button" className="ps-danger-button" disabled={busy} onClick={async()=>{if(!confirmRemove)return;setBusy(true);try{await rpc.call('remove',{id:confirmRemove.id,revision:data.revision});setSelected(null);setConfirmRemove(null);clearSubRoute();refresh();}catch(e){report(e);}finally{setBusy(false);}}}>{busy?'Удаление…':'Убрать пространство'}</button>
      </div>
    </DialogContent>
  </Dialog>
  </>:<div className="ps-welcome"><h2>Одно пространство для связанной работы</h2><p>Объедините проекты, выберите основной и добавьте общие инструкции. Один проект может входить в несколько пространств.</p><p className="ps-muted">Настройки хранятся в BB. Папки .bb/chats и копии истории не создаются.</p></div>}
  </main></div>}</div>;
}
export default definePluginApp(app=>{
  app.slots.messageDirective({id:'page-preview',component:PagePreview});
  app.slots.messageDirective({id:'browser-complete',component:BrowserComplete});
  registerThreadTransferActions(app);
  app.slots.experimental_threadHeaderRow?.({id:"context",component:ContextHeader});
  if(typeof app.experimental_sidebarFooter?.register==='function'){
    let bellIcon='BellDot';
    if(typeof app.experimental_icons?.register==='function'&&typeof app.slots.experimental_appOverlay==='function'){
      bellIcon='project-spaces/Bell';
      app.experimental_icons.register({name:bellIcon,component:AttentionBellIcon});
      app.slots.experimental_appOverlay({id:'attention-counter',component:AttentionFooterCounter});
    }
    app.experimental_sidebarFooter.register({
      kind:'disclosure',id:'attention',label:'Требуют внимания',icon:bellIcon,component:AttentionFooterTray,
    });
  }
  app.slots.navPanel({id:'spaces',title:'Project Spaces',icon:'Folder',path:'spaces',component:SpacesPage});
  app.slots.experimental_threadList({id:'spaces',title:'Project Spaces',description:'Пространства → общие треды и проекты → треды проектов',component:SpaceThreadSidebar});
});
