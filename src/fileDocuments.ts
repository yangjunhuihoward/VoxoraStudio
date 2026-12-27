import {projectCall} from './projectClient';

// Queue writes per document and reject stale revisions in the sidecar.
const tails = new Map<string, Promise<unknown>>();
const failed = new Set<string>();
const versions = new Map<string, number>();
export function fileDocument<T extends object>(key:string, value?:T):Promise<T|undefined> {
  const previous = tails.get(key) ?? Promise.resolve();
  const next = previous.catch(()=>undefined).then(async()=>{
    if(!value || !versions.has(key)){
      const read = await projectCall('session_document',{payload:{key}});
      versions.set(key,read.revision);
      if(!value)return read.value as T|undefined;
    }
    const result = await projectCall('session_document',{payload:{key,value,expected:versions.get(key)}});
    versions.set(key,result.revision);
    return value;
  });
  tails.set(key,next);
  const clear = ()=>{if(tails.get(key)===next)tails.delete(key)};
  void next.then(()=>{if(value)failed.delete(key);clear()},()=>{if(value)failed.add(key);clear()});
  return next;
}
export async function flushDocuments(){
  while(tails.size)await Promise.all([...tails.values()]);
  if(failed.size)throw new Error('Session documents not saved');
}
