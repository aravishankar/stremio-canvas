import https from 'node:https';
import { lookup } from 'node:dns/promises';
import { isIP } from 'node:net';

// Resolve once and pin the connection, including on redirects.
function publicIPv4(address) {
  const [a,b,c] = address.split('.').map(Number);
  return isIP(address) === 4 && !(
    [0,10,127].includes(a) || a >= 224 || (a === 100 && b >= 64 && b <= 127) ||
    (a === 169 && b === 254) || (a === 172 && b >= 16 && b <= 31) ||
    (a === 192 && (b === 168 || b === 0 || (b === 88 && c === 99))) ||
    (a === 198 && (b === 18 || b === 19 || (b === 51 && c === 100))) ||
    (a === 203 && b === 0 && c === 113)
  );
}

export async function remote(url, { headers = {}, signal, onResponse } = {}, redirects = 0) {
  const target = new URL(url);
  if (target.protocol !== 'https:' || target.username || target.password || target.port || redirects > 6)
    throw new Error('Expected a public HTTPS source.');
  const {address} = await lookup(target.hostname, {family: 4});
  if (!publicIPv4(address)) throw new Error('Expected a public HTTPS source.');
  const response = await new Promise((resolve,reject) => {
    const req = https.get(target, {headers:{'user-agent':'Stremio-Canvas/1.0',accept:'*/*',...headers}, signal, family:4, autoSelectFamily:false, agent:false,
      lookup: (_name,_opts,done) => done(null,address,4)}, resolve);
    req.setTimeout(45000, () => req.destroy(Object.assign(new Error('Source timed out.'),{code:'ETIMEDOUT'})));
    req.on('error',reject);
  });
  if ([301,302,303,307,308].includes(response.statusCode) && response.headers.location) {
    response.destroy();
    const next = new URL(response.headers.location,target);
    const forwarded = next.origin === target.origin ? headers :
      Object.fromEntries(Object.entries(headers).filter(([name])=>['range','user-agent','accept'].includes(name.toLowerCase())));
    return remote(next, {headers:forwarded,signal,onResponse}, redirects+1);
  }
  onResponse?.(target,headers,response.statusCode);
  return response;
}

// Byte-range reads of one file share its resolved URL. Re-resolve a rejected
// cached URL once, using the original add-on URL and its original headers.
export async function mediaResponse(item,rangeHeaders,signal,request=remote) {
  async function open(location,headers,range=rangeHeaders) {
    return request(location,{headers:{...headers,...range},signal,onResponse:(target,sent,status)=>{
      const host=target.hostname.toLowerCase();
      item.service=/(^|\.)torbox\.app$/.test(host)?'TorBox':/(^|\.)torrentio\.strem\.fun$/.test(host)?'Torrentio':'Media host';
      if((status===200 || status===206) && target.href!==item.url){
        item.destination={url:target.href,headers:Object.fromEntries(Object.entries(sent).filter(([name])=>name.toLowerCase()!=='range'))};
      }
    }});
  }
  const saved=item.destination;
  if(saved){
    const r=await open(saved.url,saved.headers);
    if(![400,401,403,404,410].includes(r.statusCode))return r;
    r.destroy();
    if(item.destination===saved)delete item.destination;
  }
  const result=await open(item.url,item.headers);
  // A plain GET has the same starting byte as 0-. Never use it for a seek.
  if(result.statusCode===400 && rangeHeaders.range==='bytes=0-'){
    result.destroy();
    return open(item.url,item.headers,{});
  }
  return result;
}

export async function addonJSON(url) {
  const res = await remote(url,{signal:AbortSignal.timeout(40000)});
  if (res.statusCode !== 200) { res.destroy(); throw new Error('Add-on unavailable.'); }
  const parts = [];
  let size = 0;
  for await (const chunk of res) {
    size += chunk.length;
    if (size > 4_000_000) throw new Error('Add-on response too large.');
    parts.push(chunk);
  }
  return JSON.parse(Buffer.concat(parts).toString());
}
