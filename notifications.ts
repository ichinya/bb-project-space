import type { BbPluginApi } from '@get-bb/plugin-sdk';
import {z} from 'zod';
import {levelSchema,notificationLevel,type Level} from './profiles.ts';
import {readThreadBinding} from './threads.ts';
import type {Space} from './model.ts';

const row=z.object({own:levelSchema});
const list=z.object({threads:z.record(z.string(),row)});
const pluginId='push-notifications';

/** An explicit personal setting wins, even if it matches the new recommendation. */
export function notificationChange(own:Level,managed:Level|undefined,wanted:Level){
  if (managed!==undefined && own!==managed) return 'manual';
  if (!managed && own!=='inherit') return 'manual';
  if (own===wanted) return 'unchanged';
  return wanted;
}

function isPushUnavailable(cause:unknown):boolean{
  if(!cause||typeof cause!=='object')return false;
  const status=(cause as {status?:unknown}).status;
  if(status===404||status===503)return true;
  const message=cause instanceof Error?cause.message:typeof (cause as {message?:unknown}).message==='string'?(cause as {message:string}).message:'';
  return /not found|not running|disabled|unavailable|no plugin|unknown plugin|not installed/i.test(message);
}

export function notificationSync(bb:BbPluginApi,read:()=>Space[],signal:AbortSignal){
  const db=bb.storage.database();
  db.exec('CREATE TABLE IF NOT EXISTS notification_rules (id TEXT PRIMARY KEY, applied TEXT NOT NULL)');
  const previous=db.prepare('SELECT applied FROM notification_rules WHERE id=?');
  const save=db.prepare('INSERT OR REPLACE INTO notification_rules VALUES (?,?)');
  const forget=db.prepare('DELETE FROM notification_rules WHERE id=?');
  let error='',running=false,full=false;
  const queued=new Set<string>();
  const enabled=()=>!!db.prepare('SELECT 1 FROM notification_rules LIMIT 1').get()||
    read().some(s=>s.projectIds.some(id=>notificationLevel(s,id)!=='inherit'));

  async function apply(threads:readonly {id:string;projectId:string;parentThreadId?:string|null}[]){
    if(signal.aborted||!threads.length)return;
    const threadIds=threads.map(t=>t.id);
    const parentIds=[...new Set(threads.flatMap(t=>t.parentThreadId&&!threadIds.includes(t.parentThreadId)?[t.parentThreadId]:[]))];
    const lookupIds=[...threadIds,...parentIds];
    const bindings=new Map<string,ReturnType<typeof readThreadBinding>>();
    for(let offset=0;offset<lookupIds.length;offset+=200){
      const metadata=await bb.sdk.threads.experimental_listPluginMetadata({threadIds:lookupIds.slice(offset,offset+200)});
      for(const row of metadata.threads)bindings.set(row.threadId,readThreadBinding(row.metadata));
    }
    const spaces=read();
    const changes=threads.flatMap(t=>{
      const ownBinding=bindings.get(t.id);
      const parentBinding=t.parentThreadId?bindings.get(t.parentThreadId):null;
      // Children in the same space inherit parent rules natively through BB's ancestorCap.
      const sameSpaceChild=!!ownBinding?.spaceId&&parentBinding?.spaceId===ownBinding.spaceId;
      const space=!sameSpaceChild?spaces.find(s=>s.id===ownBinding?.spaceId&&s.projectIds.includes(t.projectId)):undefined;
      const wanted=space?notificationLevel(space,t.projectId):'inherit';
      const last=(previous.get(t.id) as {applied:string}|undefined)?.applied;
      if(last==='manual'||(!last&&wanted==='inherit'))return [];
      return [{id:t.id,wanted,last:levelSchema.optional().parse(last)}];
    });
    if(!changes.length)return;
    if(typeof bb.sdk.plugins?.callRpc!=='function')return;
    const result=await bb.sdk.plugins.callRpc({pluginId,method:'threadNotifications.list',
      input:{threadIds:changes.map(c=>c.id)},outputSchema:list,signal});
    for(const {id,last,wanted} of changes){
      if(signal.aborted)return;
      const current=result.threads[id]; if(!current)continue;
      const next=notificationChange(current.own,last,wanted);
      if(next==='manual'){if(last)save.run(id,'manual');continue;}
      if(next==='unchanged')continue;
      const updated=await bb.sdk.plugins.callRpc({pluginId,method:'threadNotifications.set',
        input:{threadId:id,level:next},outputSchema:row,signal});
      if(updated.own!==next)throw new Error('BB не применил выбранный режим.');
      if(next==='inherit')forget.run(id);else save.run(id,next);
    }
  }

  async function drain(){
    running=true;
    try{
      while(!signal.aborted&&(full||queued.size)){
        if(full){
          full=false;queued.clear();
          // Scan only active threads; unarchived threads sync on demand via thread.unarchived.
          for(let offset=0;!signal.aborted;offset+=100){
            const page=await bb.sdk.threads.list({archived:false,offset,limit:100,signal});
            await apply(page);
            if(page.length<100)break;
          }
        }else{
          const ids=[...queued].slice(0,100);
          ids.forEach(id=>queued.delete(id));
          await apply(await bb.sdk.threads.list({threadIds:ids,limit:100,signal}));
        }
        error='';
      }
    }catch(cause){
      error=isPushUnavailable(cause)?'Плагин Push notifications отключён или не установлен.':'Не удалось синхронизировать уведомления. Проверьте плагин Push notifications и повторите.';
      bb.log.debug(error+' '+String(cause));
    }finally{
      running=false;
      if(!signal.aborted)bb.realtime.publish('notification-status',{});
    }
  }
  function schedule(id?:string|readonly string[]){
    if(signal.aborted||!enabled())return;
    if(typeof id==='string')queued.add(id);
    else if(Array.isArray(id)){for(const item of id)if(item)queued.add(item);}
    else full=true;
    if(!running)void drain();
  }
  return {schedule,status:()=>({running,error}),forget:(id:string)=>forget.run(id)};
}
