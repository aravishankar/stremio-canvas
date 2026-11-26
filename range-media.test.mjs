import {test} from 'node:test';
import assert from 'node:assert/strict';
import {Readable} from 'node:stream';
import {seekableMedia,forgetMedia} from './range-media.mjs';

test('a forward-only host serves correct first, distant, repeated and unsatisfiable ranges',async()=>{
    const file=Buffer.alloc(2*1024*1024+27);
    for(let i=0;i<file.length;i++)file[i]=i%251;
    let requests=0;
    const item={};
    const open=async()=>{
        requests++;
        return Object.assign(Readable.from([file.subarray(0,233),file.subarray(233)]),{
            statusCode:200,headers:{'content-length':String(file.length)}
        });
    };
    async function read(range,start,end){
        const reply=await seekableMedia(item,{range},undefined,open);
        assert.equal(reply.statusCode,206);
        assert.equal(reply.headers['content-range'],`bytes ${start}-${end}/${file.length}`);
        const chunks=[];
        for await(const chunk of reply)chunks.push(chunk);
        assert.deepEqual(Buffer.concat(chunks),file.subarray(start,end+1));
    }
    await read('bytes=0-512',0,512);
    await read('bytes=1500000-',1500000,file.length-1);
    await read('bytes=100-300',100,300);
    assert.equal(requests,2);
    const pastEnd=await seekableMedia(item,{range:'bytes='+file.length+'-'},undefined,open);
    assert.equal(pastEnd.statusCode,416);
    assert.equal(pastEnd.headers['content-range'],'bytes */'+file.length);
    pastEnd.destroy();
    forgetMedia(item);
    await read('bytes=100-300',100,300);
    assert.equal(requests,4);
});

test('a known forward-only source rejecting a seek is reopened at zero and sliced',async()=>{
    const item={forwardOnly:true},seen=[];
    const reply=await seekableMedia(item,{range:'bytes=3-5'},undefined,async(_item,headers)=>{
        seen.push(headers.range);
        return Object.assign(Readable.from([Buffer.from('abcdefg')]),{statusCode:headers.range?400:200,headers:{'content-length':'7'}});
    });
    assert.deepEqual(seen,['bytes=3-5',undefined]);
    const chunks=[];for await(const chunk of reply)chunks.push(chunk);
    assert.equal(Buffer.concat(chunks).toString(),'def');
    assert.equal(reply.headers['content-range'],'bytes 3-5/7');
});

test('preserves genuine partial replies and unknown-length response semantics',async()=>{
    for(const [statusCode,headers] of [[206,{'content-range':'bytes 7-8/10'}],[200,{}]]){
        const reply=Object.assign(Readable.from([]),{statusCode,headers});
        assert.equal(await seekableMedia({},{range:'bytes=7-8'},undefined,async()=>reply),reply);
        reply.destroy();
    }
});
