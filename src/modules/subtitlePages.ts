import type {Line,Session} from './voiceOverScript';
import {correspondingTime} from './dubTime';
import {technicalSpeech} from './technicalSpeech';

type Measure=(s:string)=>number;
type Page={lines:string[];start:number;end:number};
const graphemes=new Intl.Segmenter(undefined,{granularity:'grapheme'});
const terminal=/[.!?。！？][”’"']?$/u;
const phrase=/[,;:，；：、]$/u;

export function subtitleRows(data:Session,rows:Line[],generated:boolean,valid:boolean){
 return rows.map((r,i)=>{
  if(!generated&&!r.estimated)return r;
  if(!valid)return r.estimated?undefined:r;
  const p=data.placements?.[i] as {ai_start:number;expected_frames:number;asset:string;tempo:number;lead:number;tail:number}|undefined;
  if(!p||!Number.isFinite(p.ai_start))return undefined;
  const take=!p.expected_frames?data.takes.find(t=>t.asset===p.asset):undefined;
  const frames=p.expected_frames||((take?.samples??0)-48*((p.lead||0)+(p.tail||0)))/(p.tempo||1);
  if(!(frames>0))return undefined;
  // Resolved placements already include holds, trims and tempo. Only an
  // untimed original needs the inverse map back to source picture time.
  const ms=(tick:number)=>generated?tick/48:correspondingTime(tick/48000,true,data.holds,data.warp)*1000;
  return {...r,start:ms(p.ai_start),end:ms(p.ai_start+frames)};
 }).filter((r):r is Line=>!!r&&r.end>r.start);
}

export function currentCue<T extends {start:number;end:number}>(rows:T[],ms:number){
 return rows.find(r=>r.start<=ms&&ms<r.end);
}

function tokens(text:string,width:number,measure:Measure){
 const parts=text.match(/\.\d{1,3}\b|(?:ping|arp|tracert|ipconfig)\s+(?:[-/]\w+|[\w.:/-]+)|\d+(?:\.\d+)?\s+(?:[kGM]?[bB]ps|[kGM]?Hz|ms|kg|km|MB|GB)\b|[\p{Script=Latin}\d_]+(?:[.:/+'’-][\p{Script=Latin}\d_]+)*|\s+|[^\s]/gu)??[];
 const result:string[]=[];
 let prefix='';
 for(const part of parts){
  if(/^\s+$/.test(part)){prefix=' ';continue}
  if(!prefix&&result.length&&/^[.,:;!?)，。；：？！、”’%"']$/u.test(part)&&measure(result.at(-1)!+part)<=width){
   result[result.length-1]+=part;
  }else if(measure(part)<=width)result.push(prefix+part);
  else{
   // Only break an oversized identifier when even a whole line cannot fit it.
   let word=prefix;
   for(const {segment} of graphemes.segment(part)){
    if(word.trim()&&measure(word+segment)>width){result.push(word);word=''}
    word+=segment;
   }
   result.push(word);
  }
  prefix='';
 }
 return result;
}

function weight(text:string){
 const spoken=technicalSpeech(text,'en','kokoro-82m');
 const units=spoken.match(/[a-z]+|\d|[\u3400-\u9fff]|[.!?。！？,，;；]/gi)??[];
 return units.reduce((sum,w)=>sum+(terminal.test(w)?1.1:phrase.test(w)?.55:.65+.1*Math.min(w.length,10)),.1);
}

export function pages(row:Line,width:number,measure:Measure):Page[]{
 if(width<=0)return [];
 const words=tokens(row.text,width,measure);
 const slice=(i:number,j:number)=>words.slice(i,j).join('').trim();
 function limit(i:number){
  let j=i;
  while(j<words.length&&measure(slice(i,j+1))<=width)j++;
  return Math.max(i+1,j);
 }
 const blocks:string[][]=[];
 for(let i=0;i<words.length;){
  const first=limit(i);
  if(first>=words.length){blocks.push([slice(i,first)]);break}
  const capacity=Math.min(words.length,limit(first));
  let end=capacity;
  if(capacity<words.length){
   let best=-Infinity;
   for(let k=i+1;k<=capacity;k++){
    const part=slice(i,k);
    const fill=measure(part)/width;
    if(fill<.78)continue;
    const tail=measure(slice(k,Math.min(words.length,k+capacity-i)))/width;
    const score=Math.min(1.65,fill)+(terminal.test(part)?.9:phrase.test(part)?.38:0)-Math.max(0,.8-tail);
    if(score>best){best=score;end=k}
   }
  }
  const whole=slice(i,end);
  if(measure(whole)<=width)blocks.push([whole]);
  else{
   let best=Infinity,split=first;
   for(let k=first;k>i;k--){
    const a=slice(i,k),b=slice(k,end);
    const right=measure(b);
    if(right>width)break;
    const cost=Math.abs(measure(a)-right)/width-(terminal.test(a)?.28:phrase.test(a)?.18:0);
    if(cost<best){split=k;best=cost}
   }
   blocks.push([slice(i,split),slice(split,end)]);
  }
  i=end;
 }
 const weights=blocks.map(lines=>weight(lines.join(' ')));
 const total=weights.reduce((a,b)=>a+b,0);
 const minimum=Math.min(1000,(row.end-row.start)/blocks.length*.65);
 const remaining=row.end-row.start-minimum*blocks.length;
 let start=row.start,used=0;
 return blocks.map((lines,i)=>{
  used+=weights[i];
  const end=i===blocks.length-1?row.end:row.start+(i+1)*minimum+remaining*used/total;
  const page={start,end,lines};
  start=end;
  return page;
 });
}
