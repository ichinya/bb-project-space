import test from 'node:test';
import assert from 'node:assert/strict';
import {defaultProfile,notificationLevel,profileSeeds} from '../profiles.ts';
import {notificationChange} from '../notifications.ts';
import {spaceSchema,validateSpace} from '../model.ts';

const first={id:'5d8b342e-3fbd-4c77-9564-725c77466c97',name:'Review',prompt:'Review changes'};
const second={id:'5d8b342e-3fbd-4c77-9564-725c77466c98',name:'Code',environment:'git-worktree',hostId:'linux',
  model:{model:'demo',providerId:'agent',reasoningLevel:'high'}};
const space=spaceSchema.parse({id:second.id,name:'Team',projectIds:['api','web'],primaryProjectId:'api',
  folders:[],contextGroup:'',instructions:'',preferences:{profiles:[first,second],
    defaults:{profileId:first.id,notifications:'input-only'},projects:{api:{profileId:second.id,notifications:'muted'}}}});
test('per-project default profile and notification values inherit independently',()=>{
  assert.equal(defaultProfile(space,'web')?.name,'Review');
  assert.equal(notificationLevel(space,'web'),'input-only');
  assert.equal(notificationLevel(space,'api'),'muted');
  assert.equal(profileSeeds(defaultProfile(space,'web')).initialPrompt,'Review changes');
  const seeds=profileSeeds(defaultProfile(space,'api'));
  assert.equal(seeds.defaultReasoningLevel,'high');
  assert.equal(seeds.defaultModel,'demo');
  assert.deepEqual(seeds.defaultEnvironment,{type:'provider',environmentProviderId:'git-worktree',machine:{type:'existing',hostId:'linux'},inputs:{branch:{kind:'default'},folders:[]}});
  assert.equal('defaultPermissionMode' in seeds,false);
  assert.throws(()=>validateSpace({...space,preferences:{...space.preferences!,profiles:[]}},space.projectIds.map(id=>({id,name:id,sources:[]}))),/профиль/);
});
test('only change inherited or previously managed notifications',()=>{
  assert.equal(notificationChange('inherit',undefined,'muted'),'muted');
  assert.equal(notificationChange('all',undefined,'muted'),'manual');
  assert.equal(notificationChange('muted','muted','input-only'),'input-only');
  assert.equal(notificationChange('muted','muted','inherit'),'inherit');
  assert.equal(notificationChange('input-only','muted','inherit'),'manual');
  assert.equal(notificationChange('inherit','all','muted'),'manual');
});

import {createFakePluginHost} from '@get-bb/plugin-sdk/testing';
import type {BbPluginApi} from '@get-bb/plugin-sdk';
import {notificationSync} from '../notifications.ts';

test('change managed notifications on transfer and restore only owned levels on removal',async()=>{
  const {bb,harness}=createFakePluginHost({pluginId:'project-spaces'});
  const levels:Record<string,string>={a:'inherit',b:'all',c:'inherit',outside:'inherit'};
  const rows=Object.keys(levels).map(id=>({id,projectId:'api'}));
  let saved=[space];
  const api={...bb,sdk:{threads:{
    list:async({archived}:{archived:boolean})=>archived?[]:rows,
    experimental_listPluginMetadata:async()=>({threads:rows.map(t=>({threadId:t.id,metadata:{spaceId:t.id==='outside'?null:space.id}}))}),
  },plugins:{callRpc:async({method,input}:{method:string;input:{threadId:string;level:string}})=>{
    if(method==='threadNotifications.list')return {threads:Object.fromEntries(Object.entries(levels).map(([id,own])=>[id,{own}]))};
    if(method!=='threadNotifications.set')throw new Error('Unexpected method');
    levels[input.threadId]=input.level;
    return {own:input.level};
  }}}} as unknown as BbPluginApi;
  try{
    const sync=notificationSync(api,()=>saved,new AbortController().signal);
    async function run(){
      sync.schedule();
      await new Promise(resolve=>setImmediate(resolve));
      assert.deepEqual(sync.status(),{running:false,error:''});
    }
    await run();
    assert.deepEqual(levels,{a:'muted',b:'all',c:'muted',outside:'inherit'});
    levels.c='all';
    rows[0]!.projectId='web';
    await run();
    assert.equal(levels.a,'input-only');
    saved=[];
    await run();
    assert.deepEqual(levels,{a:'inherit',b:'all',c:'all',outside:'inherit'});
  }finally{await harness.lifecycle.dispose();}
});
