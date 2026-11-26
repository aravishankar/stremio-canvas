import {test} from 'node:test';
import assert from 'node:assert/strict';
import {mediaResponse} from './remote.mjs';

test('a rejected initial open range retries a plain GET, but a seek preserves its offset',async()=>{
  const item={url:'https://addon.example/file',headers:{}}, calls=[];
  const request=async(_url,{headers})=>{
    calls.push(headers.range);
    return {statusCode:headers.range?400:200,destroy(){}};
  };
  assert.equal((await mediaResponse(item,{range:'bytes=0-'},undefined,request)).statusCode,200);
  assert.equal((await mediaResponse(item,{range:'bytes=200-'},undefined,request)).statusCode,400);
  assert.deepEqual(calls,['bytes=0-',undefined,'bytes=200-']);
});

test('a 400 on an old CDN URL resolves again without changing the requested bytes',async()=>{
  const item={url:'https://addon.example/file',headers:{},destination:{url:'https://cdn.example/old',headers:{}}},calls=[];
  const request=async(url,{headers})=>{
    calls.push([url,headers.range]);
    return {statusCode:url===item.url?206:400,destroy(){}};
  };
  assert.equal((await mediaResponse(item,{range:'bytes=10-20'},undefined,request)).statusCode,206);
  assert.deepEqual(calls,[['https://cdn.example/old','bytes=10-20'],[item.url,'bytes=10-20']]);
});

test('range reads reuse the final media URL and renew it once on expiry',async()=>{
  const origin='https://addon.example/resolve';
  const cdn='https://cdn.example/file';
  const item={url:origin,headers:{authorization:'original-only'}};
  const calls=[];
  let resolutions=0,expired=false;
  async function request(url,{headers,onResponse}){
    calls.push([url,headers.range]);
    let statusCode=206;
    if(url===origin){
      assert.equal(headers.authorization,'original-only');
      onResponse(new URL(cdn+'?version='+ ++resolutions),{range:headers.range},statusCode);
    }else{
      assert.equal(headers.authorization,undefined);
      statusCode=expired?403:206;
      onResponse(new URL(url),headers,statusCode);
    }
    return {statusCode,destroy(){}};
  }
  for(const offset of [0,100,200]){
    expired=offset===200;
    const response=await mediaResponse(item,{range:'bytes='+offset+'-'},undefined,request);
    assert.equal(response.statusCode,206);
  }
  assert.deepEqual(calls,[[origin,'bytes=0-'],[cdn+'?version=1','bytes=100-'],
    [cdn+'?version=1','bytes=200-'],[origin,'bytes=200-']]);
  assert.equal(item.destination.url,cdn+'?version=2');
});
