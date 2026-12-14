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

  async function apply(threads:readonly {id:string;projectId:string}[]){
    if(signal.aborted||!threads.length)return;
    const threadIds=threads.map(t=>t.id);
    const metadata=await bb.sdk.threads.experimental_listPluginMetadata({threadIds});
    const bindings=new Map(metadata.threads.map(t=>[t.threadId,readThreadBinding(t.metadata)]));
    const spaces=read();
    const changes=threads.flatMap(t=>{
      const space=spaces.find(s=>s.id===bindings.get(t.id)?.spaceId&&s.projectIds.includes(t.projectId));
      const wanted=space?notificationLevel(space,t.projectId):'inherit';
      const last=(previous.get(t.id) as {applied:string}|undefined)?.applied;
      if(last==='manual'||(!last&&wanted==='inherit'))return [];
      return [{id:t.id,wanted,last:levelSchema.optional().parse(last)}];
    });
    if(!changes.length)return;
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
          for(const archived of [false,true]){
            for(let offset=0;!signal.aborted;offset+=100){
              const page=await bb.sdk.threads.list({archived,offset,limit:100,signal});
              await apply(page);
              if(page.length<100)break;
            }
          }
        }else{
          const ids=[...queued].slice(0,100);
          ids.forEach(id=>queued.delete(id));
          await apply(await bb.sdk.threads.list({threadIds:ids,limit:100,signal}));
        }
        error='';
      }
    }catch(cause){
      error='Не удалось синхронизировать уведомления. Проверьте плагин Push notifications и повторите.';
      bb.log.debug(error+' '+String(cause));
    }finally{
      running=false;
      if(!signal.aborted)bb.realtime.publish('notification-status',{});
    }
  }
  function schedule(id?:string){
    if(signal.aborted||!enabled())return;
    if(id)queued.add(id);else full=true;
    if(!running)void drain();
  }
  return {schedule,status:()=>({running,error}),forget:(id:string)=>forget.run(id)};
}
