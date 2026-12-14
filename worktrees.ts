import type {NewThreadRequest} from '@get-bb/plugin-sdk/app';
import type {PluginBrowserBbSdk} from '@get-bb/plugin-sdk';
import {launchHostId} from './launch.ts';
import type {Project} from './model.ts';

export function pathKey(path:string){
  return /^(?:[a-z]:[\\/]|\\\\)/i.test(path)?path.toLowerCase().replaceAll('\\','/').replace(/\/+$/,''):path.replace(/\/+$/,'');
}

export async function workingFolders(sdk:Pick<PluginBrowserBbSdk,'projects'>,projectId:string,hostId:string) {
  const project=await sdk.projects.get({projectId});
  const source=project.sources.find(s=>s.hostId===hostId);
  if(!source)throw new Error('На устройстве нет основной папки проекта.');
  const api=sdk.projects.sources.experimental_folders;
  if(!api?.list)throw new Error('Эта версия BB не поддерживает дополнительные рабочие папки.');
  const folders=await api.list({projectId,sourceId:source.id});
  return {source,folders};
}

export function relatedProjects(primary:string,projects:Project[],hostId:string,registered:readonly {id?:string;path:string}[]){
  const byPath=new Map(registered.map(f=>[pathKey(f.path),f]));
  return projects.filter(p=>p.id!==primary).map(p=>{
    const path=p.sources.find(s=>s.hostId===hostId)?.path;
    const match=path?byPath.get(pathKey(path)):undefined;
    return {id:p.id,name:p.name,path,registered:match?.path,folderId:match?.id};
  });
}

/** Review the same device, source, paths and provider immediately before spawning. */
export async function withWorktrees(request:NewThreadRequest, sdk:Pick<PluginBrowserBbSdk,'projects'|'environments'>,
  plan:{projectId:string;hostId:string;sourceId:string;chosen:{id:string;path:string}[]}){
  const env=request.environment;
  if(request.projectId!==plan.projectId||await launchHostId(env,sdk)!==plan.hostId)
    throw new Error('Проект или устройство изменились. Проверьте выбор рабочих папок.');
  if(env.type!=='provider'||env.environmentProviderId!=='git-worktree')
    throw new Error('Для нескольких репозиториев выберите новый Worktree в BB.');
  const inputs=env.inputs??{};
  if(typeof inputs!=='object'||Array.isArray(inputs)||('kind' in inputs&&inputs.kind==='existing'))
    throw new Error('Нужен новый worktree. Существующая среда не будет изменена.');
  if(!plan.chosen.length)throw new Error('Отметьте хотя бы один дополнительный репозиторий или выключите режим нескольких worktree.');
  const {source,folders}=await workingFolders(sdk,plan.projectId,plan.hostId);
  if(source.id!==plan.sourceId)throw new Error('Изменилась основная папка. Обновите список.');
  const paths=new Map(folders.map(f=>[pathKey(f.path),f.path]));
  const selected=new Set<string>();
  for(const item of plan.chosen){
    const current=(await sdk.projects.get({projectId:item.id})).sources.find(s=>s.hostId===plan.hostId);
    const path=paths.get(pathKey(item.path));
    if(!current||!path||pathKey(current.path)!==pathKey(item.path))
      throw new Error('У проекта изменилась рабочая папка. Обновите список.');
    selected.add(path);
  }
  // Respect folders chosen in BB's native provider inputs as well.
  for(const path of Array.isArray(inputs.folders)?inputs.folders:[]){
    if(typeof path!=='string'||!paths.has(pathKey(path)))throw new Error('Проверьте папки, выбранные в BB.');
    selected.add(paths.get(pathKey(path))!);
  }
  if(selected.size>64)throw new Error('BB поддерживает до 64 дополнительных worktree.');
  return {...request,environment:{...env,inputs:{...inputs,folders:[...selected]}}};
}
