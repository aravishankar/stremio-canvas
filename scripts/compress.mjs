import fs from 'node:fs/promises';
import path from 'node:path';
import {brotliCompress,constants} from 'node:zlib';
import {promisify} from 'node:util';
import config from '../config.cjs';

const compress=promisify(brotliCompress);
async function prepare(file){
    const bytes=await fs.readFile(file);
    if(bytes.length<1024)return;
    const compressed=await compress(bytes,{params:{[constants.BROTLI_PARAM_QUALITY]:5}});
    await fs.writeFile(file+'.br',compressed);
}
async function walk(dir){
    for(const entry of await fs.readdir(dir,{withFileTypes:true})){
        const file=path.join(dir,entry.name);
        if(entry.isDirectory())await walk(file);
        else if(/\.(?:js|wasm|css|html|json)$/.test(entry.name))await prepare(file);
    }
}
await walk(path.join(config.root,'stremio-web/build'));
