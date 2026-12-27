// Positions in original 48 kHz ticks. A held picture maps to one source instant.
export function correspondingTime(seconds:number,generated:boolean,holds:[number,number][]=[],warp:[number,number][]=[]){
 const at=seconds*48000;
 if(warp.length>1){
  const from=generated?1:0,to=1-from;
  let lo=0,hi=warp.length-1;
  while(hi-lo>1){
   const mid=(hi+lo)>>1;
   if(warp[mid][from]<=at)lo=mid;else hi=mid;
  }
  const a=warp[lo],b=warp[hi];
  return (a[to]+(at-a[from])*(b[to]-a[to])/(b[from]-a[from]))/48000;
 }
 let delta=0;
 for(const [point,length] of holds){
  if(generated){
   if(at<point+delta)break;
   if(at<point+delta+length)return point/48000;
  }else{
   if(at<point)break;
   if(length<0&&at<point-length)return (point+delta)/48000;
  }
  delta+=length;
 }
 return (generated?at-delta:at+delta)/48000;
}
