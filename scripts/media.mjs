import fs from 'node:fs';
import path from 'node:path';
import {execFileSync} from 'node:child_process';
import {createHash} from 'node:crypto';
import config from '../config.cjs';

const ffmpeg=path.join(config.install,'ffmpeg.exe');
process.chdir(config.root);
function generate(file, args) {
    if (fs.existsSync(file)) return;
    const output=file+'.partial'+path.extname(file);
    try {
        execFileSync(ffmpeg,['-hide_banner','-loglevel','error','-nostdin','-y',...args,output],{stdio:'inherit'});
        fs.renameSync(output,file);
    } finally {fs.rmSync(output,{force:true});}
}
const pattern=size=>['-f','lavfi','-i','testsrc2=size='+size+':rate=24'];
generate('public/demo.webm',[...pattern('640x360'),'-f','lavfi','-i','sine=frequency=440','-i','scripts/demo.vtt',
    '-map','0:v','-map','1:a','-map','2:s','-t','10','-c:v','libvpx-vp9','-deadline','realtime','-cpu-used','6',
    '-b:v','800k','-c:a','libopus','-c:s','webvtt','-metadata:s:s:0','language=eng']);
if (process.argv.includes('--probes')) {
    for (const [name,size,codec] of [['h264-720','1280x720','libx264'],['h264-1080','1920x1080','libx264'],
        ['h264-2160','3840x2160','libx264'],['hevc-2160','3840x2160','libx265']]) {
        generate('public/probe/'+name+'.mp4',[...pattern(size),'-t','5','-an','-c:v',codec,'-preset','ultrafast',
            '-pix_fmt',codec==='libx265'?'yuv420p10le':'yuv420p','-movflags','+faststart']);
    }
    const sha256=createHash('sha256').update(fs.readFileSync('public/probe/h264-1080.mp4')).digest('hex');
    fs.writeFileSync('public/probe/speed-sample.json',JSON.stringify({sha256}));
}
