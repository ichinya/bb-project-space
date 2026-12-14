import test from 'node:test';
import assert from 'node:assert/strict';
import type {NewThreadRequest} from '@get-bb/plugin-sdk/app';
import type {PluginBrowserBbSdk} from '@get-bb/plugin-sdk';
import {contextRoots,environmentMap} from '../space-context.ts';
import {withWorktrees,relatedProjects} from '../worktrees.ts';
import type {Space} from '../model.ts';

const space:Space={id:'5d8b342e-3fbd-4c77-9564-725c77466c97',name:'Product',primaryProjectId:'api',projectIds:['api','web','remote'],instructions:'',contextGroup:'',
  folders:[{hostId:'linux',path:'/docs'},{hostId:'linux',path:'/web'},{hostId:'other',path:'/other'}]};
const projects=['api','web','remote'].map(id=>({id,name:id,sources:[{hostId:id==='remote'?'other':'linux',path:'/'+id}]}));
const env={path:'/task/api',hostId:'linux',environmentProviderId:'git-worktree',
  environmentProviderSelection:{inputs:{branch:{kind:'default'},folders:['/web']}},
  additionalPaths:[{path:'/task/web',replaces:'/web'},{path:'/unrelated',replaces:null}]};
test('active checkouts drive queries and instructions, including reference aliases',()=>{
  const roots=contextRoots(space,projects,'linux','api',env);
  assert.deepEqual(roots.map(r=>r.path),['/task/api','/task/web','/docs']);
  const map=environmentMap(space,projects,'api',env);
  assert.match(map,/"path":"\/task\/web"/);
  assert.doesNotMatch(map,/"path":"\/web"|\/unrelated|\/other/);
  assert.equal(projects[1]!.sources[0]!.path,'/web');
  assert.equal(space.folders[1]!.path,'/web');
});
test('reject missing, inconsistent, duplicate and cross-machine replacements',()=>{
  assert.throws(()=>contextRoots(space,projects,'other','api',env),/устройстве/);
  assert.throws(()=>contextRoots(space,projects,'linux','api',{...env,additionalPaths:[]}),/недоступен/);
  assert.throws(()=>contextRoots(space,projects,'linux','api',{...env,additionalPaths:[...env.additionalPaths,{path:'/conflict',replaces:'/web/'}]}),/Некорректная/);
});
test('only registered folders on the selected machine are selectable, including Windows path variants',()=>{
  const peers=relatedProjects('api',projects,'linux',[{id:'wf-web',path:'/web'}]);
  assert.equal(peers[0]!.registered,'/web');assert.equal(peers[0]!.folderId,'wf-web');assert.equal(peers[1]!.path,undefined);
  const winProjects=[{id:'p',name:'Web',sources:[{hostId:'w',path:'D:\\Web'}]}];
  assert.equal(relatedProjects('api',winProjects,'w',[{id:'wf-win',path:'d:/WEB/'}])[0]!.registered,'d:/WEB/');
  assert.equal(relatedProjects('api',winProjects,'w',[{id:'wf-win',path:'d:/WEB/'}])[0]!.folderId,'wf-win');
  const win={path:'D:\\task\\api',hostId:'w',additionalPaths:[{path:'D:\\task\\web',replaces:'d:/WEB/'}]};
  const winSpace={...space,projectIds:['api','p'],folders:[]};
  const roots=contextRoots(winSpace,[projects[0]!,...winProjects],'w','api',win);
  assert.deepEqual(roots.map(r=>r.path),['D:\\task\\api','D:\\task\\web']);
});
const plan={projectId:'api',hostId:'linux',sourceId:'src',chosen:[{id:'web',path:'/web'}]};
const request={projectId:'api',model:'test',environment:{type:'provider',environmentProviderId:'git-worktree',
  machine:{type:'existing',hostId:'linux'},inputs:{branch:{kind:'named',name:'task'},folders:['/docs']}}} as unknown as NewThreadRequest;
const sdk={projects:{get:async({projectId}:{projectId:string})=>({sources:[{id:'src',hostId:'linux',path:'/'+projectId}]}),
  sources:{experimental_folders:{list:async()=>[{path:'/web'},{path:'/docs'}]}}}} as unknown as PluginBrowserBbSdk;

test('merge explicit native and space choices without mutating composer state',async()=>{
  const before=structuredClone(request);
  const result=await withWorktrees(request,sdk,plan);
  assert.deepEqual(result.environment.inputs,{branch:{kind:'named',name:'task'},folders:['/web','/docs']});
  assert.equal(result.model,'test');
  assert.deepEqual(request,before);
});
test('reject stale source, project and device choices and never convert reuse into a new environment',async()=>{
  for(const patch of [{hostId:'other'},{projectId:'web'},{sourceId:'moved'},{chosen:[]},{chosen:[{id:'web',path:'/docs'}]}])
    await assert.rejects(()=>withWorktrees(request,sdk,{...plan,...patch}));
  await assert.rejects(()=>withWorktrees({...request,environment:{type:'provider',machine:{type:'existing',hostId:'linux'},environmentProviderId:'git-worktree',inputs:{kind:'existing',path:'/old'}}},sdk,plan),/существующая/i);
});
