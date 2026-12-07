import { experimental_defineHostEntry } from '@get-bb/plugin-sdk';
import { workspaceHostContract,workspaceHostSignals } from './workspace-contract.ts';
import { inspectWorkspace,synchronizeWorkspace } from './workspace-host.ts';
import { workspaceMcp } from './workspace-process.ts';
import { workspaceExecutable,inspectWorkspaceSoftware,installWorkspaceSoftware } from './workspace-software.ts';
import { inspectRepowise,startRepowiseJob,queryRepowise } from './repowise-host.ts';
import { repowiseExecutable,inspectRepowiseSoftware,installRepowiseSoftware } from './repowise-software.ts';
import { synchronizeAgents } from './agents-host.ts';

// Serialize workspace mutations in this host worker, including between spaces.
let queue:Promise<unknown>=Promise.resolve();
function serial<T>(run:()=>Promise<T>):Promise<T>{const operation=queue.then(run);queue=operation.catch(()=>{});return operation;}
export default experimental_defineHostEntry({
  contract:workspaceHostContract,
  experimental_signals:workspaceHostSignals,
  handlers:{
    agents_sync:async(input,ctx)=>serial(()=>synchronizeAgents(input,ctx.experimental_paths.dataDir)),
    repowise_software:async(input,ctx)=>inspectRepowiseSoftware(ctx.experimental_paths.dataDir,input.checkLatest,{signal:ctx.signal}),
    repowise_install:async(_input,ctx)=>serial(()=>installRepowiseSoftware(ctx.experimental_paths.dataDir,{signal:ctx.signal})),
    repowise_inspect:async(input,ctx)=>inspectRepowise(input,ctx.experimental_paths.dataDir,{cwd:ctx.experimental_paths.dataDir,signal:ctx.signal,binary:await repowiseExecutable(ctx.experimental_paths.dataDir)}),
    repowise_sync:async(input,ctx)=>{
      const directory=ctx.experimental_paths.dataDir;
      const binary=await repowiseExecutable(directory);
      ctx.signal.throwIfAborted();
      const job=startRepowiseJob(input,directory,{cwd:directory,binary,signal:ctx.lifecycle.signal});
      if(job.started){
        const lease=ctx.experimental_retainWorker();
        // The job persists its error and stage for status readers.
        void job.done.catch(error=>console.warn('Repowise:',error))
          .then(()=>ctx.experimental_emitSignal('repowise_finished',{id:input.spaceId}))
          .finally(()=>lease.dispose()).catch(error=>console.warn('Repowise:',error));
      }
      return {started:job.started};
    },
    repowise_query:async(input,ctx)=>queryRepowise(input.workspace,input.query,ctx.experimental_paths.dataDir,{cwd:ctx.experimental_paths.dataDir,signal:ctx.signal,binary:await repowiseExecutable(ctx.experimental_paths.dataDir)}),
    software:async(input,ctx)=>{await queue;return inspectWorkspaceSoftware(ctx.experimental_paths.dataDir,input.checkLatest,{signal:ctx.signal});},
    install:async(_input,ctx)=>serial(()=>installWorkspaceSoftware(ctx.experimental_paths.dataDir,{signal:ctx.signal})),
    inspect:async(input,ctx)=>serial(async()=>inspectWorkspace(input,{cwd:ctx.experimental_paths.dataDir,signal:ctx.signal,binary:await workspaceExecutable(ctx.experimental_paths.dataDir)})),
    synchronize:async(input,ctx)=>{
      const operation=queue.then(async()=>synchronizeWorkspace(input,ctx.experimental_paths.dataDir,{cwd:ctx.experimental_paths.dataDir,signal:ctx.signal,binary:await workspaceExecutable(ctx.experimental_paths.dataDir)}));
      queue=operation.catch(()=>{});return operation;
    },
    mcp:async(input,ctx)=>serial(async()=>workspaceMcp(input.method,input.method==='tools/list'?{}:{name:input.tool,arguments:input.arguments??{}},{cwd:input.cwd,signal:ctx.signal,binary:await workspaceExecutable(ctx.experimental_paths.dataDir)},input.group)),
  },
});
