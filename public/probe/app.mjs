import {createPlayer} from '/player.mjs';
const get=id=>document.getElementById(id);
const canvas=document.querySelector('canvas');
const clips=['h264-720','h264-1080','h264-2160','hevc-2160'];
const names=['720p H.264','1080p H.264','4K H.264','4K HEVC 10-bit'];
async function measure(clip,name,audio){
  const row={clip,status:'failed'};
  let player,url,timer,first=0,last=0,frames=0,maxGap=0;
  const controller=new AbortController();
  try{
    get('status').textContent='Downloading '+name+'…';
    const request=performance.now();
    const response=await fetch('/probe/'+clip+'.mp4',{signal:AbortSignal.timeout(30000)});
    if(!response.ok)throw Error('Download failed');
    row.ttfbMs=Math.round(performance.now()-request);
    const blob=await response.blob();
    row.mbps=Number((8*blob.size/1000/Math.max(1,performance.now()-request)).toFixed(1));
    url=URL.createObjectURL(blob);
    get('status').textContent='Playing '+name+' from device memory…';
    const start=performance.now();
    player=createPlayer(url,canvas,()=>{},{audioContext:audio,frame:()=>{
      const now=performance.now();
      if(!first){first=now;row.firstFrameMs=Math.round(now-start);}
      if(last)maxGap=Math.max(maxGap,now-last);
      frames++;last=now;
    }});
    player.setVolume(0);
    await Promise.race([player.run(),new Promise((_,reject)=>{
      timer=setTimeout(()=>reject(Error('Playback timeout')),15000);
      controller.signal.addEventListener('abort',()=>reject(Error('Interrupted')),{once:true});
    })]);
    if(frames<2)throw Error('No frames');
    row.status='played';row.fps=Number(((frames-1)*1000/(last-first)).toFixed(1));row.gapMs=Math.round(maxGap);
  }catch(e){
    row.status=/codec|decoder|VideoDecoder/i.test(e.message)?'decoder':/timeout|timed out/i.test(e.message)?'timeout':'failed';
  }finally{clearTimeout(timer);controller.abort();player?.stop();if(url)URL.revokeObjectURL(url);}
  return row;
}
get('run').onclick=async()=>{
  get('rows').replaceChildren();get('run').disabled=true;let audio;
  try{
    if(!globalThis.VideoDecoder)throw Error('This browser does not expose WebCodecs video decoding.');
    audio=new AudioContext();await audio.resume();
    const samples=[];
    for(let i=0;i<clips.length;i++){
      if(document.hidden)throw Error('Keep the tab visible and run the probe again.');
      const row=await measure(clips[i],names[i],audio);samples.push(row);
      const tr=document.createElement('tr');
      const outcome={decoder:'Decoder unavailable',timeout:'Timed out',failed:'Failed'}[row.status]??'—';
      for(const value of [names[i],row.mbps==null?'—':row.mbps+' Mbps',row.firstFrameMs==null?outcome:row.firstFrameMs+' ms',row.fps??outcome,row.gapMs==null?'—':row.gapMs+' ms']){
        const cell=document.createElement('td');cell.textContent=value;tr.append(cell);
      }
      get('rows').append(tr);
    }
    const r=await fetch('/api/probe',{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify({samples})});
    if(!r.ok)throw Error('The results are shown below. Saving the report failed.');
    const {report}=await r.json();get('status').textContent='Finished. Report '+report;
  }catch(e){get('status').textContent=e.message;}
  finally{await audio?.close();get('run').disabled=false;}
};
