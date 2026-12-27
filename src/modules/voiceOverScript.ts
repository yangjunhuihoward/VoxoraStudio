import {formatTime,readCues,timeInMilliseconds} from '../timedText';

export type Line={paragraphEnd?:boolean;speechRule?:string;basis?:number;chosen?:boolean;anchor?:boolean;id:string;text:string;start:number;end:number;estimated?:boolean;silent?:boolean;selected?:string;free?:boolean;spoken?:string};
export type Take={speechRule?:string;auto?:number;placed?:boolean;asset:string;line:string;name:string;text:string;samples:number;offset:number;lead:number;tail:number;tempo:number;
  uid?:string;locked?:boolean;voice?:string;rate?:number;spoken?:string;removed?:boolean;pending?:boolean;review?:boolean;delay?:number;drift?:number};
export type Session={editorText?:string;warp?:[number,number][];holds?:[number,number][];diagnostics?:unknown;draft?:string;finalVoice?:string;placements?:unknown[];protected?:number[][];diagnostic?:boolean;rows:Line[];takes:Take[];original:Line[];imports:string[];undo:Line[][];revision:string;
  exports:string[];mix?:string;wav?:string;stt?:string};
export const uuid=()=>crypto.randomUUID();
export const empty=():Session=>({rows:[],takes:[],original:[],imports:[],undo:[],exports:[],revision:uuid()});
export const stamp=(ms:number)=>formatTime(ms,'VTT');
export function parseScript(raw:string,length:number):Line[]{
 const text=raw.replace(/^\uFEFF/,'').trim().replace(/\r/g,'');
 if(!text)throw Error();
 if(text.startsWith('{')||text.startsWith('[{')){
   const json=JSON.parse(text);
   const lines=json.segments??json;
   if(!Array.isArray(lines))throw Error();
   return lines.map(r=>{
    if(typeof r.id!=='string'||typeof r.text!=='string')throw Error();
    return {id:r.id,text:r.text.trim(),spoken:typeof r.spoken==='string'?r.spoken:undefined,start:r.start,end:r.end};
   });
 }
 const blocks=text.split(/\n[ \t]*\n/);
 if(/^\[[^\]]+\]\s*\[/.test(text)){
  return blocks.map(block=>{
    const match=/^\[([a-zA-Z0-9_-]+)\]\s*\[(\S+)\s*-->\s*(\S+)\]\s*\n([\s\S]+)$/.exec(block);
    if(!match)throw Error();
    return {id:match[1],start:timeInMilliseconds(match[2])??-1,end:timeInMilliseconds(match[3])??-1,text:match[4].replace(/^Available:[\s\S]*?\nText: /,'').trim()};
  });
 }
 const cues=readCues(text,false);
 if(!cues&&(/-->|^WEBVTT/.test(text)))throw Error();
 return cues?cues.map((c,i)=>({id:String(i+1).padStart(3,'0'),start:timeInMilliseconds(c.start)!,end:timeInMilliseconds(c.end)!,text:c.text})):
  blocks.map((s,i)=>({id:String(i+1).padStart(3,'0'),text:s.trim(),estimated:true,
    start:Math.round(i*length/blocks.length),end:Math.round((i+1)*length/blocks.length)}));
}
export function valid(rows:Line[],end:number){
 return !!rows.length&&new Set(rows.map(r=>r.id)).size===rows.length&&rows.every((r,i)=>(r.free||r.text.trim())&&
   Number.isSafeInteger(r.start)&&Number.isSafeInteger(r.end)&&r.start>=(rows[i-1]?.end??0)&&r.end>r.start&&r.end<=end);
}
export function serialize(rows:Line[],format:string){
 if(format==='txt')return rows.map(r=>r.text).join('\n\n');
 return (format==='vtt'?'WEBVTT\n\n':'')+rows.map((r,i)=>{
  const start=formatTime(r.start,format==='srt'?'SRT':'VTT'),end=formatTime(r.end,format==='srt'?'SRT':'VTT');
  return (format==='structured'?'['+r.id+'] ['+start+' --> '+end+']':(i+1)+'\n'+start+' --> '+end)+'\n'+r.text;
 }).join('\n\n');
}
export function polished(rows:Line[],raw:string){
 const next=parseScript(raw,rows.at(-1)?.end??0);
 if(next.some(r=>r.estimated||!r.text.trim())||next.length!==rows.length||next.some((r,i)=>r.id!==rows[i].id))return null;
 return rows.map((r,i)=>({...r,text:next[i].text,spoken:next[i].spoken}));
}
export const duration=(take:Take)=>(take.samples/48-take.lead-take.tail)/take.tempo;
export function conflict(row:Line,t:Take,previous:number){
 return row.start+t.offset<previous||t.offset+duration(t)>row.end-row.start+.001||duration(t)<=0;
}
