import {execFile} from 'node:child_process';
import config from './config.cjs';
import {join} from 'node:path';
import {promisify} from 'node:util';

const execute=promisify(execFile);
const {install}=config;
const textCodecs=new Set(['subrip','ass','ssa','webvtt','mov_text','text']);
function run(binary,args,signal){
    return execute(join(install,binary+'.exe'),args,{windowsHide:true,signal,timeout:28000,maxBuffer:4*1024*1024,encoding:'utf8'});
}
function input(format,url){
    return ['-protocol_whitelist','http,tcp','-f',format,'-i',url];
}
export async function listCaptions(url,format,signal){
    const {stdout}=await run('ffprobe',['-v','error','-select_streams','s','-show_entries','stream=index,codec_name:stream_tags=language,title','-of','json',...input(format,url)],signal);
    return (JSON.parse(stdout).streams||[]).filter(s=>Number.isInteger(s.index)&&textCodecs.has(s.codec_name)).map(s=>({
        index:s.index,lang:s.tags?.language||'und',label:s.tags?.title||s.tags?.language||('Track '+s.index),
    }));
}
export async function readCaptions(url,format,index,from,to,signal){
    // Seek with a lead-in so a caption already on screen at the window boundary
    // can be included. Keep original timestamps for the canvas playback clock.
    const start=Math.max(0,from/1000-30);
    const {stdout}=await run('ffmpeg',['-nostdin','-v','error','-copyts','-start_at_zero','-ss',String(start),...input(format,url),
        '-map','0:'+index,'-to',String(to/1000),'-c:s','ass','-f','ass','pipe:1'],signal);
    return stdout;
}
