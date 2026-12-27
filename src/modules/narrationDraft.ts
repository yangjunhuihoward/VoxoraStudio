import type {Line} from './voiceOverScript';

function weight(text:string){
 return Math.max(1,(text.match(/[\u3400-\u9fff]|\d|[A-Z](?=[A-Z])|[a-zA-Z]+|[，,。.!?]/g)??[]).length);
}
function stamp(s:string){
 const p=s.replace(',','.').split(':').map(Number);
 if(p.some(x=>!Number.isFinite(x)||x<0)||p.at(-1)!>=60||p.length===3&&p[1]>=60)throw Error('Invalid timestamp');
 return Math.round(p.reduce((a,b)=>a*60+b,0)*1000);
}
function split(text:string){
 return text.split(/\n+/).flatMap(p=>Array.from(new Intl.Segmenter(undefined,{granularity:'sentence'}).segment(p),s=>s.segment.trim())).filter(Boolean);
}
function distribute(parts:string[],start:number,end:number):Line[]{
 const weights=parts.map(weight),total=weights.reduce((a,b)=>a+b,0);
 let at=start,n=0;
 return parts.map((text,i)=>{
  const from=at;n+=weights[i];at=start+Math.round((end-start)*n/total);
  return {id:crypto.randomUUID(),text,start:from,end:Math.max(from+1,at),estimated:true}
 })
}
function plain(value:string,end:number){
 const paragraphs=value.split(/\n\s*\n/).map(split);
 const rows=distribute(paragraphs.flat(),0,end);
 let index=0;
 for(const paragraph of paragraphs){
  index+=paragraph.length;
  if(paragraph.length)rows[index-1].paragraphEnd=true;
 }
 return rows;
}

function clean(value:string){
 const text=value.replace(/^\uFEFF/,'').replace(/\r\n?|\u2028|\u2029/g,'\n').trim();
 return text.match(/^(?:\x60{3}|~~~)(?:srt|subrip|vtt|json|txt|plaintext|text)?[ \t]*\n([\s\S]*?)\n\s*(?:\x60{3}|~~~)$/i)?.[1]?.trim()??text;
}
export function subtitlePaste(raw:string,end:number){
 const text=clean(raw);
 if(/^WEBVTT\b/.test(text)||/^\s*[\[{][\s\S]*"text"\s*:[\s\S]*"(?:start|start_ms)"\s*:/.test(text)||/^\s*[\[{][\s\S]*"(?:start|start_ms)"\s*:[\s\S]*"text"\s*:/.test(text))return readScript(text,true,end);
 if(!/^(?:\d+[ \t]*\n\s*)?\d+:\d\d:\d\d[,.]\d{1,3}\s*-->\s*\d+:\d\d:\d\d[,.]\d{1,3}/u.test(text))return;
 return readScript(text,true,end);
}

export function readScript(value:string,srt:boolean,end:number){
 const text=clean(value);
 if(!text||!end)throw Error('Empty script or video');
 let rows:Line[];
 if(srt&&/^[\[{]/.test(text)){
  const data=JSON.parse(text);
  const cues=Array.isArray(data)?data:data.segments??data.rows;
  if(!Array.isArray(cues)||!cues.length)throw Error('Invalid cues');
  rows=cues.map((cue,i)=>{
   const time=(v:unknown)=>typeof v==='string'&&v.includes(':')?stamp(v):Number(v);
   const start=time(cue.start_ms??cue.start),stop=time(cue.end_ms??cue.end);
   if(!Number.isSafeInteger(start)||start<0||!Number.isSafeInteger(stop)||typeof cue.text!=='string')throw Error('Invalid cue');
   return {id:String(cue.id??i+1),start,end:stop,text:cue.text.trim()}
  });
 }else if(srt){
  rows=text.replace(/^WEBVTT[^\n]*\n+/,'').replace(/^NOTE(?:\s[^\n]*)?(?:\n[^\n]+)*\n\n/gm,'').replace(/^[ \t\u00a0]+|[ \t\u00a0]+$/gm,'').replace(/\u00a0(?=-->)|(?<=>)\u00a0/g,' ').split(/\n\s*\n/).map((block,i)=>{
   const m=/^(?:([^\n]+)\n)?((?:\d+:)?\d\d:\d\d[,.]\d{1,3})\s*-->\s*((?:\d+:)?\d\d:\d\d[,.]\d{1,3})[^\n]*\n([\s\S]+)$/.exec(block);
   if(!m||m[4].includes('-->'))throw Error('Invalid SRT cue '+(i+1));
   return {id:m[1]?.trim()||String(i+1),start:stamp(m[2]),end:stamp(m[3]),text:m[4].trim().replace(/\n/g,' ')}
  })
 }else{
  const marks=[...text.matchAll(/^(\d+:\d\d(?::\d\d)?(?:[,.]\d+)?)\s*$/gm)];
  if(!marks.length)return plain(text,end);
  if(marks[0].index!==0)throw Error('Text before first timestamp');
  rows=marks.map((m,i)=>({id:String(i+1).padStart(3,'0'),start:stamp(m[1]),end:marks[i+1]?stamp(marks[i+1][1]):end,
    text:text.slice(m.index!+m[0].length,marks[i+1]?.index).trim().replace(/\n/g,' ')}));
 }
 if(new Set(rows.map(r=>r.id)).size!==rows.length||rows.some((r,i)=>!r.text||r.end<=r.start||r.start>=end||(i&&r.start<rows[i-1].start)))throw Error('Check cue IDs, text and timestamps');
 return rows
}

// Reconcile intact paragraphs first. Only redistribute changed runs between references.
export function reconcile(value:string,old:Line[],end:number):Line[]{
 const parts=value.split(/\n\s*\n/).map(t=>t.trim()).filter(Boolean);
 if(!old.length||old.every(r=>r.estimated)){
  const pools=new Map<string,Line[]>();
  for(const r of old){
   if(!pools.has(r.text))pools.set(r.text,[]);
   pools.get(r.text)!.push(r);
  }
  return plain(value,end).map(r=>{
   const prior=pools.get(r.text)?.shift();
   return prior?{...prior,start:r.start,end:r.end,paragraphEnd:!!r.paragraphEnd}:r;
  });
 }
 const result:Line[]=[];
 let start=0,from=0;
 function flush(stop:number,to:number){
  const before=old.slice(from,to),after=parts.slice(start,stop);
  if(before.length===after.length){
   after.forEach((text,i)=>result.push({...before[i],text,spoken:undefined,selected:undefined,basis:undefined,chosen:false,silent:false}));
  }else if(after.length){
   const left=before[0]?.start??old[from-1]?.end??0;
   const right=before.at(-1)?.end??old[to]?.start??end;
   const a=Math.min(left,old[to]?.start??end);
   result.push(...distribute(after.flatMap(split),a,Math.max(a,right)));
  }
 }
 parts.forEach((text,i)=>{
  const j=old.findIndex((r,k)=>k>=from&&r.text.trim()===text);
  if(j<0)return;
  flush(i,j);result.push(old[j]);from=j+1;start=i+1;
 });
 flush(parts.length,old.length);
 return result
}

export function pauseKind(r:Line,next?:Line){
 const upcoming=next?.text.trim()??'';
 if(/\b(?:observe|demonstration|watch|notice|let's see|take a look|as you can see)\b|请看|观察|演示/i.test(r.text))return 'observe';
 if(/^(?:now\b|next\b|finally\b|in summary\b|let['’]s\b|首先|然后|接下来|最后)/i.test(upcoming))return 'topic';
 if(r.paragraphEnd)return 'paragraph';
 if(/[,;:，；：—-]$/.test(r.text)||/^(?:which|because|and|but|so that)\b/i.test(upcoming))return 'phrase';
 return 'sentence';
}

export function reserved(intervals:number[][]){
 let end=0,total=0;
 for(const [a,b] of [...intervals].sort((x,y)=>x[0]-y[0])){
  total+=Math.max(0,b-Math.max(end,a));end=Math.max(end,b);
 }
 return total
}

// Capacity diagnosis only. The backend owns placement and checks every measured frame.
export function pressure(groups:{r:Line;list:{samples:number;lead:number;tail:number}[];request:{fixed:number|null}}[],total:number,protectedTimes:number[][]){
 const regions=new Map<string,{indices:number[];used:number;space:number}>();
 let left=0;
 const stops=groups.map(g=>g.request.fixed);
 let right=total;
 for(let i=groups.length-1;i>=0;i--){
  const fixed=stops[i];stops[i]=right;
  if(fixed!==null)right=fixed;
 }
 groups.forEach(({r,list,request},i)=>{
  if(request.fixed!==null)left=request.fixed;
  let a=left,b=stops[i]??total;
  for(const [start,end] of protectedTimes){
   if(end<=r.start*48)a=Math.max(a,end);
   else b=Math.min(b,start);
  }
  // Reversed endpoints are an invalid placement, never a zero-second text budget.
  if(b<=a||a<0||b>total)throw Error('Invalid fixed position · '+r.id);
  const key=a+'-'+b;
  const region=regions.get(key)??{indices:[],used:0,space:Math.max(0,b-a)};
  region.indices.push(i);
  region.used+=Math.min(...list.map(t=>t.samples-48*(t.lead+t.tail)));
  regions.set(key,region);
 });
 return [...regions.values()].filter(g=>g.used>g.space).sort((a,b)=>(b.used-b.space)-(a.used-a.space));
}
