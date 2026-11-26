import fs from 'node:fs';
import config from './config.cjs';
import os from 'node:os';
import path from 'node:path';
import {spawn} from 'node:child_process';
import {deflateSync} from 'node:zlib';
const profile=fs.mkdtempSync(path.join(os.tmpdir(),'canvas-edge-'));
const edge=spawn('C:/Program Files (x86)/Microsoft/Edge/Application/msedge.exe',['--headless=new','--no-first-run','--remote-debugging-port=0','--user-data-dir='+profile,'--autoplay-policy=no-user-gesture-required','--disable-backgrounding-occluded-windows','--disable-renderer-backgrounding','about:blank'],{stdio:'ignore',windowsHide:true});
const wait=ms=>new Promise(r=>setTimeout(r,ms));
let ws;
try{
  const portFile=path.join(profile,'DevToolsActivePort');
  for(let i=0;i<100&&!fs.existsSync(portFile);i++)await wait(100);
  const port=fs.readFileSync(portFile,'utf8').split(/\s/)[0];
  const targets=await (await fetch('http://127.0.0.1:'+port+'/json/list')).json();
  ws=new WebSocket(targets.find(t=>t.type==='page').webSocketDebuggerUrl);
  await new Promise(r=>ws.onopen=r);
  let seq=0;const waiting=new Map();
  ws.onmessage=e=>{const msg=JSON.parse(e.data);waiting.get(msg.id)?.(msg);waiting.delete(msg.id);};
  function call(method,params={}){const id=++seq;return new Promise(r=>{waiting.set(id,r);ws.send(JSON.stringify({id,method,params}));});}
  const origin=process.env.SMOKE_ORIGIN||'http://127.0.0.1:17421';
  // The long test uses a staging /test clip with 138 seconds of 720p H.264
  // and an Opus tone. The ordinary public demo is ten seconds long.
  const captionTest=process.env.SMOKE_CAPTIONS==='1';
  const stallTest=process.env.SMOKE_STALL==='1';
  const headerTest=process.env.SMOKE_HEADER;
  let heldDirect=false,heldEngine=false;
  const delayedSegments=new Set();
  const {username,password}=config.readCredentials();
  const respond=ws.onmessage;
  ws.onmessage=e=>{
    respond(e);const {method,params}=JSON.parse(e.data);
    if(method==='Fetch.authRequired'){
      const local=params.authChallenge.origin===origin;
      call('Fetch.continueWithAuth',{requestId:params.requestId,authChallengeResponse:local?{response:'ProvideCredentials',username,password}:{response:'CancelAuth'}});
    }
    if(method==='Fetch.requestPaused'){
      const requestPath=new URL(params.request.url).pathname;
      if(captionTest && requestPath==='/test-caption.srt'){
        const sidecar='1\n00:00:00,000 --> 00:00:10,000\nCanvas external caption test.\n';
        call('Fetch.fulfillRequest',{requestId:params.requestId,responseCode:200,responseHeaders:[{name:'Content-Type',value:'text/plain'}],body:Buffer.from(sidecar).toString('base64')});return;
      }
      if(headerTest && requestPath.startsWith('/play/')){heldDirect=true;return;}
      if(headerTest==='both' && requestPath.startsWith('/compat/') && requestPath.endsWith('/master.m3u8')){heldEngine=true;return;}
      const segment=stallTest && /\/video0\/segment(5|12)\.m4s$/.exec(params.request.url)?.[1];
      if(segment && !delayedSegments.has(segment)){
        delayedSegments.add(segment);
        setTimeout(()=>call('Fetch.continueRequest',{requestId:params.requestId}),segment==='5'?9000:45000);
      }else if(stallTest && params.request.url===origin+'/player.mjs'){
        const player=fs.readFileSync('public/player.mjs','utf8');
        const observed=player.replace('let position=options.start',`const send=notify;
          notify=message=>{(window.playbackStages??=[]).push(message);send(message);};
          let position=options.start`).replace('options.frame?.(timestamp-beginning);','window.videoLag=audio.currentTime-origin-timestamp;options.frame?.(timestamp-beginning);');
        call('Fetch.fulfillRequest',{requestId:params.requestId,responseCode:200,responseHeaders:[{name:'Content-Type',value:'text/javascript'}],body:Buffer.from(observed).toString('base64')});
      }else if(process.env.SMOKE_COMPAT==='1' && params.request.url===origin+'/player.mjs'){
        const player=fs.readFileSync('public/player.mjs','utf8');
        const instrumented=player.replace('await unlocked;',`await unlocked;
          if(new URL(url).pathname.startsWith('/play/'))throw Error("Invalid block lacing: frame sizes don't match the block.");`);
        call('Fetch.fulfillRequest',{requestId:params.requestId,responseCode:200,responseHeaders:[{name:'Content-Type',value:'text/javascript'}],body:Buffer.from(instrumented).toString('base64')});
      }else call('Fetch.continueRequest',{requestId:params.requestId});
    }
    if(method==='Runtime.exceptionThrown')console.log('Page exception:',params.exceptionDetails.exception?.description?.slice(0,200));
    if(method==='Log.entryAdded' && params.entry.level==='error')console.log('Browser:',params.entry.text.slice(0,200));
  };
  await call('Fetch.enable',{handleAuthRequests:true,patterns:[{urlPattern:origin+'/*'}]});
  await call('Runtime.enable');await call('Log.enable');
  const checkAudio=process.env.SMOKE_AUDIO;
  if(checkAudio){
    await call('Page.enable');
    await call('Page.addScriptToEvaluateOnNewDocument',{source:`
      window.audioPeak=0;
      const createGain=AudioContext.prototype.createGain;
      AudioContext.prototype.createGain=function(){
        const gain=createGain.call(this),meter=this.createAnalyser();
        gain.connect(meter);
        const samples=new Float32Array(meter.fftSize);
        const timer=setInterval(()=>{
          if(this.state==='closed'){clearInterval(timer);return;}
          meter.getFloatTimeDomainData(samples);
          let peak=0;
          for(const sample of samples)peak=Math.max(peak,Math.abs(sample));
          window.audioPeak=Math.max(window.audioPeak,peak);
          if(peak>0.001)window.lastAudibleTime=performance.now();
        },25);
        return gain;
      };
      ${checkAudio==='fallback'?`
      const isSupported=AudioDecoder.isConfigSupported.bind(AudioDecoder);
      AudioDecoder.isConfigSupported=config=>config.codec==='opus'
        ? Promise.resolve({supported:false,config}):isSupported(config);`:''}
    `});
  }
  await call('Page.navigate',{url:origin+'/'});
  const evalJS=async expression=>(await call('Runtime.evaluate',{expression,returnByValue:true,userGesture:true})).result?.result?.value;
  if(process.env.SMOKE_SEEK==='1'){
    await call('Page.enable');
    await call('Page.addScriptToEvaluateOnNewDocument',{source:`
      const draw=CanvasRenderingContext2D.prototype.drawImage;
      CanvasRenderingContext2D.prototype.drawImage=function(frame,...args){
        const result=draw.call(this,frame,...args);
        if(frame instanceof VideoFrame)window.seekFrame={seconds:frame.timestamp/1e6,count:(window.seekFrame?.count||0)+1};
        return result;
      };
    `});
    await call('Page.navigate',{url:origin+'/test'});
    await call('Page.bringToFront');
    await call('Emulation.setFocusEmulationEnabled',{enabled:true});
    let length;
    async function until(label,condition){
      for(let i=0;i<200;i++){
        if(await condition())return;
        await wait(150);
      }
      throw Error(label+' timed out: '+JSON.stringify(await evalJS("({frame:window.seekFrame,text:document.body.innerText.slice(0,240)})")));
    }
    const slider="[class*='slider-wrapper'] [class*='slider-container']";
    await until('Initial playback',async()=>await evalJS("window.seekFrame?.count>2 && Boolean(document.querySelector("+JSON.stringify(slider)+"))"));
    length=await evalJS("document.querySelector("+JSON.stringify(slider)+").parentElement.parentElement.lastElementChild.innerText.trim().split(':').reduce((a,n)=>a*60+Number(n),0)");
    if(!(length>=9))throw Error('Missing timeline duration: '+length);
    async function seekTo(fraction){
      await call('Input.dispatchMouseEvent',{type:'mouseMoved',x:100,y:200});
      const point=await evalJS("(()=>{const r=document.querySelector("+JSON.stringify(slider)+").getBoundingClientRect();return {x:r.x+r.width*"+fraction+",y:r.y+r.height/2}})()");
      await call('Input.dispatchMouseEvent',{type:'mouseMoved',...point});
      await call('Input.dispatchMouseEvent',{type:'mousePressed',...point,button:'left',clickCount:1});
      await call('Input.dispatchMouseEvent',{type:'mouseReleased',...point,button:'left',clickCount:1});
    }
    async function at(fraction){
      const frame=await evalJS('window.seekFrame');
      return Math.abs(frame.seconds-length*fraction)<1.2;
    }
    async function moving(label,fraction){
      await until(label,()=>at(fraction));
      const before=await evalJS('window.seekFrame');
      await until(label+' advancing',async()=>{
        const after=await evalJS('window.seekFrame');
        return after.seconds>before.seconds+0.45 && after.seconds<before.seconds+2 && after.count>before.count+2;
      });
    }
    async function space(){
      for(const type of ['keyDown','keyUp'])await call('Input.dispatchKeyEvent',{type,key:' ',code:'Space',windowsVirtualKeyCode:32});
    }
    await seekTo(.65);await moving('Forward seek',.65);
    await seekTo(.15);await moving('Backward seek',.15);
    await seekTo(.78);await seekTo(.4);await moving('Consecutive seeks',.4);
    await space();await wait(450);
    await seekTo(.72);await until('Paused seek preview',()=>at(.72));
    const preview=await evalJS('window.seekFrame');
    await wait(550);
    if((await evalJS('window.seekFrame')).count!==preview.count)throw Error('Paused seek continued playing');
    await space();await moving('Resume after paused seek',.72);
    if(checkAudio)await until('Audio after resume',()=>evalJS('performance.now()-window.lastAudibleTime<300'));
    if(process.env.SMOKE_COMPAT==='1'){
      const playlists=await evalJS("performance.getEntriesByType('resource').filter(e=>e.name.endsWith('/master.m3u8')).length");
      if(playlists!==1)throw Error('Expected one compatibility playlist across all seeks, received '+playlists);
    }
    console.log('Rendered frames verified after forward, backward, rapid and paused seeks on a '+length+' second clip.');
    await call('Browser.close');
  }else if(captionTest){
    const fixture={url:'urn:frame-room:demo',name:'Caption test',subtitles:[{id:'sidecar',lang:'spa',url:origin+'/test-caption.srt'}]};
    await call('Page.navigate',{url:origin+'/#/player/'+encodeURIComponent(deflateSync(JSON.stringify(fixture)).toString('base64'))});
    await call('Page.bringToFront');await call('Emulation.setFocusEmulationEnabled',{enabled:true});
    async function until(expression){
      for(let i=0;i<100;i++){if(await evalJS("Boolean("+expression+")"))return;await wait(100);}
      throw Error('Subtitle assertion failed: '+expression+'; page: '+await evalJS('document.body.innerText.slice(0,450)'));
    }
    async function key(key,code,vk){
      for(const type of ['keyDown','keyUp'])await call('Input.dispatchKeyEvent',{type,key,code,windowsVirtualKeyCode:vk});
    }
    await until("performance.getEntriesByType('resource').some(e=>new URL(e.name).pathname.startsWith('/captions/'))");
    await key(' ','Space',32);
    await key('s','KeyS',83);
    await wait(350);
    await until("document.querySelector('[data-lang=\"eng\"]') && document.querySelector('[data-lang=\"spa\"]')");
    await evalJS("document.querySelector('[data-lang=\"eng\"]').click()");
    await until("document.body.innerText.includes('Canvas embedded caption test.')");
    await evalJS("document.querySelector('[data-lang=\"spa\"]').click()");
    await until("document.body.innerText.includes('Canvas external caption test.') && !document.body.innerText.includes('Canvas embedded caption test.')");
    await evalJS("document.querySelector('[title=\"off\" i]').click()");
    await until("!document.body.innerText.includes('Canvas external caption test.') && !!document.querySelector('[title=\"off\" i].selected')");
    if(await evalJS("!!document.querySelector('video')"))throw Error('Unexpected video element');
    console.log('Embedded English and stream-supplied Spanish rendered in the canvas player. Off cleared captions.');
    await call('Browser.close').catch(()=>{});
  }else if(process.env.SMOKE_SPEED==='1'){
    await call('Page.navigate',{url:origin+'/probe/speed.html'});await call('Page.bringToFront');
    await call('Emulation.setFocusEmulationEnabled',{enabled:true});
    await wait(800);await evalJS("document.querySelector('#run').click()");
    for(let i=0;i<160;i++){
      await wait(500);
      if(await evalJS("!document.querySelector('#run')?.disabled"))break;
    }
    const status=await evalJS("document.querySelector('#status').textContent");
    console.log(status,await evalJS("document.querySelector('#results').innerText"));
    if(!status?.includes('Report ')||!await evalJS("document.querySelectorAll('#results li').length===4"))process.exitCode=1;
    await call('Browser.close').catch(()=>{});
  }else if(process.env.SMOKE_PROBE==='1'){
    await call('Page.navigate',{url:origin+'/probe'});await call('Page.bringToFront');
    await call('Emulation.setFocusEmulationEnabled',{enabled:true});await wait(1000);
    await evalJS("document.querySelector('#run').click()");
    for(let i=0;i<180;i++){
      await wait(500);if(await evalJS('document.hidden'))await call('Page.bringToFront');
      if(await evalJS("!document.querySelector('#run')?.disabled"))break;
    }
    const status=await evalJS("document.querySelector('#status').textContent");
    console.log(status,await evalJS("document.querySelector('tbody').innerText"));
    if(!status?.startsWith('Finished.') || !await evalJS("document.querySelectorAll('tbody tr').length===4"))process.exitCode=1;
    await call('Browser.close').catch(()=>{});
  }else{
  await wait(3500);
  console.log('Home:',await evalJS('document.body.innerText.slice(0,200)'));
  const sample = {name:'Remote MP4 test', url:'https://interactive-examples.mdn.mozilla.net/media/cc0-videos/flower.mp4'};
  const denied=process.env.SMOKE_REMOTE==='denied';
  if(denied)sample.url='https://storage.googleapis.com/gtv-videos-bucket/sample/BigBuckBunny.mp4';
  const samplePath='/#/player/'+encodeURIComponent(deflateSync(JSON.stringify(sample)).toString('base64'));
  if(process.env.SMOKE_COMPAT==='1')await evalJS("localStorage.setItem('canvas.parallelSegmentsUntil',String(Date.now()+60000))");
  await call('Page.navigate',{url:origin+(denied||process.env.SMOKE_REMOTE==='1'?samplePath:'/test')});
  if(headerTest){
    await call('Page.bringToFront');
    await call('Emulation.setFocusEmulationEnabled',{enabled:true});
  }
  const pixels="document.querySelector('canvas')?.toDataURL()";
  let prior,changing=false,diagnosed=false;
  if(stallTest){
    await call('Page.bringToFront');
    await call('Emulation.setFocusEmulationEnabled',{enabled:true});
    const clockPastTwoMinutes="(document.body.innerText.match(/\\b\\d{2}:\\d{2}:\\d{2}\\b/)?.[0]??'')>='00:02:10'";
    for(let i=0;i<260;i++){
      await wait(1000);
      if(await evalJS('document.hidden'))await call('Page.bringToFront');
      if(i%30===0)console.log('Playback check',await evalJS("({time:document.body.innerText.match(/\\b\\d{2}:\\d{2}:\\d{2}\\b/)?.[0],lag:window.videoLag,visible:!document.hidden,stage:window.playbackStages?.at(-1)})"));
      if(await evalJS(clockPastTwoMinutes))break;
    }
    const stages=await evalJS('window.playbackStages??[]');
    const lag=await evalJS('window.videoLag');
    console.log('Injected delays',Array.from(delayedSegments),'Playback stages',[...new Set(stages)],'Video lag (s)',lag);
    if(delayedSegments.size!==2||!stages?.includes('Reconnecting at the last played frame…')||!await evalJS(clockPastTwoMinutes)||!(lag>=0 && lag<0.8))process.exitCode=1;
  }
  for(let i=0;i<(headerTest?185:process.env.SMOKE_COMPAT==='1'?100:35);i++){
    if(headerTest && await evalJS('document.hidden'))await call('Page.bringToFront');
    await wait(450);const current=await evalJS(pixels);
    if(headerTest==='both' && await evalJS("document.body.innerText.includes('could not start this file within 45 seconds')")){diagnosed=true;break;}
    if(denied && await evalJS("document.body.innerText.includes('Media host returned HTTP 403')")){diagnosed=true;break;}
    if(prior && current && prior!==current)changing=true;
    if(changing && (!checkAudio || await evalJS('window.audioPeak>0.001')))break;
    prior=current;
  }
  console.log('Player:',await evalJS('document.body.innerText.slice(0,350)'),{changing,videoElements:await evalJS("document.querySelectorAll('video').length")});
  if(process.env.SMOKE_COMPAT==='1' && !await evalJS("performance.getEntriesByType('resource').some(r=>r.name.includes('/compat/') && r.name.includes('.m4s'))"))process.exitCode=1;
  if(checkAudio){
    const peak=await evalJS('window.audioPeak');
    const convertedAudio=await evalJS("performance.getEntriesByType('resource').some(r=>/\\/compat\\/.+\\/audio\\d+\\/segment\\d+\\.m4s/.test(r.name))");
    console.log({audioPeak:peak,convertedAudio});
    const audibleNow=await evalJS('performance.now()-window.lastAudibleTime<1500');
    if(!(peak>0.001) || !audibleNow || (checkAudio==='fallback' && !convertedAudio))process.exitCode=1;
  }
  if(headerTest && (!heldDirect || (headerTest==='both'? !heldEngine : !await evalJS("performance.getEntriesByType('resource').some(r=>r.name.includes('/compat/') && r.name.includes('.m4s'))"))))process.exitCode=1;
  if((denied||headerTest==='both')?!diagnosed:!changing)process.exitCode=1;
  await call('Browser.close').catch(()=>{});
  }
}finally{
  ws?.close();edge.kill();
  for(let i=0;i<10;i++){
    try{fs.rmSync(profile,{recursive:true,force:true});break;}catch{await wait(200);}
  }
}
