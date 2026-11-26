import {Readable} from 'node:stream';
import {mediaResponse} from './remote.mjs';

// Some sources return the entire file even for a byte-range GET. Keep a
// small prefix for repeat header reads. Never buffer a whole episode.
const prefixes=new Map();
const prefixLimit=1024*1024;
export function forgetMedia(item){
    prefixes.delete(item.prefixKey);
}
function response(body,statusCode,headers){
    return Object.assign(Readable.from(body,{objectMode:false}),{statusCode,headers});
}
function partial(headers,start,end,size){
    return {...headers,'accept-ranges':'bytes','content-range':`bytes ${start}-${end}/${size}`,'content-length':String(end-start+1)};
}
export async function seekableMedia(item,headers,signal,request=mediaResponse){
    const range=/^bytes=(\d+)-(\d*)$/.exec(headers.range||'');
    const start=range?Number(range[1]):0;
    const requestedEnd=range?.[2]?Number(range[2]):Infinity;
    const cached=prefixes.get(item.prefixKey);
    if(range && cached && start<=requestedEnd){
        const end=Math.min(requestedEnd,cached.size-1);
        if(end>=start && end<cached.length)
            return response([cached.bytes.subarray(start,end+1)],206,partial({},start,end,cached.size));
    }
    let src=await request(item,headers,signal);
    if(range && start>0 && item.forwardOnly && src.statusCode===400){
        src.destroy();
        src=await request(item,{},signal);
    }
    if(!range || src.statusCode!==200)return src;
    item.forwardOnly=true;
    const size=Number(src.headers['content-length']);
    // An unknown-length or encoded response does not establish byte offsets
    // in the decoded file. Retain the real response semantics for the engine.
    if(!Number.isSafeInteger(size) || size<0 || (src.headers['content-encoding'] && src.headers['content-encoding']!=='identity'))return src;
    const end=Math.min(requestedEnd,size-1);
    if(!Number.isSafeInteger(start) || start>end){
        src.destroy();
        return response([],416,{'content-range':'bytes */'+size,'content-length':'0'});
    }
    const tag=src.headers.etag;
    let prefix=prefixes.get(item.prefixKey);
    if(!prefix || prefix.size!==size || prefix.tag!==tag){
        prefix={size,tag,length:0,bytes:Buffer.allocUnsafe(Math.min(size,prefixLimit))};
        item.prefixKey??=Symbol();
        prefixes.set(item.prefixKey,prefix);
        if(prefixes.size>8)prefixes.delete(prefixes.keys().next().value);
    }
    async function* slice(){
        let offset=0;
        for await(const chunk of src){
            const next=offset+chunk.length;
            if(offset<=prefix.length && next>prefix.length && prefix.length<prefix.bytes.length){
                const until=Math.min(next,prefix.bytes.length);
                chunk.copy(prefix.bytes,prefix.length,prefix.length-offset,until-offset);
                prefix.length=until;
            }
            if(next>start)yield chunk.subarray(Math.max(0,start-offset),Math.min(chunk.length,end+1-offset));
            if(next>end)return;
            offset=next;
        }
        throw Error('Media host ended before the requested range was available.');
    }
    const stream=response(slice(),206,partial(src.headers,start,end,size));
    stream.once('close',()=>src.destroy());
    return stream;
}
