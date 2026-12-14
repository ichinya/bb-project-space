import {notificationSync} from './notifications.ts';
import { randomUUID } from 'node:crypto';
import { cliCommand, defineCli, defineRpcContract, PluginCliError, type BbPluginApi } from '@get-bb/plugin-sdk';
import { z } from 'zod';
import { spaceSchema, validateSpace, contextForSpace, type Space } from './model.ts';
import { readThreadBinding } from './threads.ts';
import { githubRepositoryUrl } from './github.ts';
import { gitRepository } from './repository.ts';
import { workspaceHostSignals,workspaceHostContract,workspaceStatus,workspaceSoftware,workspaceSyncResult } from './workspace-contract.ts';
import { workspaceRoots } from './workspace-model.ts';
import { folderProjectInput,makeFolderProjectAdder } from './folder-project.ts';
import { transferInput,transferResult,makeThreadTransfer } from './thread-transfer.ts';
import { repowiseStatus,repowiseQuery,repowiseSoftware } from './repowise-contract.ts';
import { contextSpace,contextRoots,environmentMap,type WorkEnvironment } from './space-context.ts';
import { continuationSource,makeThreadInheritance } from './thread-inheritance.ts';
import { makeRepowiseAutomation } from './repowise-automation.ts';
import { agentContextInstructions,workspaceMapOnly } from './agent-context.ts';
import { agentsResult } from './agents-contract.ts';
import { discoverReadTools } from './tool-discovery.ts';
const projectSchema=z.object({id:z.string(),name:z.string(),githubUrl:z.string().nullable(),repository:z.object({provider:z.enum(['github','gitlab','gitverse','git']),label:z.string(),url:z.string().url()}).nullable().default(null),sources:z.array(z.object({hostId:z.string(),path:z.string()}))});
export const rpcContract=defineRpcContract({
  agents_status:{input:z.object({hostId:z.string().min(1)}),output:z.object({busy:z.boolean(),error:z.string().nullable(),last:agentsResult.nullable()})},
  agents_sync:{input:z.object({hostId:z.string().min(1),revision:z.number().int()}),output:z.object({started:z.boolean()})},
  repowise_software:{input:z.object({hostId:z.string().min(1),checkLatest:z.boolean()}),output:repowiseSoftware},
  repowise_install:{input:z.object({hostId:z.string().min(1)}),output:repowiseSoftware},
  repowise_status:{input:z.object({id:z.string().uuid(),hostId:z.string().min(1)}),output:repowiseStatus},
  repowise_sync:{input:z.object({id:z.string().uuid(),hostId:z.string().min(1),revision:z.number().int()}),output:z.object({started:z.boolean()})},
  thread_indexes:{input:z.object({threadId:z.string().min(1)}),output:repowiseStatus},
  thread_context:{input:z.object({threadId:z.string().min(1)}),output:z.object({
    spaceId:z.string(),spaceName:z.string(),projectId:z.string(),projectName:z.string(),
    scope:z.enum(['space','project']),contextGroup:z.string(),
    hostName:z.string().nullable(),branchName:z.string().nullable(),path:z.string().nullable(),
  }).nullable()},
  notification_status:{input:z.null(),output:z.object({running:z.boolean(),error:z.string()})},
  notification_retry:{input:z.null(),output:z.null()},
  thread_transfer:{input:transferInput,output:transferResult},
  project_from_folder:{input:folderProjectInput,output:z.object({project:projectSchema,reused:z.boolean()})},
  workspace_software:{input:z.object({hostId:z.string().min(1),checkLatest:z.boolean()}),output:workspaceSoftware},
  workspace_install:{input:z.object({hostId:z.string().min(1)}),output:workspaceSoftware},
  workspace_status:{input:z.object({id:z.string().uuid(),hostId:z.string().min(1)}),output:workspaceStatus},
  workspace_sync:{input:z.object({id:z.string().uuid(),hostId:z.string().min(1),revision:z.number().int()}),output:workspaceSyncResult},
  catalog:{input:z.null(),output:z.object({spaces:z.array(spaceSchema),projects:z.array(projectSchema),hosts:z.array(z.object({id:z.string(),name:z.string()})),revision:z.number().int(),workspaceFolderCounts:z.record(z.string(),z.record(z.string(),z.number().int().nonnegative()))})},
  save:{input:z.object({space:spaceSchema,revision:z.number().int()}),output:spaceSchema},
  remove:{input:z.object({id:z.string(),revision:z.number().int()}),output:z.object({removed:z.boolean()})},
  context:{input:z.object({id:z.string(),projectId:z.string(),hostId:z.string()}),output:z.object({instructions:z.string(),paths:z.array(z.string())})},
  thread_bindings:{input:z.object({threadIds:z.array(z.string().min(1)).max(200)}),output:z.object({bindings:z.array(z.object({threadId:z.string(),spaceId:z.string().nullable(),scope:z.enum(['space','project'])}))})},
});
export default async function plugin(bb:BbPluginApi){
  const host=bb.hosts.experimental_client({contract:workspaceHostContract,experimental_signals:workspaceHostSignals});
  const syncing=new Set<string>();
  host.experimental_onSignal('repowise_finished',({hostId,payload})=>{
    bb.realtime.publish('repowise-changed',{id:payload.id,hostId});
  });
  let startupTimer:ReturnType<typeof setImmediate>|undefined;
  const disposeContext=new AbortController();bb.onDispose(()=>{if(startupTimer)clearImmediate(startupTimer);disposeContext.abort();});
  const db=bb.storage.database();
  db.exec('CREATE TABLE IF NOT EXISTS spaces (id TEXT PRIMARY KEY, data TEXT NOT NULL); CREATE TABLE IF NOT EXISTS state (id INTEGER PRIMARY KEY CHECK(id=1), revision INTEGER NOT NULL); INSERT OR IGNORE INTO state VALUES (1,0)');
  const read=():Space[]=>(db.prepare('SELECT data FROM spaces ORDER BY id').all() as {data:string}[]).map(r=>spaceSchema.parse(JSON.parse(r.data)));
  const revision=()=>(db.prepare('SELECT revision FROM state WHERE id=1').get() as {revision:number}).revision;
  const projects=async()=>(await bb.sdk.projects.list()).map(p=>({id:p.id,name:p.name,githubUrl:githubRepositoryUrl(p.gitRemoteUrl),repository:gitRepository(p.gitRemoteUrl),sources:p.sources.filter(s=>s.type==='local_path').map(s=>({hostId:s.hostId,path:s.path}))}));
  const agentsJobs=new Map<string,Promise<unknown>>(),agentsPending=new Set<string>(),agentsLast=new Map<string,z.infer<typeof agentsResult>>(),agentsErrors=new Map<string,string>();
  function refreshAgents(hostId:string):boolean{
    if(disposeContext.signal.aborted)return false;
    if(agentsJobs.has(hostId)){agentsPending.add(hostId);return false;}
    agentsErrors.delete(hostId);
    const task=(async()=>{
      const catalog=await projects(),spaces=read().filter(space=>space.agentsHosts?.includes(hostId));
      const targets=spaces.flatMap(space=>space.projectIds.flatMap(id=>catalog.find(project=>project.id===id)?.sources.filter(source=>source.hostId===hostId).map(source=>({path:source.path,spaces:[space]}))??[]));
      const result=await host.call('agents_sync',{targets},{hostId,timeoutMs:120000,signal:disposeContext.signal});agentsLast.set(hostId,result);
    })();agentsJobs.set(hostId,task);
    void task.catch(cause=>{agentsErrors.set(hostId,String(cause));}).finally(()=>{agentsJobs.delete(hostId);bb.realtime.publish('agents-changed',{hostId});if(agentsPending.delete(hostId))refreshAgents(hostId);});return true;
  }
  const addFolderProject=makeFolderProjectAdder(bb.sdk);
  const notifications=notificationSync(bb,read,disposeContext.signal);
  notifications.schedule();
  bb.events.on('thread.deleted',({thread})=>{notifications.forget(thread.id);});
  bb.events.on('thread.unarchived',({thread})=>notifications.schedule(thread.id));
  const transfer=makeThreadTransfer(bb.sdk,read,projects,ids=>{bb.realtime.publish('thread-bindings-changed',{});if(ids?.length)notifications.schedule(ids);else notifications.schedule();});
  const inheritThread=makeThreadInheritance(bb.sdk,read,()=>bb.realtime.publish('thread-bindings-changed',{}),projects);
  bb.events.on('thread.created',async({thread})=>{
    if(thread.sourceThreadId||thread.parentThreadId)await inheritThread(thread.id).catch(cause=>bb.log.debug('Thread inheritance skipped: '+String(cause)));
    notifications.schedule(thread.id);
  });
  bb.experimental_hooks.on('message.dispatch',async ctx=>{
    const continued=ctx.initiator==='user'&&!!continuationSource(ctx.input.blocks);
    if(ctx.thread.sourceThreadId||ctx.thread.parentThreadId||continued){
      try{if((await inheritThread(ctx.thread.id,ctx.initiator==='user'?ctx.input.blocks:undefined,{replaceLaunch:continued})).changed)notifications.schedule(ctx.thread.id);}
      catch(cause){bb.log.debug('Thread inheritance skipped: '+String(cause));}
    }
    if(ctx.thread.environmentId&&read().some(s=>s.projectIds.includes(ctx.thread.projectId))){
      try{
        const env=await bb.sdk.environments.get({environmentId:ctx.thread.environmentId});
        if(env.additionalPaths?.some(p=>p.replaces)){
          const threadId=ctx.thread.id;
          const metadata=await bb.sdk.threads.getPluginMetadata({threadId});
          const space=read().find(s=>s.id===metadata.spaceId&&s.projectIds.includes(ctx.thread.projectId));
          if(space){
            const map=environmentMap(space,await projects(),ctx.thread.projectId,env);
            const current=await bb.sdk.threads.getPluginMetadata({threadId});
            if(current.spaceId===space.id&&current.workspaceMap===metadata.workspaceMap&&current.workspaceMap!==map)
              await bb.sdk.threads.updatePluginMetadata({threadId,set:{workspaceMap:map}});
          }
        }
      }catch(cause){bb.log.debug('Worktree map unavailable: '+String(cause));}
    }
    return {action:'proceed'};
  });
  async function repowiseInput(id:string,hostId:string,projectId?:string,environment?:WorkEnvironment){
    const space=read().find(s=>s.id===id);if(!space)throw new Error('Пространство не найдено.');
    const roots=contextRoots(space,await projects(),hostId,projectId,environment);if(!roots.length)throw new Error('На устройстве нет папок этого пространства.');
    return {spaceId:space.id,name:space.name,roots};
  }
  async function startRepowise(input:Awaited<ReturnType<typeof repowiseInput>>,hostId:string){
    const {started}=await host.call('repowise_sync',input,{hostId,signal:disposeContext.signal});
    if(started)bb.realtime.publish('repowise-changed',{id:input.spaceId,hostId});
    return started;
  }
  function repowiseState(input:Awaited<ReturnType<typeof repowiseInput>>,hostId:string){
    return host.call('repowise_inspect',input,{hostId,timeoutMs:120000});
  }
  async function workspaceInput(id:string,hostId:string,requireGroup=false){
    const space=read().find(s=>s.id===id);if(!space)throw new Error('Сначала сохраните пространство.');
    if((requireGroup&&!space.contextGroup)||/[\x00-\x1f]/.test(space.contextGroup))throw new Error('Укажите группу ai-workspace и сохраните настройки.');
    const roots=workspaceRoots(space,await projects(),hostId);if(!roots.length)throw new Error('На этом устройстве нет папок пространства.');
    return {spaceId:space.id,group:space.contextGroup,roots};
  }
  const automation=makeRepowiseAutomation({
    resolve:async thread=>{
      if(!read().some(space=>space.projectIds.includes(thread.projectId)))return null;
      const metadata=await bb.sdk.threads.getPluginMetadata({threadId:thread.id});
      let space:Space;try{space=contextSpace(read(),metadata,thread.projectId);}catch{return null;}
      const current=read().find(candidate=>candidate.id===space.id);if(!current||current.repowiseAutoRefresh===false)return null;
      const environment=await bb.sdk.environments.get({environmentId:thread.environmentId!});if(!environment.path)return null;
      return {enabled:true,hostId:environment.hostId,workspace:await repowiseInput(space.id,environment.hostId,thread.projectId,environment)};
    },
    inspect:repowiseState,start:startRepowise,onError:cause=>bb.log.debug('Repowise automatic refresh skipped: '+String(cause)),
  });
  bb.onDispose(()=>automation.dispose());
  bb.events.on('thread.active',({thread})=>automation.notify(thread));
  bb.events.on('thread.idle',({thread})=>automation.notify(thread));
  bb.events.on('thread.failed',({thread})=>automation.notify(thread));
  function mutate(expected:number,operation:()=>void){db.transaction(()=>{if(revision()!==expected)throw new Error('Настройки изменены в другом окне. Обновите страницу перед сохранением.');operation();db.prepare('UPDATE state SET revision=revision+1 WHERE id=1').run();})();bb.realtime.publish('spaces-changed',{revision:revision()});}
  const handlers={
    agents_status:async({hostId}:{hostId:string})=>({busy:agentsJobs.has(hostId),error:agentsErrors.get(hostId)??null,last:agentsLast.get(hostId)??null}),
    agents_sync:async({hostId,revision:expected}:{hostId:string;revision:number})=>{if(expected!==revision())throw new Error('Настройки изменились. Обновите страницу.');return {started:refreshAgents(hostId)};},
    repowise_software:async({hostId,checkLatest}:{hostId:string;checkLatest:boolean})=>host.call('repowise_software',{checkLatest},{hostId,timeoutMs:120000}),
    repowise_install:async({hostId}:{hostId:string})=>{const result=await host.call('repowise_install',{},{hostId,timeoutMs:1500000});bb.realtime.publish('repowise-changed',{hostId});return result;},
    repowise_status:async({id,hostId}:{id:string;hostId:string})=>repowiseState(await repowiseInput(id,hostId),hostId),
    repowise_sync:async({id,hostId,revision:expected}:{id:string;hostId:string;revision:number})=>{if(expected!==revision())throw new Error('Настройки изменились. Обновите страницу.');return {started:await startRepowise(await repowiseInput(id,hostId),hostId)};},
    thread_indexes:async({threadId}:{threadId:string})=>{
      const thread=await bb.sdk.threads.get({threadId});
      const space=contextSpace(read(),await bb.sdk.threads.getPluginMetadata({threadId}),thread.projectId);
      if(!thread.environmentId)throw new Error('Нет рабочей среды.');
      const env=await bb.sdk.environments.get({environmentId:thread.environmentId});
      if(!env.path)throw new Error('Нет рабочей папки.');
      return repowiseState(await repowiseInput(space.id,env.hostId,thread.projectId,env),env.hostId);
    },
    thread_context:async({threadId}:{threadId:string})=>{
      const binding=readThreadBinding(await bb.sdk.threads.getPluginMetadata({threadId}));
      if(!binding?.spaceId)return null;
      const space=read().find(s=>s.id===binding.spaceId);
      if(!space)return null;
      const thread=await bb.sdk.threads.get({threadId});
      if(!space.projectIds.includes(thread.projectId))return null;
      const project=await bb.sdk.projects.get({projectId:thread.projectId}).catch(()=>null);
      let hostName:string|null=null,branchName:string|null=null,envPath:string|null=null;
      if(thread.environmentId){
        const env=await bb.sdk.environments.get({environmentId:thread.environmentId}).catch(()=>null);
        if(env){
          branchName=env.branchName??null;envPath=env.path??null;
          const hosts=await bb.sdk.hosts.list().catch(()=>[]);
          hostName=hosts.find(h=>h.id===env.hostId)?.name??null;
        }
      }
      return {spaceId:space.id,spaceName:space.name,projectId:thread.projectId,projectName:project?.name??thread.projectId,
        scope:binding.scope,contextGroup:space.contextGroup,hostName,branchName,path:envPath};
    },
    notification_status:async()=>notifications.status(),
    notification_retry:async()=>{notifications.schedule();return null;},
    thread_transfer:transfer,
    project_from_folder:async(input:z.input<typeof folderProjectInput>)=>{const result=await addFolderProject(input),p=result.project;bb.realtime.publish('catalog-changed',{});return {project:{id:p.id,name:p.name,githubUrl:githubRepositoryUrl(p.gitRemoteUrl),repository:gitRepository(p.gitRemoteUrl),sources:p.sources.filter(s=>s.type==='local_path').map(s=>({hostId:s.hostId,path:s.path}))},reused:result.reused};},
    workspace_software:async({hostId,checkLatest}:{hostId:string;checkLatest:boolean})=>host.call('software',{checkLatest},{hostId,timeoutMs:120000}),
    workspace_install:async({hostId}:{hostId:string})=>{const result=await host.call('install',{},{hostId,timeoutMs:300000});bb.realtime.publish('workspace-changed',{hostId});return result;},
    workspace_status:async({id,hostId}:{id:string;hostId:string})=>host.call('inspect',await workspaceInput(id,hostId),{hostId,timeoutMs:60000}),
    workspace_sync:async({id,hostId,revision:expected}:{id:string;hostId:string;revision:number})=>{
      if(expected!==revision())throw new Error('Настройки изменились. Обновите страницу.');
      if(syncing.has(id))throw new Error('Синхронизация пространства уже выполняется.');syncing.add(id);
      try {const result=await host.call('synchronize',await workspaceInput(id,hostId,true),{hostId,timeoutMs:300000});bb.realtime.publish('workspace-changed',{id,hostId});return result;}finally{syncing.delete(id);}
    },
    catalog:async()=>{
      const [projectList,hostList]=await Promise.all([projects(),bb.sdk.hosts.list()]);
      const spaces=read();
      const hosts=hostList.map(({id,name})=>({id,name}));
      const workspaceFolderCounts=Object.fromEntries(spaces.map(space=>[
        space.id,Object.fromEntries(hosts.map(host=>[host.id,workspaceRoots(space,projectList,host.id).length])),
      ]));
      return {spaces,projects:projectList,hosts,revision:revision(),workspaceFolderCounts};
    },
    save:async({space,revision:expected}:{space:Space;revision:number})=>{if(syncing.has(space.id))throw new Error('Дождитесь синхронизации ai-workspace.');validateSpace(space,await projects());let previous:Space|undefined;mutate(expected,()=>{if(syncing.has(space.id))throw new Error('Дождитесь синхронизации ai-workspace.');previous=read().find(row=>row.id===space.id);db.prepare('INSERT OR REPLACE INTO spaces VALUES (?,?)').run(space.id,JSON.stringify(space));});for(const hostId of new Set([...(previous?.agentsHosts??[]),...(space.agentsHosts??[])]))refreshAgents(hostId);notifications.schedule();return space;},
    remove:async({id,revision:expected}:{id:string;revision:number})=>{if(syncing.has(id))throw new Error('Дождитесь синхронизации ai-workspace.');let previous:Space|undefined,removed=false;mutate(expected,()=>{if(syncing.has(id))throw new Error('Дождитесь синхронизации ai-workspace.');previous=read().find(row=>row.id===id);removed=db.prepare('DELETE FROM spaces WHERE id=?').run(id).changes>0;});for(const hostId of previous?.agentsHosts??[])refreshAgents(hostId);notifications.schedule();return {removed};},
    context:async({id,projectId,hostId}:{id:string;projectId:string;hostId:string})=>{const space=read().find(s=>s.id===id);if(!space)throw new Error('Пространство не найдено.');const catalog=await projects();validateSpace(space,catalog);return contextForSpace(space,catalog,projectId,hostId);},
    thread_bindings:async({threadIds}:{threadIds:string[]})=>{
      if(!threadIds.length)return {bindings:[]};
      const result=await bb.sdk.threads.experimental_listPluginMetadata({threadIds});
      return {bindings:result.threads.flatMap(row=>{const binding=readThreadBinding(row.metadata);return binding?[{threadId:row.threadId,...binding}]:[];})};
    },
  };
  bb.rpc.register(rpcContract,handlers,{experimental_discoverable:true,experimental_description:'Project Spaces: related projects, folders and shared context. Removing a space preserves all projects, files and chats.'});
  startupTimer=setImmediate(()=>{startupTimer=undefined;if(disposeContext.signal.aborted)return;for(const hostId of new Set(read().flatMap(space=>space.agentsHosts??[])))refreshAgents(hostId);});
  const readTools=new Set(['workspace_context','workspace_read','workspace_search','workspace_search_fulltext','workspace_service_graph','workspace_events','workspace_event_details','list_groups','list_projects','project_tree','project_grep','project_context','codegraph_context','codegraph_search','codegraph_node','codegraph_status','codegraph_callers','codegraph_callees']);
  const bounded=(value:unknown)=>{const text=JSON.stringify(value);return text.length<=30000?text:JSON.stringify({truncated:true,preview:text.slice(0,27000),hint:'Запросите один repo и более узкий scope/targets. Для list_tools передайте tool.'});};
  const toolError=(cause:unknown,signal?:AbortSignal)=>{if(signal?.aborted)throw cause;return {content:[{type:'text' as const,text:cause instanceof Error?cause.message:String(cause)}],isError:true};};
  bb.agents.registerTool({
    name:'project_spaces_repowise',description:'Read code context across every folder/repository of the current Project Space on this thread host. Start with context for aliases/index readiness. prepare starts local indexing without model calls; poll context. list_tools discovers read schemas (optional tool). call defaults to repo=all: federated tools query the workspace; other tools fan out with repo-labelled evidence. Actual working folders replace their base checkouts; unavailable hosts are never substituted.',
    parameters:repowiseQuery.extend({operation:z.enum(['context','prepare','list_tools','call']),spaceId:z.string().uuid().optional()}),
    async execute(input,ctx){
      try{
        const metadata=await bb.sdk.threads.getPluginMetadata({threadId:ctx.threadId});const space=contextSpace(read(),metadata,ctx.projectId,input.spaceId);
        const thread=await bb.sdk.threads.get({threadId:ctx.threadId});if(!thread.environmentId)throw new Error('У треда нет рабочей среды.');
        const environment=await bb.sdk.environments.get({environmentId:thread.environmentId});if(!environment.path)throw new Error('Рабочая папка недоступна.');
        const workspace=await repowiseInput(space.id,environment.hostId,ctx.projectId,environment);
        if(input.operation==='prepare')return bounded({started:await startRepowise(workspace,environment.hostId),hint:'Проверяйте operation=context до prepared=true, busy=false, stale=false. Если busy=true, подготовка уже идёт; повторно prepare не вызывайте. Если busy=false и error задана, сообщите об ошибке и проверьте исходники.'});
        if(input.operation==='context')return bounded(await repowiseState(workspace,environment.hostId));
        return {content:[{type:'text' as const,text:bounded(await host.call('repowise_query',{workspace,query:{operation:input.operation,repo:input.repo,tool:input.tool,arguments:input.arguments}},{hostId:environment.hostId,signal:ctx.signal,timeoutMs:180000}))}]};
      }catch(cause){return toolError(cause,ctx.signal);}
    },
  });
  bb.agents.registerTool({
    name:'project_spaces_workspace',description:'Read ai-workspace context in this Project Space group on the thread host. Start with operation=context. list_tools returns a compact catalog; pass tool=<name> for one full schema, then call. The configured global MCP may use a different group.',
    parameters:z.object({operation:z.enum(['context','list_tools','call']),spaceId:z.string().uuid().optional(),tool:z.string().max(80).optional(),arguments:z.record(z.string(),z.unknown()).optional()}),
    async execute(input,ctx){
      try{
        const metadata=await bb.sdk.threads.getPluginMetadata({threadId:ctx.threadId});
        const space=contextSpace(read(),metadata,ctx.projectId,input.spaceId);if(!space.contextGroup)throw new Error('Группа пространства недоступна.');
        const thread=await bb.sdk.threads.get({threadId:ctx.threadId});if(!thread.environmentId)throw new Error('У треда нет рабочей среды.');
        const environment=await bb.sdk.environments.get({environmentId:thread.environmentId});if(!environment.path)throw new Error('Рабочая папка недоступна.');
        const tool=input.operation==='context'?'workspace_context':input.tool;
        if(input.operation==='call'&&(!tool||!readTools.has(tool)))throw new Error('Выберите инструмент чтения из list_tools.');
        if(input.operation==='list_tools'&&tool&&!readTools.has(tool))throw new Error('Выберите инструмент чтения из list_tools.');
        const result=await host.call('mcp',{group:space.contextGroup,cwd:environment.path,method:input.operation==='list_tools'?'tools/list':'tools/call',...(tool?{tool}:{}),arguments:input.arguments??{}},{hostId:environment.hostId,signal:ctx.signal,timeoutMs:60000});
        if(input.operation==='list_tools')return bounded(discoverReadTools(result,readTools,tool));
        return {content:[{type:'text' as const,text:bounded(result)}],isError:(result as {isError?:boolean})?.isError===true};
      }catch(cause){return toolError(cause,ctx.signal);}
    },
  });
  bb.agents.configure(ctx=>{
    const candidates=read().filter(s=>s.projectIds.includes(ctx.project.id));
    if(ctx.pluginMetadata.spaceId===null||!candidates.length)return {tools:[],skills:[]};
    let space:Space;try{space=contextSpace(candidates,ctx.pluginMetadata,ctx.project.id);}catch{
      if(ctx.pluginMetadata.spaceId||ctx.pluginMetadata.spaceSnapshot)return {tools:[],skills:[]};
      return {tools:['project_spaces_workspace','project_spaces_repowise'],skills:['project-spaces'],instructions:`This project belongs to multiple Project Spaces. Do not choose implicitly. Ask which space to use, then pass its spaceId to both tools: ${JSON.stringify(candidates.map(s=>({spaceId:s.id,name:s.name})))}`};
    }
    const current=space;
    const map=typeof ctx.pluginMetadata.workspaceMap==='string'?workspaceMapOnly(ctx.pluginMetadata.workspaceMap).slice(0,18000):'';
    return {tools:[...(current.contextGroup?['project_spaces_workspace']:[]),'project_spaces_repowise'],skills:['project-spaces'],instructions:[
      'Project Spaces: this thread uses the current space rules and the workspace map saved at creation or transfer. Listed paths do not grant filesystem permissions.',map,
      ctx.pluginMetadata.threadScope==='space'?'This is a shared workspace thread. Coordinate the task across the selected projects.':'This is a project thread. Focus changes on the selected project while considering the shared workspace context.',
      space.instructions,
      agentContextInstructions(current),
      'repo=all searches across the space or fans out by repo when native all is unsupported. Honor upstream stale_warning, degraded and completeness fields. Never silently replace unavailable paths.',
      'Use BB thread storage for artifacts and temporary files. Do not export history or create .bb/chats. Read each directory\'s applicable AGENTS.md. Clean task-owned temporary build dependencies after validation; preserve requested results.',
    ].filter(Boolean).join('\n\n')};
  });
  const jsonOption={json:{type:'boolean' as const,description:'Emit JSON output'}};
  const runCliCommand=async<T>(action:()=>Promise<T>|T)=>{
    try{return {exitCode:0,stdout:JSON.stringify(await action(),null,2)};}
    catch(cause){if(cause instanceof PluginCliError)throw cause;throw new PluginCliError(cause instanceof Error?cause.message:String(cause),{code:'command_failed'});}
  };
  bb.cli.register(defineCli({
    name:'project-spaces',
    summary:'List spaces and inspect shared project context',
    commands:{
      list:cliCommand({
        summary:'List spaces and projects',
        options:{...jsonOption},
        run:()=>runCliCommand(()=>handlers.catalog()),
      }),
      create:cliCommand({
        summary:'Group existing projects',
        options:{...jsonOption},
        positionals:[
          {name:'name',description:'Space display name',required:true},
          {name:'primary-project-id',description:'Primary project ID',required:true},
          {name:'project-id',description:'Additional project IDs to include',variadic:true},
        ],
        run:({positionals})=>runCliCommand(()=>{
          const space:Space={id:randomUUID(),name:positionals.name,projectIds:[...new Set([positionals['primary-project-id'],...positionals['project-id']])],primaryProjectId:positionals['primary-project-id'],folders:[],instructions:'',contextGroup:''};
          return handlers.save({space,revision:revision()});
        }),
      }),
      context:cliCommand({
        summary:'Resolve paths on one device',
        options:{...jsonOption},
        positionals:[
          {name:'space-id',description:'Space ID (UUID)',required:true},
          {name:'project-id',description:'Project ID',required:true},
          {name:'host-id',description:'Host ID',required:true},
        ],
        run:({positionals})=>runCliCommand(()=>handlers.context({id:positionals['space-id'],projectId:positionals['project-id'],hostId:positionals['host-id']})),
      }),
      'thread-binding':cliCommand({
        summary:'Inspect a thread placement',
        options:{...jsonOption},
        positionals:[{name:'thread-id',description:'Thread ID',required:true}],
        run:({positionals})=>runCliCommand(async()=>{
          const threadId=positionals['thread-id'];
          const metadata=await bb.sdk.threads.getPluginMetadata({threadId});
          return {threadId,binding:readThreadBinding(metadata),storedScope:metadata.threadScope??null,bindingOrigin:metadata.bindingOrigin??null,inheritedFrom:metadata.inheritedFrom??null,metadataKeys:Object.keys(metadata)};
        }),
      }),
      inherit:cliCommand({
        summary:'Restore placement from the original thread',
        options:{replace:{type:'boolean',description:'Overwrite an existing placement binding'},...jsonOption},
        positionals:[{name:'thread-id',description:'Thread ID',required:true}],
        run:({positionals,options})=>runCliCommand(()=>inheritThread(positionals['thread-id'],undefined,{replaceExisting:options.replace})),
      }),
      'repowise-status':cliCommand({
        summary:'Inspect this space on one host',
        options:{...jsonOption},
        positionals:[
          {name:'space-id',description:'Space ID (UUID)',required:true},
          {name:'host-id',description:'Host ID',required:true},
        ],
        run:({positionals})=>runCliCommand(()=>handlers.repowise_status({id:positionals['space-id'],hostId:positionals['host-id']})),
      }),
      'repowise-sync':cliCommand({
        summary:'Prepare/update space indexes without model calls or editor changes',
        options:{...jsonOption},
        positionals:[
          {name:'space-id',description:'Space ID (UUID)',required:true},
          {name:'host-id',description:'Host ID',required:true},
        ],
        run:({positionals})=>runCliCommand(()=>handlers.repowise_sync({id:positionals['space-id'],hostId:positionals['host-id'],revision:revision()})),
      }),
      'repowise-query':cliCommand({
        summary:'Read context across a prepared space without launching an agent',
        options:{repo:{type:'string',default:'all',description:'Repository alias or "all"'},...jsonOption},
        positionals:[
          {name:'space-id',description:'Space ID (UUID)',required:true},
          {name:'host-id',description:'Host ID',required:true},
          {name:'tool',description:'Repowise read tool name',required:true},
          {name:'query',description:'Optional query text passed as arguments.query',variadic:true},
        ],
        run:({positionals,options})=>runCliCommand(async()=>host.call('repowise_query',{
          workspace:await repowiseInput(positionals['space-id'],positionals['host-id']),
          query:repowiseQuery.parse({operation:'call',repo:options.repo,tool:positionals.tool,arguments:positionals.query.length?{query:positionals.query.join(' ')}:{}}),
        },{hostId:positionals['host-id'],timeoutMs:180000})),
      }),
    },
  }));
}
