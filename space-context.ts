import {folderIdentity,folderFlavor} from './folder-project.ts';
import { contextForSpace, spaceSchema,type Space,type Project } from './model.ts';
import { workspaceRoots } from './workspace-model.ts';

/** Explicit thread placement wins. Legacy project threads inherit only an unambiguous space. */
export function contextSpace(spaces:Space[],metadata:Record<string,unknown>,projectId:string,requested?:string){
  if(metadata.spaceId===null)throw new Error('Тред находится вне пространств. Сначала переместите его в пространство.');
  const snapshot=spaceSchema.safeParse(metadata.spaceSnapshot);
  const bound=typeof metadata.spaceId==='string'?metadata.spaceId:snapshot.success?snapshot.data.id:undefined;
  if(bound&&requested&&bound!==requested)throw new Error('Тред привязан к другому пространству. Используйте перенос для смены контекста.');
  const candidates=spaces.filter(s=>s.projectIds.includes(projectId));
  const id=bound??requested??(candidates.length===1?candidates[0]!.id:undefined);
  const space=candidates.find(s=>s.id===id);
  if(!space)throw new Error(id?'Пространство недоступно для проекта треда.':`Выберите spaceId: ${candidates.map(s=>`${s.name} (${s.id})`).join(', ')||'проект не добавлен в пространство'}`);
  return space;
}
export function contextRoots(space:Space,projects:Project[],hostId:string,projectId?:string,environment?:string|WorkEnvironment|null){
  if(typeof environment==='object'&&environment&&environment.hostId!==hostId)throw new Error('Рабочая среда на другом устройстве.');
  const selected=projectId??space.primaryProjectId;
  const active=environment?activeContext(space,projects,selected,typeof environment==='string'?{hostId,path:environment}:environment):{space,projects};
  const roots=workspaceRoots(active.space,active.projects,hostId);
  const primary=active.projects.find(p=>p.id===selected)?.sources.find(s=>s.hostId===hostId)?.path;
  return primary?[...roots.filter(r=>r.path===primary),...roots.filter(r=>r.path!==primary)]:roots;
}

export type WorkEnvironment={
  hostId:string;
  path:string|null;
  additionalPaths?:readonly {path:string;replaces:string|null}[];
  environmentProviderId?:string|null;
  environmentProviderSelection?:{inputs:unknown}|null;
};

export function activeContext(space:Space,projects:Project[],projectId:string,env:WorkEnvironment){
  if(!env.path)throw new Error('Рабочая папка недоступна.');
  const replacements=new Map<string,string>();
  for(const entry of env.additionalPaths??[]){
    if(!entry.replaces)continue;
    const source=folderIdentity(entry.replaces);
    if(!entry.path||!folderFlavor(entry.path).isAbsolute(entry.path)||
        (replacements.has(source)&&replacements.get(source)!==entry.path))
      throw new Error('Некорректная замена рабочей папки BB.');
    replacements.set(source,entry.path);
  }
  const input=env.environmentProviderSelection?.inputs;
  if(env.environmentProviderId==='git-worktree'&&input&&typeof input==='object'&&'folders' in input){
    if(!Array.isArray(input.folders)||input.folders.some(path=>typeof path!=='string'||!replacements.has(folderIdentity(path))))
      throw new Error('Дополнительный worktree пока недоступен. Проверьте рабочую среду BB.');
  }
  const hostId=env.hostId;
  const swap=(source:{path:string;hostId:string})=>{
    if(source.hostId!==hostId)return source;
    const path=replacements.get(folderIdentity(source.path));
    return path?{...source,path}:source;
  };
  const active=projects.map(p=>({...p,sources:p.id===projectId
    ?[{hostId,path:env.path!},...p.sources.filter(s=>s.hostId!==hostId)]
    :p.sources.map(swap)}));
  return {space:{...space,folders:space.folders.map(swap)},projects:active};
}

export function environmentMap(space:Space,projects:Project[],projectId:string,env:WorkEnvironment){
  const active=activeContext(space,projects,projectId,env);
  return contextForSpace(active.space,active.projects,projectId,env.hostId).instructions;
}
