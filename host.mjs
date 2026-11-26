import http from 'node:http';
import config from './config.cjs';
import https from 'node:https';
import {readFileSync, createReadStream, statSync, readdirSync, existsSync} from 'node:fs';
import {fileURLToPath} from 'node:url';
import {join,extname} from 'node:path';
import {pipeline} from 'node:stream/promises';
import {randomBytes,timingSafeEqual,createHash,createHmac} from 'node:crypto';
import {deflateSync,gunzipSync,inflateSync,brotliDecompressSync} from 'node:zlib';
import {addonJSON,remote} from './remote.mjs';
import {listCaptions,readCaptions} from './captions.mjs';
import {serveCompatibility} from './compatibility.mjs';
import {seekableMedia,forgetMedia} from './range-media.mjs';

process.chdir(fileURLToPath(new URL('.',import.meta.url)));
const engine='http://127.0.0.1:'+config.port(process.env.ENGINE_PORT,17423);
const token=()=>randomBytes(24).toString('base64url');
const hash=value=>createHash('sha256').update(value).digest();
const {username,password}=config.readCredentials();
const authorized=hash('Basic '+Buffer.from(username+':'+password).toString('base64'));
const sessionKey=randomBytes(32);
function signature(id){return createHmac('sha256',sessionKey).update(id).digest('base64url');}
function browserSession(cookie){
    const match=/(?:^|;\s*)canvas_sid=([\w-]{32})\.([\w-]{43})(?:;|$)/.exec(cookie||'');
    return match && timingSafeEqual(Buffer.from(match[2]),Buffer.from(signature(match[1]))) ? match[1] : null;
}
const streams=new Map();
const maxStreams=128;
const idle=12*60*60*1000;
const subtitleLinks=new Map();
function registerSubtitle(track,session,origin){
    if(typeof track?.url!=='string'||!track.url.startsWith('https://'))return track;
    const id=token();
    const ext=/\.(ass|ssa|srt|vtt)$/i.exec(new URL(track.url).pathname)?.[1]||'txt';
    subtitleLinks.set(id,{owner:session,url:track.url,expires:Date.now()+idle});
    if(subtitleLinks.size>4096)subtitleLinks.delete(subtitleLinks.keys().next().value);
    return {...track,url:new URL('/subtitle-file/'+id+'.'+ext,origin).href};
}
setInterval(()=>{for(const [id,link] of subtitleLinks)if(Date.now()>=link.expires)subtitleLinks.delete(id);},60000).unref();
function removeStream(id,item){forgetMedia(item);streams.delete(id);}
setInterval(()=>{for(const [id,s] of streams)if(Date.now()-s.used>idle)removeStream(id,s);},60000).unref();
const types={'.html':'text/html; charset=utf-8','.js':'text/javascript','.mjs':'text/javascript','.css':'text/css','.wasm':'application/wasm','.json':'application/json','.svg':'image/svg+xml','.png':'image/png','.jpg':'image/jpeg','.ico':'image/x-icon','.woff2':'font/woff2','.ttf':'font/ttf','.webp':'image/webp','.webm':'video/webm'};
const files=new Map();
function index(dir,prefix=''){
    for(const item of readdirSync(dir,{withFileTypes:true})){
        const file=join(dir,item.name),path=prefix+'/'+item.name;
        if(item.isDirectory())index(file,path);
        else if(item.isFile() && types[extname(file)] && !path.startsWith('/service-worker'))files.set(path,file);
    }
}
index('stremio-web/build');
files.set('/',files.get('/index.html'));
files.set('/mediabunny.mjs','node_modules/mediabunny/dist/bundles/mediabunny.mjs');
for(const name of ['player.mjs','demo.webm'])files.set('/'+name,'public/'+name);
types['.mp4']='video/mp4';
files.set('/probe','public/probe/index.html');
index('public/probe','/probe');
function fail(status,message){throw Object.assign(Error(message),{status});}
function json(res,status,obj){res.writeHead(status,{'Content-Type':'application/json'});res.end(JSON.stringify(obj));}
async function readBody(req){
    const parts=[];let length=0;
    for await(const chunk of req){length+=chunk.length;if(length>32768)fail(413,'Request too large.');parts.push(chunk);}
    try{return JSON.parse(Buffer.concat(parts));}catch{fail(400,'Invalid request.');}
}
function range(req){
    const value=req.headers.range;
    if(value && !/^bytes=\d+-\d*$/.test(value))fail(416,'Invalid byte range.');
    return value?{range:value}:{};
}
async function serveFile(req,res,file,staticAsset=false){
    const type=types[extname(file)];
    if(staticAsset && /\.(?:js|wasm|css|html|json)$/.test(file)){
        res.setHeader('Vary','Accept-Encoding');
        const brotli=(req.headers['accept-encoding']||'').split(',').some(item=>/^br(?:\s*;\s*q=(?:1(?:\.0+)?|0\.\d*[1-9]\d*))?$/i.test(item.trim()));
        if(brotli && !req.headers.range && existsSync(file+'.br')){
            file+='.br';res.setHeader('Content-Encoding','br');
        }
        const info=statSync(file);
        const etag='W/"'+info.size.toString(16)+'-'+Math.trunc(info.mtimeMs).toString(16)+'"';
        res.setHeader('Cache-Control','private, no-cache');res.setHeader('ETag',etag);
        if(!req.headers.range && req.headers['if-none-match']===etag){res.writeHead(304);return res.end();}
    }
    const size=statSync(file).size;
    let start=0,end=size-1;
    if(req.headers.range){
        range(req);
        const [a,b]=req.headers.range.slice(6).split('-');
        start=Number(a);if(b)end=Math.min(Number(b),end);
        if(!Number.isSafeInteger(start)||!Number.isSafeInteger(end)||start>end){
            res.writeHead(416,{'Content-Range':'bytes */'+size,'Content-Length':0});return res.end();
        }
        res.statusCode=206;res.setHeader('Content-Range',`bytes ${start}-${end}/${size}`);
    }
    res.setHeader('Content-Length',Math.max(0,end-start+1));
    res.setHeader('Accept-Ranges','bytes');res.setHeader('Content-Type',type);
    if(req.method==='HEAD'||!size)return res.end();
    await pipeline(createReadStream(file,{start,end}),res);
}
async function mediaFormat(item,signal){
    if(item.demo)return 'matroska';
    const response=await seekableMedia(item,{range:'bytes=0-7'},signal);
    try{
        if(![200,206].includes(response.statusCode))fail(422,'The media host rejected the header request.');
        let prefix=Buffer.alloc(0);
        for await(const chunk of response){
            prefix=Buffer.concat([prefix,chunk.subarray(0,8-prefix.length)]);
            if(prefix.length===8)break;
        }
        if(prefix.toString('ascii',4,8)==='ftyp')return 'mov';
        return prefix.subarray(0,4).toString('hex')==='1a45dfa3'?'matroska':null;
    }finally{response.destroy();}
}

async function relay(req,res,open,explain){
    const ctrl=new AbortController();res.on('close',()=>ctrl.abort());
    const src=await open(ctrl.signal);
    if(src.statusCode===416 && /^bytes \*\/\d+$/.test(src.headers['content-range']||'')){
        src.destroy();res.writeHead(416,{'Content-Range':src.headers['content-range'],'Content-Length':'0'});return res.end();
    }
    if(![200,206].includes(src.statusCode)){
        const status=src.statusCode;
        src.destroy();
        throw explain(status);
    }
    for(const key of ['content-range','content-length','accept-ranges'])if(src.headers[key])res.setHeader(key,src.headers[key]);
    res.statusCode=src.statusCode;res.setHeader('Content-Type','application/octet-stream');
    if(req.method==='HEAD'){src.destroy();return res.end();}
    await pipeline(src,res);
}
const safely=handler=>async(req,res)=>{
    try{await handler(req,res);}catch(error){
        if(!res.headersSent&&!res.destroyed)json(res,error.status||502,{error:error.status?error.message:'Unable to reach the streaming source.'});
        else res.destroy();
    }
};
// Stremio reads opaque local media URLs. Only this adapter contacts add-on hosts.
const source=https.createServer({key:readFileSync(join(config.state,'source.key')),cert:readFileSync(join(config.state,'source.crt'))},safely(async(req,res)=>{
    const [,id,readId]=req.url.split('/');
    const item=streams.get(id);
    if(!item?.failures.has(readId))fail(404,'Stream expired.');
    item.used=Date.now();
    if(item.demo)return serveFile(req,res,'public/demo.webm');
    try{
        await relay(req,res,signal=>seekableMedia(item,range(req),signal),status=>{
            const hint=({401:'Check the debrid account linked to the add-on.',403:'Reselect a fresh stream and check the debrid account.',404:'Select another cached result.',410:'Reselect the stream to get a fresh link.',429:'Wait before trying again.',416:'The source rejected the requested byte range.'})[status]||'Try another cached result or retry later.';
            return Object.assign(Error((item.service||'Media host')+' returned HTTP '+status+'. '+hint),{status:422});
        });
    }catch(error){
        if(res.destroyed || error.code==='ABORT_ERR') throw error;
        const code=['ENOTFOUND','EAI_AGAIN','ETIMEDOUT','ECONNRESET','ECONNREFUSED','CERT_HAS_EXPIRED','UNABLE_TO_VERIFY_LEAF_SIGNATURE'].includes(error.code)?error.code:'CONNECTION';
        const message=error.status?error.message:'The gateway could not reach the media source ('+code+').';
        console.error('Playback:',message);
        // The engine may rewrite response bodies. Keep the diagnosis tied to
        // this particular media request, including concurrent range reads.
        if(item.failures.has(readId))item.failures.set(readId,message);
        fail(422,message);
    }
}));
await new Promise(resolve=>source.listen(0,'127.0.0.1',resolve));
const proxyBase=engine+'/proxy/'+new URLSearchParams({d:'https://127.0.0.1:'+source.address().port});
const settingsKeys=new Set(['cacheSize','btMaxConnections','transcodeHardwareAccel','transcodeMaxWidth','transcodeMaxBitRate','proxyStreamsEnabled']);
const app=http.createServer(safely(async(req,res)=>{
    res.setHeader('Cache-Control','private, no-store');
    res.setHeader('Referrer-Policy','no-referrer');
    res.setHeader('X-Content-Type-Options','nosniff');
    res.setHeader('Content-Security-Policy',"default-src 'self'; script-src 'self' 'wasm-unsafe-eval' https://www.gstatic.com https://appleid.cdn-apple.com; worker-src 'self' blob:; connect-src 'self' https: wss: blob:; style-src 'self' 'unsafe-inline'; font-src 'self' data:; img-src 'self' https: data: blob:; media-src 'self' blob:; frame-src https:; frame-ancestors 'none'; base-uri 'self'");
    if(!timingSafeEqual(authorized,hash(req.headers.authorization||''))){
        res.setHeader('WWW-Authenticate','Basic realm="Canvas player", charset="UTF-8"');return json(res,401,{error:'Sign in to the player.'});
    }
    const path=new URL(req.url,'http://localhost').pathname;
    const session=browserSession(req.headers.cookie);
    if(!session && ['/', '/index.html','/test','/probe','/probe/index.html','/probe/speed.html'].includes(path)){
        const id=token();
        res.setHeader('Set-Cookie','canvas_sid='+id+'.'+signature(id)+'; Path=/; SameSite=Lax; HttpOnly'+(req.headers['x-forwarded-proto']==='https'?'; Secure':''));
    }
    if(req.method==='POST' && (!session||req.headers['sec-fetch-site']==='cross-site'||!req.headers['content-type']?.startsWith('application/json')))fail(403,'Reload the player to start a session.');
    if(path==='/api/resolve' && req.method==='POST'){
        const {url}=await readBody(req);
        if(typeof url!=='string'||!URL.canParse(url)||new URL(url).protocol!=='https:')fail(400,'Invalid add-on URL.');
        const resource= /\/(stream|subtitles)\/[^/]+\/[^/]+(?:\/[^/]+)?\.json$/.exec(new URL(url).pathname)?.[1];
        if(!resource)fail(400,'Invalid add-on request.');
        const key=resource==='stream'?'streams':'subtitles';
        const data=await addonJSON(url);
        if(!Array.isArray(data[key]))fail(502,'Invalid add-on response.');
        if(resource==='subtitles'){
            const origin=(req.headers['x-forwarded-proto']==='https'?'https://':'http://')+req.headers.host;
            return json(res,200,{subtitles:data.subtitles.map(track=>registerSubtitle(track,session,origin))});
        }
        return json(res,200,{[key]:data[key]});
    }
    if(path==='/api/open' && req.method==='POST'){
        const {url,headers={}}=await readBody(req);
        const demo=url==='urn:frame-room:demo';
        if(!demo && !(typeof url==='string' && url.startsWith('https://')))fail(400,'Choose a direct HTTPS stream from your debrid add-on.');
        const safeHeaders={};
        for(const [key,value] of Object.entries(headers||{})){
            if(['user-agent','referer','origin','authorization','cookie'].includes(key.toLowerCase())&&typeof value==='string'&&!/[\r\n]/.test(value))safeHeaders[key]=value;
        }
        const owned=[...streams].filter(([,item])=>item.owner===session);
        if(owned.length>=4){
            const [oldId,oldItem]=owned.sort((a,b)=>a[1].used-b[1].used)[0];
            removeStream(oldId,oldItem);
        }
        if(streams.size>=maxStreams)fail(503,'Playback capacity reached. Try again later.');
        const id=token();streams.set(id,{owner:session,url,headers:safeHeaders,demo,used:Date.now(),failures:new Map()});
        return json(res,200,{path:'/play/'+id});
    }
    if(path==='/api/probe/speed' && req.method==='POST'){
        const {samples}=await readBody(req);
        if(!Array.isArray(samples)||samples.length!==4)fail(400,'Invalid speed test.');
        const rows=samples.map(s=>{
            if(typeof s?.parallel!=='boolean'||!Number.isFinite(s.mbps)||s.mbps<=0||s.mbps>1000000)fail(400,'Invalid speed measurement.');
            return {parallel:s.parallel,mbps:Number(s.mbps.toFixed(2))};
        });
        const report=token().slice(0,8);
        console.log('Download probe '+report+' '+JSON.stringify(rows));
        return json(res,200,{report});
    }
    if(path==='/api/probe' && req.method==='POST'){
        const {samples}=await readBody(req);
        const labels=['h264-720','h264-1080','h264-2160','hevc-2160'];
        if(!Array.isArray(samples)||samples.length!==4)fail(400,'Invalid probe.');
        const rows=samples.map((s,i)=>{
            if(s?.clip!==labels[i]||!['played','decoder','failed','timeout'].includes(s.status))fail(400,'Invalid sample.');
            const row={clip:labels[i],status:s.status};
            for(const k of ['mbps','ttfbMs','firstFrameMs','fps','gapMs']){
                if(s[k]==null)continue;
                if(!Number.isFinite(s[k])||s[k]<0||s[k]>1000000)fail(400,'Invalid measurement.');
                row[k]=s[k];
            }
            return row;
        });
        const report=token().slice(0,8);
        console.log('Playback probe '+report+' '+JSON.stringify(rows));
        return json(res,200,{report});
    }
    if(path==='/service/settings' && req.method==='POST'){
        const body=await readBody(req);
        const filtered=Object.fromEntries(Object.entries(body).filter(([k,v])=>settingsKeys.has(k) && (typeof v==='boolean'||Number.isFinite(v))));
        const result=await fetch(engine+'/settings',{method:'POST',headers:{'content-type':'application/json'},body:JSON.stringify(filtered)});
        return json(res,result.status,await result.json());
    }
    if(!['GET','HEAD'].includes(req.method))fail(405,'Method unavailable.');
    const subtitleFile=/^\/subtitle-file\/([\w-]{32})\.\w+$/.exec(path);
    if(subtitleFile){
        const link=subtitleLinks.get(subtitleFile[1]);
        if(!link||link.owner!==session||link.expires<=Date.now())fail(404,'Subtitle link expired.');
        const controller=new AbortController();
        res.once('close',()=>controller.abort());
        const src=await remote(link.url,{headers:{'accept-encoding':'identity'},signal:AbortSignal.any([controller.signal,AbortSignal.timeout(20000)])});
        try{
            if(src.statusCode!==200)fail(502,'The subtitle provider could not serve this track.');
            const chunks=[];let size=0;
            const limit=6*1024*1024;
            for await(const chunk of src){size+=chunk.length;if(size>limit)fail(413,'Subtitle file too large.');chunks.push(chunk);}
            let data=Buffer.concat(chunks);
            const encoding=src.headers['content-encoding'];
            if(encoding==='gzip'||(data[0]===31 && data[1]===139))data=gunzipSync(data,{maxOutputLength:limit});
            else if(encoding==='br')data=brotliDecompressSync(data,{maxOutputLength:limit});
            else if(encoding==='deflate')data=inflateSync(data,{maxOutputLength:limit});
            res.writeHead(200,{'Content-Type':'application/octet-stream'});return res.end(data);
        }finally{src.destroy();}
    }
    const captions=/^\/captions\/([\w-]{32})(?:\/(\d+)\.ass)?$/.exec(path);
    if(captions){
        const [,id,track]=captions,item=streams.get(id);
        if(!item || session!==item.owner)fail(404,'Select the stream again.');
        item.used=Date.now();
        const controller=new AbortController();
        res.once('close',()=>controller.abort());
        const signal=AbortSignal.any([controller.signal,AbortSignal.timeout(30000)]);
        if(!item.captionReadId){item.captionReadId=token();item.failures.set(item.captionReadId,null);}
        const sourceURL=proxyBase+'/'+id+'/'+item.captionReadId;
        if(!item.captionTracks){
            // Restrict probing to supported containers before handing the media to FFmpeg.
            const format=await mediaFormat(item,signal);
            if(!format)return json(res,200,[]);
            item.captionFormat=format;
            item.captionTracks=await listCaptions(sourceURL,format,signal);
        }
        if(track===undefined)return json(res,200,item.captionTracks.map(t=>({
            trackId:'EMBEDDED_ASS_'+t.index,lang:t.lang,label:t.label,codec:'ass',url:'/captions/'+id+'/'+t.index+'.ass',
        })));
        if(!item.captionTracks.some(t=>String(t.index)===track))fail(404,'Unknown caption track.');
        const query=new URL(req.url,'http://localhost').searchParams;
        const from=Number(query.get('from')),to=Number(query.get('to'));
        if(!Number.isSafeInteger(from)||!Number.isSafeInteger(to)||from<0||to<=from||to-from>60000)fail(400,'Invalid caption interval.');
        const body=await readCaptions(sourceURL,item.captionFormat,Number(track),from,to,signal);
        res.writeHead(200,{'Content-Type':'text/plain; charset=utf-8'});return res.end(body);
    }
    const compat=/^\/compat\/([\w-]{32})\/(master\.m3u8|(?:video|audio)\d+(?:\.m3u8|\/(?:init\.mp4|segment\d+\.m4s)))$/.exec(path);
    if(compat){
        const [,id,name]=compat,item=streams.get(id);
        if(!item || item.owner!==session)fail(404,'Select the stream again.');
        item.used=Date.now();
        if(!item.compat){
            if(name!=='master.m3u8')fail(404,'Open the playlist first.');
            if(!await mediaFormat(item,AbortSignal.timeout(15000)))fail(422,'The compatibility player expected a Matroska, WebM or MP4 file.');
            item.compat??=token();
            item.failures.set(item.compat,null);
        }
        try{
            return await serveCompatibility(req,res,{engine,id,name,mediaURL:proxyBase+'/'+id+'/'+item.compat});
        }catch{
            fail(422,item.failures.get(item.compat)||'Stremio could not convert this stream. Try another cached result.');
        }
    }
    if(['/service/settings','/service/network-info','/service/device-info','/service/heartbeat'].includes(path)){
        // The engine's device-info handler starts several test conversions.
        // Use its saved detection result so checking capabilities cannot evict playback.
        const r=await fetch(engine+(path==='/service/device-info'?'/settings':path.slice(8)),{signal:AbortSignal.timeout(20000)});
        const info=await r.json();
        if(path==='/service/device-info')return json(res,r.status,{availableHardwareAccelerations:info.values?.allTranscodeProfiles??[]});
        if(path.endsWith('/settings')){
            info.baseUrl=new URL('/service/',(req.headers['x-forwarded-proto']==='https'?'https://':'http://')+req.headers.host).href;
            if(info.values){info.values.appPath='';info.values.cacheRoot='';info.values.remoteHttps=null;}
        }
        return json(res,r.status,info);
    }
    if(path.startsWith('/play/')){
        const id=path.slice(6),item=streams.get(id);
        if(!item || session!==item.owner)fail(404,'Stream expired. Select it again.');
        const readId=token();
        item.failures.set(readId,null);
        try{
            return await relay(req,res,signal=>new Promise((resolve,reject)=>http.get(proxyBase+'/'+id+'/'+readId,{headers:range(req),signal},resolve).on('error',reject)),
                status=>Object.assign(Error(item.failures.get(readId)||'The streaming engine returned HTTP '+status+'.'),{status:item.failures.get(readId)?422:502}));
        }finally{item.failures.delete(readId);}
    }
    if(path==='/test'){
        const encoded=deflateSync(JSON.stringify({url:'urn:frame-room:demo',name:'Canvas test clip'})).toString('base64');
        res.writeHead(302,{Location:'/#/player/'+encodeURIComponent(encoded)});return res.end();
    }
    const file=files.get(path);if(!file)fail(404,'Not found.');
    await serveFile(req,res,file,true);
}));
const port=config.port(process.env.PORT,17421);
app.listen(port,'127.0.0.1',()=>console.log('Stremio Canvas is ready at http://127.0.0.1:'+port));
