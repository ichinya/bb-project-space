import test from 'node:test';
import assert from 'node:assert/strict';
import type { PluginSidebarThread } from '@get-bb/plugin-sdk/app';
import { groupThreads, threadActivityAt } from '../threads.ts';
import { attentionItems, canDropThreads, formatRelativeTime, quietProject, unreadToMarkRead, visibleRoots, attentionCount } from '../sidebar.ts';
import type { Space } from '../model.ts';

function thread(id:string,patch:Partial<PluginSidebarThread>={}):PluginSidebarThread {
  return {id,displayTitle:id,projectId:'api',updatedAt:1,latestAttentionAt:0,
    activity:{},queuedWork:'none',status:'idle',parentThreadId:null,...patch} as PluginSidebarThread;
}
const roots=Array.from({length:13},(_,i)=>thread(String(i),{updatedAt:20-i}));
const tones=new Map([['q','question'],['err','error'],['ok','success']] as const);
test('latest child lifts its family, a late question also bypasses the limit without duplicate parents',()=>{
  const question=thread('q',{parentThreadId:'12',latestAttentionAt:80,hasPendingInteraction:true});
  const sorted=groupThreads([...roots,question,question],[],{}).loose;
  assert.equal(sorted[0]!.thread.id,'12');
  assert.equal(attentionCount(sorted,tones),1);
  const old=groupThreads([...roots,{...question,latestAttentionAt:0}],[],{}).loose;
  assert.equal(old.at(-1)!.thread.id,'12');
  assert.equal(visibleRoots(old,12,null,tones).length,13);
  assert.equal(visibleRoots(old,12,null,tones).at(-1)?.children[0]?.thread.id,'q');
});
test('quiet projects protect pinned, unread, current, running, pending and recently active threads',()=>{
  const now=30*86400000;
  assert.ok(quietProject([],null,tones,now));
  const quiet=(patch:Partial<PluginSidebarThread>,active:string|null=null)=>quietProject([{thread:thread('t',patch),children:[]}],active,tones,now);
  assert.ok(quiet({}));
  assert.ok(!quiet({},'t'));
  for(const patch of [{isPinned:true},{isUnread:true},{status:'active'},{hasPendingInteraction:true},{latestAttentionAt:now}] as const)assert.ok(!quiet(patch));
});
test('attention center links to the original source only, independent of title search and archives',()=>{
  const child=thread('q',{parentThreadId:'p'});
  const items=attentionItems([thread('ok'),thread('p'),thread('err'),child,child],tones);
  assert.deepEqual(items.map(i=>i.thread.id),['q','err','ok']);
  assert.deepEqual(attentionItems([thread('q',{isHidden:true}),thread('err',{isArchived:true})],tones),[]);
});

import {selectIds,machineGroups} from '../sidebar.ts';
test('range follows visible order and individual clicks toggle selection',()=>{
  const order=['b','a','c','d'];
  assert.deepEqual(selectIds([],order,'a','d',true),['a','c','d']);
  assert.deepEqual(selectIds(['a','c'],order,'a','a',false),['c']);
  assert.deepEqual(selectIds([],order,'c','hidden',true),['c']);
});
test('machine grouping uses actual hosts and keeps hostless children and duplicate names distinct',()=>{
  const groups=machineGroups([thread('p',{host:{id:'mac',name:'Build',experimental_icon:'Monitor'}}),thread('q',{host:{id:'linux',name:'Build',experimental_icon:'Monitor'}}),thread('r',{parentThreadId:'p',host:null})]);
  assert.equal(groups.length,3);
  assert.deepEqual(groups.find(g=>!g.id)?.threads.map(t=>t.id),['r']);
  assert.equal(groups.find(g=>g.id==='mac')?.icon,'Monitor');
});

test('reading a thread does not bump activity order or revive a quiet project',()=>{
  const now=30*86400000;
  const oldRead=thread('old',{createdAt:1000,updatedAt:now,lastReadAt:now-500,latestAttentionAt:0,experimental_statusChangedAt:1000});
  const recent=thread('recent',{createdAt:2000,updatedAt:now-10000,lastReadAt:null,latestAttentionAt:now-10000});
  assert.equal(threadActivityAt(oldRead),1000);
  const sorted=groupThreads([oldRead,recent],[],{}).loose;
  assert.deepEqual(sorted.map(n=>n.thread.id),['recent','old']);
  assert.ok(quietProject([{thread:oldRead,children:[]}],null,tones,now));
  const statusMoved=thread('moved',{createdAt:1000,updatedAt:now,lastReadAt:now,experimental_statusChangedAt:now-1000});
  assert.equal(threadActivityAt(statusMoved),now-1000);
  assert.ok(!quietProject([{thread:statusMoved,children:[]}],null,tones,now));
});

test('unreadToMarkRead skips pending interactions, archived and hidden threads',()=>{
  const nodes=[
    {thread:thread('a',{isUnread:true}),children:[
      {thread:thread('q',{isUnread:true,hasPendingInteraction:true}),children:[]},
      {thread:thread('arch',{isUnread:true,isArchived:true}),children:[]},
      {thread:thread('child',{isUnread:true}),children:[]},
    ]},
    {thread:thread('read',{isUnread:false}),children:[]},
  ];
  assert.deepEqual(unreadToMarkRead(nodes).map(t=>t.id),['a','child']);
});

test('canDropThreads validates spaces, projects and outside drop targets',()=>{
  const s1:Space={id:'5d8b342e-3fbd-4c77-9564-725c77466c97',name:'Core',projectIds:['api','web'],primaryProjectId:'api',folders:[],instructions:'',contextGroup:''};
  const apiThread=thread('t1',{projectId:'api'});
  const webThread=thread('t2',{projectId:'web'});
  const otherThread=thread('t3',{projectId:'ops'});
  assert.equal(canDropThreads([],{kind:'outside',label:'Вне пространств'},[s1]),false);
  assert.equal(canDropThreads([apiThread,otherThread],{kind:'outside',label:'Вне пространств'},[s1]),true);
  assert.equal(canDropThreads([apiThread,webThread],{kind:'space',spaceId:s1.id,scope:'space',label:'Core'},[s1]),true);
  assert.equal(canDropThreads([apiThread,otherThread],{kind:'space',spaceId:s1.id,scope:'space',label:'Core'},[s1]),false);
  assert.equal(canDropThreads([apiThread],{kind:'space',spaceId:s1.id,projectId:'api',scope:'project',label:'api'},[s1]),true);
  assert.equal(canDropThreads([apiThread,webThread],{kind:'space',spaceId:s1.id,projectId:'api',scope:'project',label:'api'},[s1]),false);
});

test('formatRelativeTime produces concise Russian intervals',()=>{
  const now=10_000_000_000;
  assert.equal(formatRelativeTime(0,now),'');
  assert.equal(formatRelativeTime(now-20_000,now),'сейчас');
  assert.equal(formatRelativeTime(now-5*60_000,now),'5 мин');
  assert.equal(formatRelativeTime(now-3*3600_000,now),'3 ч');
  assert.equal(formatRelativeTime(now-4*86400_000,now),'4 дн');
});
