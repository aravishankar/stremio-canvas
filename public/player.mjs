import {Input, UrlSource, CustomPathedSource, BlobSource, ALL_FORMATS, VideoSampleSink, AudioBufferSink} from './mediabunny.mjs';
const delay = ms => new Promise(resolve=>setTimeout(resolve,ms));
async function fetchMedia(url,init){
  const response=await fetch(url,init);
  if(response.ok || (response.status===416 && /^bytes \*\/\d+$/.test(response.headers.get('Content-Range')||'')))return response;
  let message='Playback request failed (HTTP '+response.status+').';
  if(response.headers.get('Content-Type')?.startsWith('application/json')){
    const detail=await response.json().catch(()=>null);
    if(typeof detail?.error==='string')message=detail.error;
  }
  throw Object.assign(new Error(message),{playbackStatus:response.status});
}
let lastCompatibilityUrl=null;

const parallelPreference='canvas.parallelSegmentsUntil';
export function setParallelSegments(enabled){
  if(enabled)localStorage.setItem(parallelPreference,String(Date.now()+6*60*60*1000));
  else localStorage.removeItem(parallelPreference);
}
function useParallelSegments(){
  try{return Number(localStorage.getItem(parallelPreference))>Date.now();}
  catch{return false;}
}

// Only use this for finite, immutable resources on the gateway. Start the
// remaining ranges as soon as the first response headers tell us the size.
export async function downloadSegment(path,signal,parallel){
  if(!parallel)return (await fetchMedia(path,{signal,cache:'no-store'})).blob();
  const group=new AbortController();
  const requestSignal=AbortSignal.any([signal,group.signal]);
  const firstSize=512*1024;
  async function range(start,end,expectedTotal,etag){
    const headers={Range:'bytes='+start+'-'+end};
    if(etag)headers['If-Match']=etag;
    const response=await fetchMedia(path,{signal:requestSignal,cache:'no-store',headers});
    const header=/^bytes (\d+)-(\d+)\/(\d+)$/.exec(response.headers.get('Content-Range')||'');
    const total=Number(header?.[3]);
    const last=Math.min(end,total-1);
    if(response.status!==206 || !header || !Number.isSafeInteger(total) || total<=start ||
        Number(header[1])!==start || Number(header[2])!==last || (expectedTotal && total!==expectedTotal)){
      throw Error('The gateway returned an unexpected media range.');
    }
    return {response,total,size:last-start+1};
  }
  async function body(part){
    const blob=await part.response.blob();
    if(blob.size!==part.size)throw Error('The gateway returned an incomplete media range.');
    return blob;
  }
  try{
    const first=await range(0,firstSize-1);
    if(first.total<=firstSize)return await body(first);
    const stride=Math.ceil((first.total-firstSize)/2);
    const parts=[body(first)];
    for(let start=firstSize;start<first.total;start+=stride){
      parts.push(range(start,Math.min(start+stride,first.total)-1,first.total,first.response.headers.get('ETag')).then(body));
    }
    return new Blob(await Promise.all(parts),{type:first.response.headers.get('Content-Type')||''});
  }finally{group.abort();}
}

// The engine produces separate, finite MP4 fragments. A fragment can be read
// several times by the demuxer, so share its download and serve seeks in memory.
function compatibilitySource(root,signal){
  const directory=new URL('.',root).href;
  const files=new Map(),pending=new Map(),nextSegment=new Map();
  const lastRequested=new Map();
  let parallel=useParallelSegments();
  let bytes=0;
  async function download(path){
    if(files.has(path)){
      const blob=files.get(path);
      files.delete(path);files.set(path,blob);
      return blob;
    }
    if(pending.has(path))return pending.get(path);
    const load=(async()=>{
      let blob;
      if(parallel && /\/video\d+\/segment\d+\.m4s$/.test(path)){
        try{blob=await downloadSegment(path,signal,true);}
        catch(error){
          if(signal.aborted)throw error;
          parallel=false;
        }
      }
      if(!blob){
        for(let attempt=0;;attempt++){
          try{blob=await downloadSegment(path,signal,false);break;}
          catch(error){
            if(signal.aborted || attempt>=2 || !transientReadFailure(error))throw error;
            await delay(250*(attempt+1));
          }
        }
      }
      if(path.endsWith('.m3u8')){
        let previous;
        for(const line of (await blob.text()).split(/\r?\n/)){
          if(!/^(?:[\w-]+\/)?segment\d+\.m4s$/.test(line))continue;
          const entry=new URL(line,path).href;
          if(previous)nextSegment.set(previous,entry);
          previous=entry;
        }
      }
      files.set(path,blob);bytes+=blob.size;
      while(bytes>32*1024*1024 || files.size>12){
        const oldest=files.keys().next().value;
        bytes-=files.get(oldest).size;files.delete(oldest);
      }
      return blob;
    })();
    pending.set(path,load);
    try{return await load;}finally{pending.delete(path);}
  }
  return new CustomPathedSource(root,async request=>{
    const path=new URL(request.path,root).href;
    if(!path.startsWith(directory))throw Error('Invalid compatibility media path.');
    const next=nextSegment.get(path);
    const track=new URL('.',path).href;
    const sequential=nextSegment.get(lastRequested.get(track))===path;
    if(next)lastRequested.set(track,path);
    let blob;
    try{blob=await download(path);}
    catch(error){
      // Stremio can cancel a segment conversion when the requested position
      // changes. Retry the required fragment once after the old reads settle.
      if(signal.aborted || error.playbackStatus!==422 || !path.endsWith('.m4s') ||
          !error.message.startsWith('Stremio could not convert this stream'))throw error;
      await delay(250);
      if(signal.aborted)throw signal.reason;
      blob=await download(path);
    }
    if(sequential && next && lastRequested.get(track)===path && !signal.aborted && !files.has(next) && pending.size<3){
      void download(next).catch(()=>{});
    }
    return new BlobSource(blob);
  });
}

function transientReadFailure(error){
  return error instanceof TypeError || [408,502,503,504].includes(error.playbackStatus);
}

// Keep a few decoded frames ready. Draw at most once per display refresh;
// drawing multiple overdue frames in one refresh just consumes render time.
async function presentFrames(readNext,first,canvas,ctx,clock,onFrame,onBuffered,signal){
  const queue=[];
  let eof=false,raf=0,wakeProducer,finish;
  const finished=new Promise((resolve,reject)=>{finish={resolve,reject};});
  function releaseSpace(){wakeProducer?.();wakeProducer=null;}
  function cleanup(){
    cancelAnimationFrame(raf);releaseSpace();
    for(const frame of queue.splice(0))frame.close();
    finish.resolve();
  }
  function refresh(){
    const now=clock();
    let latest;
    while(queue.length && queue[0].timestamp<=now){
      latest?.close();latest=queue.shift();
    }
    if(latest){
      try{
        if(canvas.width!==latest.displayWidth || canvas.height!==latest.displayHeight){
          canvas.width=latest.displayWidth;canvas.height=latest.displayHeight;
        }
        latest.draw(ctx,0,0);
        onFrame(latest.timestamp);
      }catch(error){finish.reject(error);return;}
      finally{latest.close();releaseSpace();}
    }
    if(eof && !queue.length)finish.resolve();
    else raf=requestAnimationFrame(refresh);
  }
  async function fill(){
    let item=first;
    while(!item.done){
      if(signal.aborted){item.value.close();return;}
      // When the display falls behind, keep the newest due frame. Making
      // already-late frames wait for another refresh can accumulate minutes
      // of video lag while the audio clock continues normally.
      if(queue.length && item.value.timestamp<=clock()){
        for(const overdue of queue.splice(0))overdue.close();
      }
      queue.push(item.value);
      onBuffered(item.value.timestamp+item.value.duration);
      if(queue.length>=5)await new Promise(resolve=>{wakeProducer=resolve;});
      if(signal.aborted)return;
      item=await readNext();
    }
    eof=true;onBuffered(Infinity);
  }
  signal.addEventListener('abort',cleanup,{once:true});
  try{
    if(signal.aborted){first.value.close();return;}
    raf=requestAnimationFrame(refresh);
    // The owner's finally block aborts outstanding decoder reads on failure.
    await Promise.all([fill(),finished]);
  }finally{
    cleanup();signal.removeEventListener('abort',cleanup);
  }
}
// A title owns its media index and audio clock. Seeking replaces only the
// sample iterators, which lets the next read use the existing seek index.
export function createPlaybackSession(){
  const audio=new AudioContext();
  let media;
  function resetInput(){
    if(!media)return;
    media.controller.abort();
    media.input.dispose();
    media=null;
  }
  return {
    audio,
    inputFor(url){
      if(media?.url!==url){
        resetInput();
        const controller=new AbortController();
        media={url,controller,input:openInput(url,controller.signal)};
      }
      return media.input;
    },
    resetInput,
    close(){resetInput();void audio.close().catch(()=>{});}
  };
}

function openInput(url,signal){
  const source=new URL(url).pathname.startsWith('/compat/')
    ? compatibilitySource(url,signal)
    : new UrlSource(url,{fetchFn:fetchMedia,getRetryDelay:(attempt,error)=>{
      if((error.playbackStatus && !transientReadFailure(error)) || error.name==='AbortError' || attempt>=3)return null;
      return attempt;
    }});
  return new Input({source,formats:ALL_FORMATS});
}
export function createPlayer(url,canvas,notify,options={}){
  const compatibilityPath=/^\/play\/([\w-]{32})$/.exec(url);
  const playlist=compatibilityPath && '/compat/'+compatibilityPath[1]+'/master.m3u8';
  let position=options.start||0, paused=!!options.paused, volume=1, stopped=false;
  function open(path,audioIndex){
    return createDecoderPlayer(new URL(path,location.href).href,canvas,notify,{...options,start:position,paused,audioIndex,
      frame:seconds=>{position=seconds;options.frame?.(seconds);}});
  }
  let compatibility=!!playlist && lastCompatibilityUrl===url;
  let current=open(compatibility?playlist:url);
  return {
    async run(){
      let retries=0,retryPosition=-Infinity,audioIndex;
      while(!stopped){
        try{return await current.run();}
        catch(error){
          if(stopped)throw error;
          if(!compatibility && playlist && (error.remux || /\blac(?:ing|ed block)\b|already-evicted part of the cache/i.test(error.message))){
            compatibility=true;lastCompatibilityUrl=url;audioIndex=error.audioIndex;
            notify('Preparing compatible playback with the Stremio engine…');
          }else if(error.stalled){
            if(position-retryPosition>=15)retries=0;
            if(++retries>2)throw error;
            retryPosition=position;
            notify('Reconnecting at the last played frame…');
          }else throw error;
          options.session?.resetInput();
          options.buffering?.(true);
          current=open(compatibility?playlist:url,audioIndex);current.setVolume(volume);
        }
      }
    },
    stop(){stopped=true;current.stop();},
    setVolume(v){volume=v;current.setVolume(v);},
    setPaused(v){paused=v;return current.setPaused(v);},
    async toggle(){paused=!paused;await current.setPaused(paused);return paused;}
  };
}
// The library's primary-track ranking samples packets to estimate bitrate.
// Container default flags and track order are enough to start playback.
async function defaultTrack(tracks){
  if(tracks.length<2)return tracks[0];
  for(const track of tracks)if((await track.getDisposition()).default)return track;
  return tracks[0];
}
function createDecoderPlayer(url,canvas,notify,options={}) {
  if(!globalThis.VideoDecoder) throw new Error('This browser needs WebCodecs over HTTPS to play video.');
  const audio=options.session?.audio??options.audioContext??new AudioContext();
  const unlocked=options.paused?audio.suspend():audio.resume();
  // Stopping before the first packet can cancel a pending audio transition.
  unlocked.catch(()=>{});
  const gain=audio.createGain();gain.connect(audio.destination);
  const lifetime=new AbortController();
  const path=new URL(url).pathname;
  const compatible=path.startsWith('/compat/');
  const input=options.session?options.session.inputFor(url):openInput(url,lifetime.signal);
  let frames,buffers;
  const ctx=canvas.getContext('2d',{alpha:false});
  let stopped=false, paused=!!options.paused, rebuffering=false, startupTimer,cancelStartup;
  async function setPaused(value){
    paused=value;
    if(paused || rebuffering)await audio.suspend();else await audio.resume();
  }
  function stop(){
    if(stopped)return;
    stopped=true;cancelStartup?.();clearTimeout(startupTimer);lifetime.abort();gain.disconnect();
    // Release both codec iterators, including reads superseded by a second seek.
    void frames?.return().catch(()=>{});
    void buffers?.return().catch(()=>{});
    if(!options.session){
      input.dispose();
      if(!options.audioContext)void audio.close().catch(()=>{});
    }
  }
  async function play(){
    try{
      notify(compatible?'Opening the stream with the Stremio engine…':'Reading the media header…');
      const [videos,tracks]=await Promise.all([input.getVideoTracks(),input.getAudioTracks()]);
      if(stopped)return;
      notify('Checking the video and audio tracks…');
      const video=await defaultTrack(videos);
      if(!video || !await video.canDecode()){
        const format=await input.getFormat();
        throw Object.assign(new Error('Unsupported video codec. Try a different stream, such as H.264.'),{remux:/matroska|webm/i.test(format.name)});
      }
      const requested=tracks[options.audioIndex]??tracks.find(t=>String(t.id)===options.trackId);
      const pairable=tracks.filter(t=>t.canBePairedWith(video));
      const candidates=pairable.length?pairable:tracks;
      let track=requested??await defaultTrack(candidates);
      if(track && !await track.canDecode()){
        const original=track;
        if(!requested){
          for(const candidate of candidates){
            if(candidate!==original && await candidate.canDecode()){track=candidate;break;}
          }
        }
        if(!track || track===original){
          const format=await input.getFormat();
          throw Object.assign(Error('This browser cannot decode the selected audio track.'),{
            remux:['Matroska','WebM','MP4'].includes(format.name),audioIndex:tracks.indexOf(original)
          });
        }
      }
      if(!track && options.audioIndex!=null)throw Error('Stremio returned no audio for the selected soundtrack.');
      const hasAudio=!!track;
      const videoSink=new VideoSampleSink(video,{hardwareAcceleration:'prefer-hardware'});
      const audioSink=hasAudio?new AudioBufferSink(track):null;
      notify('Loading the first video and audio frames…');
      const [first,firstAudio]=await Promise.all([video.getFirstTimestamp(),hasAudio?track.getFirstTimestamp():Infinity]);
      const beginning=Math.min(first,firstAudio);
      const start=beginning+(options.start||0);
      // Exact duration can require reading the last cluster of every track.
      // Start decoding immediately and populate the seek bar from container metadata.
      let durationMissing=false;
      let metadataReady;
      const reportDuration=duration=>{
        if(!stopped)options.metadata?.(duration,tracks.map(t=>({id:String(t.id),lang:t.languageCode,label:t.name||t.languageCode||String(t.id),origin:'EMBEDDED'})),track?String(track.id):null);
      };
      if(options.metadata){
        const selected=hasAudio?[video,track]:[video];
        metadataReady=input.getDurationFromMetadata(selected,{skipLiveWait:true}).then(duration=>{
          durationMissing=duration==null;
          reportDuration(duration);
        }).catch(()=>{durationMissing=true;});
      }
      if(stopped)return;
      frames=videoSink.samples(start);
      buffers=audioSink?.buffers(start);
      const [firstFrame,firstBuffer]=await Promise.all([frames.next(),buffers?.next()]);
      if(firstFrame.done)throw new Error('This file contains no video frames.');
      if(stopped){firstFrame.value.close();return;}
      clearTimeout(startupTimer);cancelStartup=null;
      if(!paused && audio.state==='suspended'){
        notify('Tap the player to enable playback.');
        const resume=()=>{if(!stopped && !paused)void audio.resume().catch(()=>{});};
        document.addEventListener('pointerdown',resume,{once:true,signal:lifetime.signal});
      }
      await unlocked;
      if(stopped){firstFrame.value.close();return;}
      // A decoder may return audio that overlaps the seek target. Trim that
      // preroll on the shared clock instead of making the video wait for it.
      const firstSample=Math.min(firstFrame.value.timestamp,firstBuffer?.value?.timestamp??Infinity);
      const base=options.start>0?Math.max(start,firstSample):firstSample;
      const origin=audio.currentTime+0.15-base;
      const previewTime=firstFrame.value.timestamp;
      const playing='Playing · '+video.displayWidth+' × '+video.displayHeight;
      notify(playing);
      let videoUntil=firstFrame.value.timestamp+firstFrame.value.duration;
      let audioUntil=firstBuffer?.value?firstBuffer.value.timestamp+firstBuffer.value.buffer.duration:Infinity;
      const readingSince={video:Infinity,audio:Infinity};
      async function nextPacket(iterator,kind){
        readingSince[kind]=performance.now();
        try{return await iterator.next();}finally{readingSince[kind]=Infinity;}
      }
      async function waitUntil(t){
        while(!stopped && (paused || t>audio.currentTime+0.002))await delay(paused?50:Math.min(40,Math.max(1,(t-audio.currentTime)*1000)));
      }
      async function sound(){
        if(!buffers)return;
        let last=0;
        for(let item=firstBuffer;!item.done;item=await nextPacket(buffers,'audio')){
          const {buffer,timestamp}=item.value, at=origin+timestamp;
          audioUntil=timestamp+buffer.duration;
          await waitUntil(at-0.5);if(stopped)return;
          const late=Math.max(0,audio.currentTime-at);
          if(late<buffer.duration){
            const node=audio.createBufferSource();node.buffer=buffer;node.connect(gain);
            node.start(Math.max(at,audio.currentTime),late);node.onended=()=>node.disconnect();
          }
          last=at+buffer.duration;
        }
        audioUntil=Infinity;await waitUntil(last);
      }
      let presented=false;
      // Stop the shared audio/video clock while a reader is starved. Both
      // readers can still fill their queues with the AudioContext suspended.
      let waitingSince;
      const stalled=new Promise((_,reject)=>{
        const timer=setInterval(()=>{
          if(stopped || paused || document.hidden){waitingSince=undefined;return;}
          const now=performance.now(), clock=audio.currentTime-origin;
          const lag=clock-Math.min(videoUntil,audioUntil);
          const starved=rebuffering?lag>0:lag>0.65 ||
            (clock>videoUntil+0.1 && now-readingSince.video>400) ||
            (clock>audioUntil+0.1 && now-readingSince.audio>400);
          if(starved!==rebuffering){
            rebuffering=starved;
            notify(starved?'Buffering playback…':playing);
            options.buffering?.(starved);
            (starved?audio.suspend():audio.resume()).catch(reject);
          }
          if(!starved){waitingSince=undefined;return;}
          waitingSince??=now;
          if(now-waitingSince>12000)reject(Object.assign(Error('The stream stopped delivering media. Reopen it or select another result.'),{stalled:true}));
        },120);
        lifetime.signal.addEventListener('abort',()=>clearInterval(timer),{once:true});
      });
      const playback=Promise.all([presentFrames(()=>nextPacket(frames,'video'),firstFrame,canvas,ctx,
        ()=>paused ? (presented?-Infinity:previewTime) : audio.currentTime-origin,
        timestamp=>{
          options.frame?.(timestamp-beginning);
          if(!presented){
            presented=true;
            void metadataReady?.then(async()=>{
              if(durationMissing && !stopped)reportDuration(await input.computeDuration(hasAudio?[video,track]:[video],{skipLiveWait:true}));
            }).catch(()=>{});
          }
        },until=>{videoUntil=until;},lifetime.signal),sound()]);
      await Promise.race([playback,stalled]);
      if(!stopped)notify('Playback finished.');
    }finally{clearTimeout(startupTimer);cancelStartup=null;stop();}
  }
  async function run(){
    if(!compatible && !path.startsWith('/play/'))return play();
    // A blocked header or first-sample read happens before the playback
    // watchdog starts. Give the engine one independent attempt at the file.
    const deadline=new Promise((_,reject)=>{
      cancelStartup=()=>reject(new DOMException('Playback stopped.','AbortError'));
      startupTimer=setTimeout(()=>reject(Object.assign(Error(compatible
        ? 'The streaming engine could not start this file within 45 seconds. Select another cached result.'
        : 'The direct stream did not start within 20 seconds.'),{remux:!compatible})),compatible?45000:20000);
    });
    try{return await Promise.race([play(),deadline]);}finally{stop();}
  }
  return {run,stop,setPaused,setVolume(v){gain.gain.value=Math.max(0,Math.min(1,v));},async toggle(){await setPaused(!paused);return paused;}};
}
