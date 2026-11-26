import {downloadSegment,setParallelSegments} from '/player.mjs';

const run=document.querySelector('#run');
const status=document.querySelector('#status');
const results=document.querySelector('#results');

run.onclick=async()=>{
  run.disabled=true;results.replaceChildren();
  const controller=new AbortController();
  const keepVisible=()=>{if(document.hidden)controller.abort();};
  document.addEventListener('visibilitychange',keepVisible);
  try{
    const manifest=await fetch('/probe/speed-sample.json');
    if(!manifest.ok)throw Error('Generate the probe clips on the host with pnpm run probes, then restart the gateway.');
    const {sha256:expected}=await manifest.json();
    setParallelSegments(false);
    const first=crypto.getRandomValues(new Uint8Array(1))[0]%2===1;
    const samples=[];
    for(const parallel of [first,!first,!first,first]){
      const label=parallel?'Parallel':'Single';
      status.textContent='Download '+(samples.length+1)+' of 4 · '+label+'…';
      const signal=AbortSignal.any([controller.signal,AbortSignal.timeout(90000)]);
      const start=performance.now();
      const blob=await downloadSegment('/probe/h264-1080.mp4',signal,parallel);
      const mbps=blob.size*8/1000/(performance.now()-start);
      const hash=new Uint8Array(await crypto.subtle.digest('SHA-256',await blob.arrayBuffer()));
      if(Array.from(hash,b=>b.toString(16).padStart(2,'0')).join('')!==expected)throw Error('The sample could not be verified.');
      samples.push({parallel,mbps});
      const li=document.createElement('li');li.textContent=label+' · '+mbps.toFixed(1)+' Mbps';results.append(li);
    }
    const enabled=[samples.slice(0,2),samples.slice(2)].every(pair=>
      pair.find(s=>s.parallel).mbps>=1.2*pair.find(s=>!s.parallel).mbps);
    setParallelSegments(enabled);
    status.textContent=enabled?'Parallel downloads enabled. Reopen your stream in Stremio.':'Single downloads kept. Parallel requests did not consistently improve delivery.';
    const response=await fetch('/api/probe/speed',{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify({samples})});
    if(response.ok)status.textContent+=' Report '+(await response.json()).report+'.';
  }catch(error){
    if(results.childElementCount<4)status.textContent=controller.signal.aborted?'Test interrupted. Keep this tab visible and try again.':'Test incomplete. '+error.message;
  }finally{document.removeEventListener('visibilitychange',keepVisible);run.disabled=false;}
};
