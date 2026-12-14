import {useEffect,useCallback,useState} from 'react';
import type {rpcContract} from './server.ts';
import { useRpc,useRealtime,experimental_ProviderModelPicker as ModelPicker, experimental_useProviders as useProviders } from '@get-bb/plugin-sdk/app';
import type { Space,Project } from './model.ts';
import { presets, type Profile,type Preferences,type Level,type PermissionMode } from './profiles.ts';
import { SettingsSection } from './settings-section.tsx';

type Host={id:string;name:string};
type Props={space:Space;projects:Project[];hosts:Host[];onChange:(space:Space)=>void};
export function ProfileSettings({space,projects,hosts,onChange}:Props) {
  const prefs:Preferences=space.preferences??{profiles:[],defaults:{},projects:{}};
  const {providers}=useProviders();
  const [selected,setSelected]=useState(''),[scope,setScope]=useState('');
  const current=prefs.profiles.find(p=>p.id===selected)??prefs.profiles[0];
  const projectId=space.projectIds.includes(scope)?scope:'';
  const values=projectId?prefs.projects[projectId]??{}:prefs.defaults;
  const save=(patch:Partial<Preferences>)=>onChange({...space,preferences:{...prefs,...patch}});
  const defaults=(patch:Preferences['defaults'])=>{
    const next={...values,...patch};
    save(projectId?{projects:{...prefs.projects,[projectId]:next}}:{defaults:next});
  };
  function add(template:Omit<Profile,'id'>){
    const profile={...template,id:crypto.randomUUID()};
    save({profiles:[...prefs.profiles,profile]});setSelected(profile.id);
  }
  function update(patch:Partial<Profile>){
    save({profiles:prefs.profiles.map(p=>p===current?{...p,...patch}:p)});
  }
  function remove(){
    if(!current)return;
    const clean=(v:Preferences['defaults'])=>v.profileId===current.id?{notifications:v.notifications}:v;
    save({profiles:prefs.profiles.filter(p=>p!==current),defaults:clean(prefs.defaults),
      projects:Object.fromEntries(Object.entries(prefs.projects).map(([id,v])=>[id,clean(v)]))});
    setSelected('');
  }
  return <SettingsSection className="ps-preferences" title="Профили и уведомления" summary={'Профилей: '+prefs.profiles.length}>
    <div className="ps-actions">{presets.map(preset=>
      <button key={preset.name} type="button" disabled={prefs.profiles.length>=12} onClick={()=>add(preset)}>+ {preset.name}</button>)}</div>
    {current&&<fieldset className="ps-profile">
      <legend>Редактирование профиля</legend>
      <label>Профиль<select value={current.id} onChange={e=>setSelected(e.target.value)}>
        {prefs.profiles.map(p=><option key={p.id} value={p.id}>{p.name}</option>)}</select></label>
      <label>Название профиля<input required value={current.name} maxLength={80} onChange={e=>update({name:e.target.value})}/></label>
      <label>Устройство<select value={current.hostId??''} onChange={e=>update({hostId:e.target.value||undefined})}>
        <option value="">Выбор в BB</option>{hosts.map(h=><option key={h.id} value={h.id}>{h.name}</option>)}</select></label>
      <label>Среда<select value={current.environment??''} onChange={e=>update({environment:e.target.value as Profile['environment']||undefined})}>
        <option value="">{current.hostId?'Папка на устройстве':'Выбор в BB'}</option>
        <option value="project-checkout">Папка проекта</option><option value="git-worktree">Новый worktree</option></select></label>
      <label>Права доступа<select value={current.permissionMode??''} onChange={e=>update({permissionMode:(e.target.value||undefined) as PermissionMode|undefined})}>
        <option value="">Выбор в BB</option>
        <option value="accept-edits">Подтверждать правки (accept-edits)</option>
        <option value="auto">Авто (auto)</option>
        <option value="full">Полный доступ (full)</option></select></label>
      <div className="ps-actions">
        <span className="ps-muted">{current.model?'Модель':'Модель из BB'}</span>
        <ModelPicker value={current.model??{providerId:providers[0]?.id??'',model:'',reasoningLevel:''}}
          routing={current.hostId?{kind:'host',hostId:current.hostId}:space.primaryProjectId?{kind:'project',projectId:space.primaryProjectId}:undefined}
          onChange={model=>update({model})}/>
        <button type="button" disabled={!current.model} onClick={()=>update({model:undefined})}>Сбросить модель</button>
      </div>
      <label>Шаблон первого сообщения<textarea rows={3} maxLength={4000} value={current.prompt??''} onChange={e=>update({prompt:e.target.value})}/></label>
      <button type="button" onClick={remove}>Убрать профиль</button>
    </fieldset>}
    <div className="ps-defaults">
    <label>Область настроек<select value={projectId} onChange={e=>setScope(e.target.value)}>
      <option value="">Всё пространство</option>{space.projectIds.map(id=><option key={id} value={id}>{projects.find(p=>p.id===id)?.name??id}</option>)}</select></label>
    <label>Профиль по умолчанию<select value={values.profileId??''} onChange={e=>defaults({profileId:e.target.value||undefined})}>
      <option value="">{projectId?'Как в пространстве':'Настройки BB'}</option>{prefs.profiles.map(p=><option key={p.id} value={p.id}>{p.name}</option>)}</select></label>
    <label>Уведомления<select value={values.notifications??'inherit'} onChange={e=>defaults({notifications:e.target.value as Level})}>
      <option value="inherit">{projectId?'Как в пространстве':'Настройки BB'}</option>
      <option value="all">Все события</option><option value="input-only">Только запросы ввода</option><option value="muted">Без уведомлений</option></select></label>
    </div>
    <p className="ps-muted">Правила применяются к привязанным чатам через Push notifications. Личный выбор в меню чата сохраняется. Ограничения родительского чата действуют и для дочерних.</p>
  </SettingsSection>;
}

export function NotificationStatus(){
  const rpc=useRpc<typeof rpcContract>();
  const [error,setError]=useState('');
  const refresh=useCallback(()=>{
    void rpc.call('notification_status').then(r=>setError(r.error),e=>setError(String(e)));
  },[rpc]);
  useEffect(refresh,[refresh]);
  useRealtime('notification-status',refresh);
  if(!error)return null;
  return <p role="alert">{error} <button type="button" onClick={()=>void rpc.call('notification_retry').catch(e=>setError(String(e)))}>Повторить</button></p>;
}
