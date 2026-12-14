import test from 'node:test';
import assert from 'node:assert/strict';
import type { PluginSidebarThread } from '@get-bb/plugin-sdk/app';
import { groupThreads } from '../threads.ts';
import { attentionItems, quietProject, visibleRoots, attentionCount } from '../sidebar.ts';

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
});
