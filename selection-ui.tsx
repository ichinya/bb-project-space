import { createContext, useRef, useState, type DragEvent } from 'react';
import { experimental_copyToClipboard as copyText, type PluginSidebarThread } from '@get-bb/plugin-sdk/app';
import type { Space } from './model.ts';
import { selectIds } from './sidebar.ts';
import type { ProjectTransferSelection } from './thread-transfer-ui.tsx';

export type DropTarget={spaceId:string; projectId?:string; scope:'space'|'project'};
type RowControls={
  selecting:boolean; ids:string[];
  select:(id:string,range:boolean)=>void;
  startDrag:(id:string,event:DragEvent)=>void;
  endDrag:()=>void;
  accept:(target:DropTarget)=>boolean;
  drop:(target:DropTarget)=>void;
  location?:(thread:PluginSidebarThread)=>string;
};
export const RowContext=createContext<RowControls|null>(null);

export function useSelection(threads:readonly PluginSidebarThread[], spaces:Space[], active:string|null,
  open:(selection:ProjectTransferSelection)=>void) {
  const root=useRef<HTMLDivElement>(null);
  const [ids,setIds]=useState<string[]>([]), [mode,setMode]=useState(false);
  const [status,setStatus]=useState('');
  const anchor=useRef<string|null>(null),dragging=useRef<string[]>([]);
  const selectable=new Map(threads.filter(t=>!t.isHidden).map(t=>[t.id,t]));
  const selected=ids.filter(id=>selectable.has(id));
  const selecting=mode||selected.length>0;
  function reset(){
    setIds([]);setMode(false);setStatus('');anchor.current=null;dragging.current=[];
  }
  function select(id:string,range:boolean){
    const order=Array.from(root.current?.querySelectorAll<HTMLElement>('[data-pst-id]')??[],el=>el.dataset.pstId!);
    setIds(selectIds(selected,order,id,anchor.current??active,range));
    setStatus('');
    if(!range||!(anchor.current??active))anchor.current=id;
  }
  function startDrag(id:string,event:DragEvent) {
    dragging.current=selected.includes(id)?selected:[id];
    event.dataTransfer.effectAllowed='copyMove';
    event.dataTransfer.setData('text/plain',dragging.current.map(t=>'@thread:'+t).join(' '));
  }
  function accept(target:DropTarget) {
    const space=spaces.find(s=>s.id===target.spaceId);
    return !!space&&dragging.current.length>0&&dragging.current.every(id=>{
      const t=selectable.get(id);
      return !!t&&space.projectIds.includes(t.projectId)&&(!target.projectId||t.projectId===target.projectId);
    });
  }
  function transfer(items:string[],target?:DropTarget) {
    const projectIds=[...new Set(items.map(id=>selectable.get(id)!.projectId))];
    if(!projectIds.length)return;
    open({threadIds:items,projectId:projectIds[0]!,projectIds,selected:true,
      targetSpaceId:target?.spaceId,targetScope:target?.scope});
  }
  const controls:RowControls={selecting,ids:selected,select,startDrag,accept,
    endDrag:()=>{dragging.current=[];},
    drop:target=>{if(accept(target))transfer(dragging.current,target);dragging.current=[];},
  };
  async function copy(){
    try{
      const ok=await copyText({text:selected.map(id=>'@thread:'+id).join(' ')});
      setStatus(ok?'Скопировано':'Не удалось скопировать');
    }catch{setStatus('Не удалось скопировать');}
  }
  const toolbar=selecting&&<div className="pst-selection">
    <strong>Выбрано {selected.length}</strong>
    <button disabled={!selected.length} onClick={()=>transfer(selected)}>Перенос / копия</button>
    <button disabled={!selected.length} onClick={()=>void copy()}>Ссылки</button>
    <button onClick={reset}>Отмена</button>
    {status&&<span role="status">{status}</span>}
  </div>;
  return {root,controls,toolbar,reset,toggle:()=>selecting?reset():setMode(true)};
}
