import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import config from '../config.cjs';

const origin='http://127.0.0.1:'+config.port(process.env.PORT,17421);
const {username,password}=config.readCredentials();
const authorization='Basic '+Buffer.from(username+':'+password).toString('base64');
async function session(){
    const response=await fetch(origin,{headers:{authorization}});
    assert.equal(response.status,200);
    const cookie=response.headers.get('set-cookie').split(';')[0];
    await response.body.cancel();
    return cookie;
}
test('login, independent playback sessions, and two tabs',async()=>{
    assert.equal((await fetch(origin)).status,401);
    const first=await session(), second=await session();
    async function open(cookie){
        return fetch(origin+'/api/open',{method:'POST',headers:{authorization,cookie,'Content-Type':'application/json'},
            body:JSON.stringify({url:'urn:frame-room:demo'})});
    }
    const firstPlayback=await open(first);
    assert.equal(firstPlayback.status,200);
    const {path}=await firstPlayback.json();
    assert.equal((await open(first)).status,200);
    assert.equal((await fetch(origin+path,{headers:{authorization,cookie:second,range:'bytes=0-7'}})).status,404);
    const media=await fetch(origin+path,{headers:{authorization,cookie:first,range:'bytes=0-7'}});
    assert.equal(media.status,206);
    assert.equal((await media.arrayBuffer()).byteLength,8);
});
test('compressed bundle and private revalidation',async()=>{
    const hash=fs.readdirSync('stremio-web/build').find(name=>/^[0-9a-f]{40}$/.test(name));
    const url=origin+'/'+hash+'/scripts/main.js';
    const headers={authorization,'Accept-Encoding':'br'};
    const packed=await fetch(url,{method:'HEAD',headers});
    const identity=await fetch(url,{method:'HEAD',headers:{authorization,'Accept-Encoding':'identity'}});
    assert.equal(packed.status,200);
    assert.equal(packed.headers.get('content-encoding'),'br');
    assert.ok(Number(packed.headers.get('content-length'))<Number(identity.headers.get('content-length')));
    assert.match(packed.headers.get('cache-control'),/private/);
    assert.equal((await fetch(url,{headers:{...headers,'If-None-Match':packed.headers.get('etag')}})).status,304);
    console.log('Main bundle bytes, original and compressed:',identity.headers.get('content-length'),packed.headers.get('content-length'));
});
