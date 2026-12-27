import {type Line,type Take,stamp} from './voiceOverScript';

export function units(s:string){
 return (s.match(/\p{Script=Han}|[A-Z]{2,}(?![a-z])|[0-9]|[a-zA-Z]+|\p{L}+|[.:/，,。！？!?;-]/gu)??[]).reduce((sum,t)=>
 sum+(/^[A-Z]{2,}$/.test(t)?t.length:/^\d$/.test(t)?1.1:/^[.:/，,。！？!?;-]$/.test(t)?.46:Math.max(1,t.length/7)),0);
}
export function calibration(takes:Take[],voice:string,language:string){
 const history=takes.filter(t=>t.voice===voice&&t.samples&&t.spoken&&!t.removed);
 const seconds=history.reduce((s,t)=>s+t.samples/48000*(t.rate??100)/100,0);
 const rate=seconds?history.reduce((s,t)=>s+units(t.spoken!),0)/seconds:language.startsWith('zh')?4:2.35;
 return {rate,observations:history.length};
}
export function budget(r:Line,rate:number){
 const seconds=(r.end-r.start)/1000;
 return {available:seconds,target:seconds*.95,min:seconds*.9,max:seconds*.98,
   suggested:[Math.round(seconds*.9*rate),Math.round(seconds*.98*rate)],estimate:units(r.spoken||r.text)/rate};
}
export function timingScript(rows:Line[],original:Line[],rate:number,voice:string,json:boolean){
 const segments=rows.map(r=>{
  const source=original.find(x=>x.id===r.id)??r;
  return {id:r.id,start:r.start,end:r.end,original:source.text,originalStart:source.start,originalEnd:source.end,
   text:r.text,spoken:r.spoken,...budget(r,rate)};
 });
 if(json)return JSON.stringify({format:'voxora.script.v2',voice,speed:1,timestamps:'ms',budgets:'seconds',segments},null,2);
 return segments.map(r=>'['+r.id+'] ['+stamp(r.start)+' --> '+stamp(r.end)+']\n'+
  'Available: '+r.available.toFixed(3)+' s · Target: '+r.target.toFixed(3)+' s · Range: '+r.min.toFixed(3)+'–'+r.max.toFixed(3)+' s\n'+
  'Spoken words / syllables: '+r.suggested.join('–')+' · '+voice+' · 1.00x\nOriginal: '+r.original+'\nText: '+r.text).join('\n\n');
}
export const instructions=(translate:boolean)=> (translate?'Translate into the requested language':'Polish the narration')+
 ' using natural professional speech. Return one [ID] [HH:MM:SS.mmm --> HH:MM:SS.mmm] header and narration only per block, with blank lines between blocks. Preserve IDs, timestamps, order, essential meaning, IP and MAC addresses, interface names, commands and technical identifiers. Respect each time budget. Remove repetition without adding facts.';
export function nextRate(ms:number,slot:number){
 if(!(ms>0&&slot>0)||ms>=slot*.9&&ms<=slot*.98)return 100;
 return Math.min(110,Math.max(90,Math.round(ms/(slot*.95)*100)));
}
