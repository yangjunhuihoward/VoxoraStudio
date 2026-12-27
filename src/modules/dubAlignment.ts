import type {Session,Line,Take} from './voiceOverScript';

export const identity=(t:Take)=>t.uid??t.asset;
// A byte-identical WAV may belong to several distinct synthesis requests.
// Keep the first legacy reference intact and disambiguate later records once.
export function distinctTakes(takes:Take[],uid:()=>string){
 const seen=new Set<string>();
 return takes.map(t=>{
  const key=JSON.stringify([t.line,identity(t)]);
  if(seen.has(key))return {...t,uid:uid()};
  seen.add(key);
  return t;
 });
}
export function selected(s:Session,r:Line){
 return s.takes.find(t=>t.line===r.id&&identity(t)===r.selected&&!t.removed&&!t.pending);
}
export function timingIssues(s:Session,total:number){
 const bad=new Set<string>();
 let last=-7200;
 for(const r of s.rows){
  const t=selected(s,r);
  if(!t)continue;
  const at=r.start*48+Math.round(t.offset*48);
  const end=at+Math.round((t.samples-48*(t.lead+t.tail))/t.tempo);
  if(!Number.isSafeInteger(end)||at<last||end<=at||end>total||
    (r.anchor&&at!==r.start*48)||s.protected?.some(([a,b])=>at<b&&end>a))bad.add(r.id);
  last=Math.max(last,end);
 }
 return bad;
}
export function candidateRows(s:Session,explicit:boolean,releaseLegacy=false){
 return s.rows.flatMap(r=>{
  const t=selected(s,r);
  if(!t)return [];
  const legacy=!!t.voice&&!t.locked&&!r.anchor&&!t.placed&&t.auto===undefined&&t.offset!==0;
  const pinned=!!(t.locked||r.anchor||t.placed||!t.voice||legacy&&!releaseLegacy);
  if(t.tempo!==1||t.text!==r.text||t.review||t.voice&&t.spoken!==(r.spoken||r.text))throw Error('Review');
  const list=[t];
  if(!pinned&&!r.chosen&&!t.lead&&!t.tail&&(explicit||t.auto!==undefined)){
   for(const a of s.takes){
    if(a.line===r.id&&a.voice===t.voice&&a.text===t.text&&a.spoken===t.spoken&&a.rate&&a.rate>=85&&a.rate<=115&&
       !a.removed&&!a.pending&&!a.review&&!a.placed&&!a.locked&&!a.lead&&!a.tail&&a.tempo===1&&
       a.samples<t.samples&&(!a.offset||a.auto!==undefined)&&list.length<32)list.push(a);
   }
  }
  return [{r,list,pinned,legacy,request:{basis:r.basis,start:r.start*48,end:r.end*48,
   fixed:pinned?Math.round((r.start+t.offset)*48):null,choices:list.map(a=>({asset:a.asset,lead:a.lead,tail:a.tail,rate:a.rate??100}))}}];
 });
}
export function place(s:Session,groups:ReturnType<typeof candidateRows>,plan:{start:number;end:number;choice:number}[],total:number){
 if(groups.length!==plan.length)throw Error('Review');
 const changes=new Map<string,Take>(),picks=new Map<string,string>();
 groups.forEach(({r,list,pinned},i)=>{
  const p=plan[i],a=list[p.choice],offset=(p.start-r.start*48)/48;
  if(!a||p.end-p.start!==a.samples-48*(a.lead+a.tail)||!Number.isSafeInteger(p.start)||
     (pinned&&Math.round(offset*48)!==Math.round(a.offset*48)))throw Error('Review');
  picks.set(r.id,identity(a));
  if(!pinned)changes.set(identity(a),{...a,offset,auto:offset});
 });
 const next={...s,rows:s.rows.map(r=>picks.has(r.id)?{...r,basis:r.basis??selected(s,r)!.samples,selected:picks.get(r.id)}:r),
  takes:s.takes.map(t=>changes.get(identity(t))??t)};
 if(timingIssues(next,total).size)throw Error('Review');
 return next;
}
