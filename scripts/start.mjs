import fs from 'node:fs';
import path from 'node:path';
import {spawn} from 'node:child_process';
import {createServer} from 'node:net';
import config from '../config.cjs';

const {root,state,install} = config;
const port = config.port(process.env.PORT, 17421);
const enginePort = config.port(process.env.ENGINE_PORT, 17423);
if (port === enginePort) throw Error('PORT and ENGINE_PORT must differ.');
config.readCredentials();
for (const file of [path.join(state,'source.key'),path.join(state,'source.crt'),path.join(root,'public/demo.webm'),
    path.join(root,'stremio-web/build/index.html'),path.join(install,'stremio-runtime.exe')]) {
    if (!fs.existsSync(file)) throw Error('Missing '+file+'. Run pnpm run setup.');
}
for (const number of [port, enginePort]) {
    await new Promise((resolve,reject)=>{
        const socket=createServer().once('error',reject);
        socket.listen(number,'127.0.0.1',()=>socket.close(resolve));
    });
}
const children = new Set();
let stopping = false;
function shutdown(code) {
    if (stopping) return;
    stopping = true;
    process.exitCode = code;
    for (const child of children) child.kill();
}
function launch(bin, file, stdio) {
    const child = spawn(bin, [path.join(root,file)], {cwd:root, windowsHide:true, stdio});
    children.add(child);
    child.on('error',()=>shutdown(1));
    child.on('exit',code=>{children.delete(child); if (!stopping) shutdown(code || 1);});
}
process.once('SIGINT',()=>shutdown(0));
process.once('SIGTERM',()=>shutdown(0));
// The engine can log media URLs. Keep those out of the gateway console.
launch(path.join(install,'stremio-runtime.exe'),'engine.cjs','ignore');
let ready = false;
for (let attempt=0; attempt<60 && !stopping; attempt++) {
    try {
        const response=await fetch('http://127.0.0.1:'+enginePort+'/settings',{signal:AbortSignal.timeout(800)});
        if (response.ok && (await response.json()).values) { ready=true; break; }
    } catch {}
    await new Promise(resolve=>setTimeout(resolve,500));
}
if (!ready) {
    console.error('The Stremio engine failed its startup check.');
    shutdown(1);
} else if (!stopping) {
    launch(process.execPath,'host.mjs','inherit');
}
