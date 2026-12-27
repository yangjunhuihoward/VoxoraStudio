// Voice-over only. Always derive from the editable cue, never from a prior take.
export const speechRules = 'technical-en-2';
const small='zero one two three four five six seven eight nine ten eleven twelve thirteen fourteen fifteen sixteen seventeen eighteen nineteen'.split(' ');
function number(s:string):string {
 const n=Number(s);
 if(/^0\d/.test(s)||n>=10000)return digits(s);
 if(n<20)return small[n];
 if(n<100)return 'zero ten twenty thirty forty fifty sixty seventy eighty ninety'.split(' ')[Math.floor(n/10)]+(n%10?'-'+small[n%10]:'');
 const base=n>=1000?1000:100;
 return number(String(Math.floor(n/base)))+(base===100?' hundred':' thousand')+(n%base?' '+number(String(n%base)):'');
}
function digits(s:string):string{return [...s.toUpperCase()].map(c=>small[Number(c)]??c).join(' ')}
const words:Record<string,string>={
 'Wi-Fi':'why fie',ARP:'arp',RARP:'reverse arp',MAC:'mac',LAN:'lan',WAN:'wan',WLAN:'W lan',VLAN:'V lan',NAT:'nat',PAT:'pat',NIC:'nick',
 RIP:'rip',VXLAN:'V X lan',VTEP:'V tep',SID:'sid',PIM:'pim',IPsec:'I P sec','SD-WAN':'S D wan','Nokia SR OS':'Nokia S R O S',
 RAM:'ram',GUI:'gooey',VMware:'V M ware',JSON:'jay son','TCP/IP':'T C P slash I P'
};
for(const term of 'IP ICMP TCP UDP DNS DHCP HTTP HTTPS FTP SSH SSL TLS SNMP NTP SMTP ACL MTU TTL OSI QoS PoE STP RSTP MSTP LACP CDP LLDP BGP eBGP iBGP OSPF IS-IS EIGRP MPLS LDP RSVP RSVP-TE LSP VRF VPRN VPLS EVPN SR-MPLS PE CE IGMP GRE SDN IOS CPU GPU SSD HDD USB API AI LLM TTS STT CLI VM VPC AWS HTML URL PDF'.split(' '))words[term]=digits(term.replaceAll('-',''));
for(const term of ['IPv4','IPv6','ICMPv6','OSPFv2','OSPFv3','SRv6'])words[term]=digits(term.split('v')[0])+' version '+small[+term.slice(-1)];
const net=/\b(router|routing|interface|port|gateway|network\w*|switch\w*|hosts?|packets?|traffic|subnet|addresses|address|Ethernet|ping|VLAN|ARP|ICMP|IP|Cisco|MPLS|BGP|OSPF|TCP|UDP|DHCP|frames?|topology|LAN|NAT|IPv[46])\b/i;
const ipv4=String.raw`\d{1,3}(?:\.\d{1,3}){3}`;
function octet(s:string){
 // Network training convention: read a three-digit octet as one digit and a pair.
 if(s.length<3)return number(s);
 return digits(s[0])+' '+number(s.slice(1));
}
function ip(value:string):string{
 const [addr,prefix]=value.split('/');
 const suffix=prefix===undefined?'':' slash '+number(prefix);
 if(!addr.includes(':')){
  const parts=addr.split('.');
  if(parts.length!==4||parts.some(p=>!p||+p>255||/^0\d/.test(p))||+prefix>32)return value;
  return parts.map(octet).join(' dot ')+suffix;
 }
 const halves=addr.split('::');
 if(halves.length>2||+prefix>128)return value;
 let count=0;
 const result=[];
 for(const half of halves){
  const groups=[];
  if(half)for(const g of half.split(':')){
   if(/^[a-f\d]{1,4}$/i.test(g)){groups.push(digits(g));count++}
   else if(g.includes('.')&&addr.endsWith(g)&&ip(g)!==g){groups.push(ip(g));count+=2}
   else return value;
  }
  result.push(groups.join(' colon '));
 }
 return (halves.length===1?count===8:count<8)?result.join(' double colon ').trim()+suffix:value;
}
const domain=String.raw`(?:[a-zA-Z0-9](?:[a-zA-Z0-9-]{0,61}[a-zA-Z0-9])?\.)+[a-zA-Z]{2,63}`;
function hostName(name:string){
 return name.split('.').map(label=>/^www$/i.test(label)?'double u double u double u':label.replaceAll('-',' dash ')).join(' dot ');
}
function address(s:string){
 const mail=s.match(/^([^@]+)@(.+)$/);
 if(mail)return mail[1].replaceAll('.',' dot ').replaceAll('_',' underscore ').replaceAll('+',' plus ').replaceAll('-',' dash ')+' at '+hostName(mail[2]);
 const m=s.match(/^(?:(https?):\/\/)?([^:/?#]+)(?::(\d+))?([\s\S]*)$/i);
 if(!m)return s;
 const [,protocol,host,port,path]=m;
 if(port&&+port>65535)return s;
 const symbols:Record<string,string>={'/':'slash','.':'dot','?':'question mark','&':'and','=':'equals','#':'hash','-':'dash','_':'underscore'};
 const suffix=path.replace(/[/.?&=#_-]/g,c=>' '+symbols[c]+' ').replace(/\s+/g,' ').trim();
 return [(protocol?digits(protocol)+' colon slash slash':''),/^\d/.test(host)&&/^[\d.]+$/.test(host)?ip(host):hostName(host),
  port?'port '+number(port):'',suffix].filter(Boolean).join(' ');
}
const patterns=[
 '[a-zA-Z0-9_+%-]+(?:\\.[a-zA-Z0-9_+%-]+)*@'+domain,
 '(?:[Hh][Tt][Tt][Pp][Ss]?://(?:'+domain+'|'+ipv4+')|'+domain+')(?::\\d+)?(?:[/?#][^\\s<>"，。]*[a-zA-Z0-9_/#=-])?',
 '(?:[Pp]ort|[Pp]orts)\\s+\\d{1,5}',
 '(?:[a-fA-F0-9]{2}[:-]){5}[a-fA-F0-9]{2}','(?:[a-fA-F0-9]{4}\\.){2}[a-fA-F0-9]{4}',
 '(?:[a-fA-F0-9]{0,4}:){2,8}(?:'+ipv4+'|[a-fA-F0-9]{0,4})(?:/\\d+)?',ipv4+'(?:/\\d+)?',
 '\\.\\d{1,3}','MAC(?: address)? (?:ending in|ends in|suffix) [a-fA-F0-9]{2,12}',
 '(?:Fa|Gi|FastEthernet|GigabitEthernet)\\d+(?:/\\d+)+','(?:PC|SW|PE|CE|R|VLAN ?|Layer |L)\\d+',
 '\\d+(?:\\.\\d+)? ?(?:[GMKk]?[bB]ps|[GMk]Hz)','(?:arp|ping|tracert|netstat|ipconfig) (?:-|/)[a-zA-Z]+',
 ...Object.keys(words).sort((a,b)=>b.length-a.length)
];
const token=new RegExp('(?<![\\w])(?:'+patterns.join('|')+')(?![\\w])','g');
export function technicalSpeech(source:string,language:string,engine:string){
 if(!/^en(?:-|$)/i.test(language)||!engine)return source;
 const result=source.replace(token,(s:string,i:number)=>{
  const before=source.slice(Math.max(0,i-90),i);
  const after=source.slice(i+s.length,i+s.length+90);
  const context=before.split(/[!?;\n]|\.\s/).pop()+' '+after.split(/[!?;\n]|\.\s/)[0];
  const network=net.test(context)||/\b(?:routing|routes?|protocols?|next hop|Ethernet|provider edge|multicast)\b/i.test(context);
  if(/^ports?\s+\d/i.test(s))return +s.split(/\s+/)[1]<=65535?s.replace(/\d+$/,number):s;
  if(/^(?:[a-f\d]{2}[:-]){5}[a-f\d]{2}$/i.test(s)||/^(?:[a-f\d]{4}\.){2}[a-f\d]{4}$/i.test(s))return s.split(/[.:-]/).map(digits).join(', ');
  if(s.includes('@')||/^https?:\/\//i.test(s)||/\.[A-Za-z]{2,}(?:[/:?#]|$)/.test(s)){
   if(/\b(?:version|release|build|firmware)\s*$/i.test(before)||/^(?:[a-z]\.)+[a-z]$/i.test(s)||/^(?:e\.g|i\.e|etc\.etc)$/i.test(s))return s;
   return address(s);
  }
  if(/^MAC /.test(s))return 'mac'+s.slice(3).replace(/[\da-f]+$/i,digits);
  if(s.includes(':')||/^\d+\.\d+\./.test(s)){
   if(/\b(?:version|release|build|date|firmware|v)\s*$/i.test(before)||/\d\.$/.test(before)||/^\.\d/.test(after))return s;
   return ip(s);
  }
  if(s.startsWith('.'))return !/[\d.]$/.test(before)&&!/^\.\d/.test(after)&&network&&+s.slice(1)<256?'dot '+digits(s.slice(1)):s;
  const iface=s.match(/^(Fa|Gi|FastEthernet|GigabitEthernet)(\d.*)/);
  if(iface)return (s.startsWith('F')?'Fast':engine==='kokoro-82m'?'giga bit':'Gigabit')+' Ethernet '+iface[2].split('/').map(number).join(' slash ');
  const dev=s.match(/^([A-Za-z]+) ?(\d+)$/);
  if(dev){
   const [,name,id]=dev;
   const types:Record<string,string>={PC:'P C',SW:'switch',R:'router',PE:'P E',CE:'C E',VLAN:'V lan',Layer:'layer',L:'layer'};
   if(types[name])return network||name==='VLAN'||name==='Layer'||name==='PC'?types[name]+' '+number(id):s;
  }
  const unit=s.match(/^(\d+(?:\.\d+)?) ?([kKMG]?)([bB]ps|Hz)$/);
  if(unit){
   const [,n,p,u]=unit;
   const [whole,fraction]=n.split('.');
   return number(whole)+(fraction?' point '+digits(fraction):'')+' '+({K:'kilo',M:'mega',G:'giga'}[p.toUpperCase()]??'')+(u==='Hz'?'hertz':(u==='Bps'?'byte':'bit')+(+n===1?'':'s')+' per second');
  }
  if(/ [-/]/.test(s))return s.replace(/ ([-/])(\w+)/,(_,f,a)=>(f==='-'?' dash ':' slash ')+digits(a));
  if(s==='IOS'?!/\bCisco\b/i.test(context):/^(PAT|RIP|SID|PE|CE|PIM|GRE|NAT)$/.test(s)&&!network)return s;
  const term=words[s]??s;
  if(engine!=='kokoro-82m')return term;
  // Michael sometimes drops the initial vowel before P at a sentence boundary.
  return (i===0?term.replace(/^I P\b/,'Eye P'):term).replace(/^A /,'ay ');
 });
 return result;
}
