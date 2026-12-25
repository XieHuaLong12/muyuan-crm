import { z } from 'zod';
import { documentSchema, label, vertex, type Artwork, type Vertex } from './assistant-canvas';

export const editModes={expand:'扩写',rename:'改字',reorder:'重排',link:'关联',remove:'局部删除'};
export type EditMode=keyof typeof editModes;
const index=z.number().int().min(1).max(40);
const safeTitle=label.refine(t=>!/[<>@`\\/:0-9]|\w\.\w|\p{Cc}/iu.test(t),'建议仅接受简短的纯文字');
const unique=(values:number[])=>new Set(values).size===values.length;
export const patchSchema=z.discriminatedUnion('mode',[
  z.object({mode:z.literal('expand'),children:z.array(safeTitle).min(1).max(5)}).strict(),
  z.object({mode:z.literal('rename'),title:safeTitle}).strict(),
  z.object({mode:z.literal('reorder'),order:z.array(index).min(2).max(40).refine(unique)}).strict(),
  z.object({mode:z.literal('link'),links:z.array(z.object({to:index,source:z.enum(['customer','product','order']),index}).strict()).min(1).max(5)}).strict(),
  z.object({mode:z.literal('remove'),remove:z.array(index).min(1).max(5).refine(unique)}).strict(),
]);
export type BranchPatch=z.infer<typeof patchSchema>;
export type BranchSuggestion={baseRevision:number;nodeId:string;model:string;children:string[];patch:BranchPatch;diff:string[]};

// 模型只接触短编号。实际应用时从原基础版本还原范围，不接受模型提供的记录 ID、坐标或对象路径。
export function branchScope(a:Artwork,nodeId:string) {
  const c=a.content,parent=c.nodes.find(n=>n.id===nodeId);
  if(!parent||a.kind!=='mindmap')throw Error('请选择导图节点');
  const direct=new Set(c.edges.filter(e=>e.from===parent.id).map(e=>e.to));
  const children=c.nodes.filter(n=>direct.has(n.id)).slice(0,40);
  const childInfo=children.map((node,i)=>({
    node,index:i+1,leaf:!c.edges.some(e=>e.from===node.id)
  }));
  const authorized=new Map(a.rows.map(r=>[r.id,r]));
  const customers=parent.customers.slice(0,40).map(id=>{
    const row=authorized.get(id);
    if(!row)throw Error('客户范围已变化，请刷新作品');
    return row;
  });
  return {parent,childInfo,customers};
}

export function applyBranchPatch(a:Artwork,nodeId:string,raw:unknown,makeId=()=>crypto.randomUUID()){
  const patch=patchSchema.parse(raw);
  const {parent,childInfo,customers}=branchScope(a,nodeId);
  const content=structuredClone(a.content),diff:string[]=[];
  const pick=(i:number)=>{
    const entry=childInfo[i-1];
    if(!entry)throw Error('只可编辑本节点下的直接子节点');
    return entry;
  };
  const node=(v:Vertex)=>content.nodes.find(candidate=>candidate.id===v.id)!;
  const tagged=(v:Vertex)=>'「'+v.label+'」';
  if(patch.mode==='expand'){
    const horizontal=content.direction==='right';
    node(parent).collapsed=false;
    for(const title of patch.children){
      let x=parent.x+(horizontal?288:0),y=parent.y+(horizontal?0:162);
      while(content.nodes.some(n=>Math.abs(n.x-x)<232&&Math.abs(n.y-y)<112)){
        if(horizontal)y+=116;else x+=242;
      }
      const child=vertex(makeId(),title,x,y);
      content.nodes.push(child);
      content.edges.push({from:nodeId,to:child.id,label:''});
      diff.push('新增子节点 '+tagged(child));
    }
  }else if(patch.mode==='rename'){
    if(parent.label===patch.title)throw Error('建议与现有标题相同');
    node(parent).label=patch.title;
    diff.push('节点改字 '+tagged(parent)+' → 「'+patch.title+'」');
  }else if(patch.mode==='reorder'){
    const available=childInfo.filter(i=>!i.node.locked);
    if(available.length!==patch.order.length||patch.order.some(i=>pick(i).node.locked))throw Error('重排必须包含所有可移动的直接子节点，不得移动锁定位置');
    const ordered=patch.order.map(i=>pick(i).node);
    const axis=content.direction==='right'?'y':'x';
    const slots=available.map(i=>i.node).sort((l,r)=>l[axis]-r[axis]);
    const targets=new Set(slots.map(v=>v.id));
    let next=0;
    content.nodes=content.nodes.map(v=>{
      if(!targets.has(v.id))return v;
      const item=ordered[next],slot=slots[next++];
      if(item.id!==slot.id)diff.push('位置 '+next+' '+tagged(slot)+' → '+tagged(item));
      return {...item,x:slot.x,y:slot.y};
    });
    if(!diff.length)throw Error('建议与现有顺序相同');
  }else if(patch.mode==='link'){
    for(const link of patch.links){
      const target=node(pick(link.to).node);
      if(link.source==='customer'){
        const customer=customers[link.index-1];
        if(!customer||target.customers.includes(customer.id))throw Error('只能新增本节点已关联且目标尚未关联的客户');
        target.customers.push(customer.id);
        diff.push(tagged(target)+' 新增关联客户「'+customer.name+'」 · '+(customer.city||customer.country||'城市未登记'));
      }else{
        const key=link.source==='product'?'productId':'orderId';
        if(link.index!==1||!parent[key]||target[key])throw Error('只能沿用本节点已有的产品或订单，不可改写原关联');
        target[key]=parent[key];
        diff.push(tagged(target)+' 关联 '+tagged(parent)+' 的'+(key==='productId'?'产品':'订单'));
      }
    }
  }else{
    const removed=new Set<string>();
    for(const i of patch.remove){
      const {node:target,leaf}=pick(i);
      if(!leaf||target.locked)throw Error('仅能删除未锁定且没有下级的直接子节点');
      removed.add(target.id);
      diff.push('删除 '+tagged(target)+'，移除 '+target.customers.length+' 个客户关联。CRM 客户、产品、订单及任务均保留。');
    }
    content.nodes=content.nodes.filter(n=>!removed.has(n.id));
    content.edges=content.edges.filter(e=>!removed.has(e.to));
  }
  return {content:documentSchema.parse({kind:'mindmap',content}).content,diff,patch};
}
