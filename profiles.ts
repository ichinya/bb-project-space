import {z} from 'zod';
import type {NewThreadRequest} from '@get-bb/plugin-sdk/app';
import type {Space} from './model.ts';

const id=z.string().min(1).max(200);
export const permissionModeSchema=z.enum(['accept-edits','auto','full']);
export type PermissionMode=z.infer<typeof permissionModeSchema>;
const profileSchema=z.object({
  id:z.string().uuid(),name:z.string().trim().min(1).max(80),
  hostId:id.optional(), environment:z.enum(['git-worktree','project-checkout']).optional(),
  permissionMode:permissionModeSchema.optional(),
  model:z.object({providerId:id,model:id,reasoningLevel:z.string().max(80),serviceTier:id.optional()}).optional(),
  prompt:z.string().max(4000).optional(),
});
export const levelSchema=z.enum(['inherit','input-only','all','muted']);
const defaults=z.object({profileId:z.string().uuid().optional(),notifications:levelSchema.optional()});
export const preferencesSchema=z.object({
  profiles:z.array(profileSchema).max(12),
  defaults,
  projects:z.record(id,defaults).refine(rows=>Object.keys(rows).length<=40),
});
export type Preferences=z.infer<typeof preferencesSchema>;
export type Profile=z.infer<typeof profileSchema>;
export type Level=z.infer<typeof levelSchema>;
export const presets=[
  {name:'Исследование',prompt:'Исследуй задачу в связанных репозиториях. Приведи ссылки на код и выводы. Файлы пока не меняй.'},
  {name:'Разработка',prompt:'Реализуй задачу и проверь изменения тестами.',environment:'git-worktree'},
  {name:'Ревью',prompt:'Проверь изменения. Сначала перечисли ошибки с файлами и строками, затем пробелы в тестах. Не меняй файлы.'},
  {name:'Планирование',prompt:'Составь план по репозиториям с зависимостями и проверками результата.'},
] as const;

export function defaultProfile(space:Space,projectId:string) {
  const prefs=space.preferences;
  const id=prefs?.projects[projectId]?.profileId??prefs?.defaults.profileId;
  return prefs?.profiles.find(p=>p.id===id);
}

export function profileSeeds(profile?:Profile,hostOverride?:string) {
  const hostId=hostOverride??profile?.hostId;
  const environment:NewThreadRequest['environment']|undefined=profile?.environment||hostId?{
    type:'provider',environmentProviderId:profile?.environment??'project-checkout',
    ...(hostId?{machine:{type:'existing',hostId}}:{}),
    inputs:profile?.environment==='git-worktree'?{branch:{kind:'default'},folders:[]}:{},
  }:undefined;
  return {
    defaultModel:profile?.model?.model,defaultProviderId:profile?.model?.providerId,
    defaultReasoningLevel:profile?.model?.reasoningLevel,defaultServiceTier:profile?.model?.serviceTier,
    ...(profile?.permissionMode?{defaultPermissionMode:profile.permissionMode}:{}),
    defaultEnvironment:environment, initialPrompt:profile?.prompt||undefined,
  };
}

export function notificationLevel(space:Space,projectId:string):Level {
  const own=space.preferences?.projects[projectId]?.notifications;
  return own&&own!=='inherit'?own:space.preferences?.defaults.notifications??'inherit';
}
