import {createHash} from 'node:crypto';

// Publish only relative, session-scoped playlist entries. The engine's own
// query strings contain loopback URLs and belong on the host.
function publicPlaylist(name,text){
  if(!text.startsWith('#EXTM3U'))throw Error('Invalid engine playlist');
  if(name==='master.m3u8'){
    const audio=[...new Set([...text.matchAll(/URI="(audio\d+\.m3u8)\?/g)].map(m=>m[1]))];
    if(!/^video0\.m3u8(?:\?|$)/m.test(text))throw Error('Missing video track');
    return ['#EXTM3U','#EXT-X-VERSION:7',...audio.map((file,i)=>
      `#EXT-X-MEDIA:TYPE=AUDIO,GROUP-ID="audio",NAME="Audio ${i+1}",DEFAULT=${i?'NO':'YES'},AUTOSELECT=YES,URI="${file}"`),
      '#EXT-X-STREAM-INF:BANDWIDTH=4000000'+(audio.length?',AUDIO="audio"':''),'video0.m3u8',''].join('\n');
  }
  return text.split(/\r?\n/).map(line=>{
    if(line.startsWith('#EXT-X-MAP:')){
      const match=/^#EXT-X-MAP:URI="((?:video|audio)\d+\/init\.mp4)(?:\?[^"]*)?"$/.exec(line);
      if(!match)throw Error('Invalid initialization segment');
      return '#EXT-X-MAP:URI="'+match[1]+'"';
    }
    if(!line || /^#(?:EXTM3U|EXTINF:|EXT-X-(?:VERSION:|TARGETDURATION:|MEDIA-SEQUENCE:|PLAYLIST-TYPE:|ENDLIST|DISCONTINUITY$))/.test(line))return line;
    const match=/^((?:video|audio)\d+\/segment\d+\.m4s)(?:\?.*)?$/.exec(line);
    if(!match)throw Error('Invalid media segment');
    return match[1];
  }).join('\n');
}

// Serve all ranges of a generated segment from the same engine output.
// Stream IDs scope the cache. The HTTP handler checks ownership before entry.
const segments=new Map(),preparing=new Map();
const cacheLimit=48*1024*1024;
let cacheBytes=0;
async function rangeSegment(key,load){
  const hit=segments.get(key);
  if(hit && hit.expires>Date.now())return hit;
  if(preparing.has(key))return preparing.get(key);
  const promise=(async()=>{
    const data=await load();
    const entry={data,etag:'"'+createHash('sha256').update(data).digest('base64url')+'"',expires:Date.now()+120000};
    if(hit && segments.delete(key))cacheBytes-=hit.data.length;
    if(data.length<=cacheLimit){
      segments.set(key,entry);cacheBytes+=data.length;
      while(cacheBytes>cacheLimit || segments.size>96){
        const oldest=segments.keys().next().value;
        cacheBytes-=segments.get(oldest).data.length;segments.delete(oldest);
      }
    }
    return entry;
  })();
  preparing.set(key,promise);
  try{return await promise;}finally{preparing.delete(key);}
}

export async function serveCompatibility(req,res,{engine,id,name,mediaURL}){
  const playlist=name.endsWith('.m3u8');
  const params=new URLSearchParams({mediaURL,videoCodecs:'h264',audioCodecs:'aac',maxAudioChannels:'2'});
  const ctl=new AbortController();
  res.once('close',()=>ctl.abort());
  const timeout=AbortSignal.timeout(90000);
  async function load(signal){
    const result=await fetch(engine+'/hlsv2/'+id+'/'+name+'?'+params,{signal});
    if(!result.ok){await result.body?.cancel();throw Error('Engine could not prepare the stream');}
    return playlist?Buffer.from(publicPlaylist(name,await result.text())):Buffer.from(await result.arrayBuffer());
  }
  let data;
  if(req.headers.range && name.endsWith('.m4s')){
    const entry=await rangeSegment(id+'/'+name,()=>load(timeout));
    if(req.headers['if-match'] && req.headers['if-match']!==entry.etag){res.writeHead(412);return res.end();}
    res.setHeader('ETag',entry.etag);data=entry.data;
  }else data=await load(AbortSignal.any([ctl.signal,timeout]));
  let start=0,end=data.length-1;
  if(req.headers.range){
    const match=/^bytes=(\d+)-(\d*)$/.exec(req.headers.range);
    if(!match || Number(match[1])>end || (match[2] && Number(match[2])<Number(match[1]))){
      res.writeHead(416,{'Content-Range':'bytes */'+data.length});return res.end();
    }
    start=Number(match[1]);if(match[2])end=Math.min(end,Number(match[2]));
    res.statusCode=206;res.setHeader('Content-Range',`bytes ${start}-${end}/${data.length}`);
  }
  res.setHeader('Content-Type',playlist?'application/vnd.apple.mpegurl':'video/mp4');
  res.setHeader('Accept-Ranges','bytes');res.setHeader('Content-Length',end-start+1);
  res.end(req.method==='HEAD'?undefined:data.subarray(start,end+1));
}
