const EventEmitter = require('eventemitter3');
const defaults = {stream:null, loaded:false, time:null, duration:null, paused:null, volume:100, muted:false,
    buffering:false, loadingMessage:null, live:null, videoScale:'contain', audioTracks:[], selectedAudioTrackId:null,
    subtitlesTracks:[], selectedSubtitlesTrackId:null, subtitlesSize:100, subtitlesOffset:0};
const manifest = {name:'CanvasVideo',external:false,props:Object.keys(defaults),commands:['load','unload'],events:['ended','error','propChanged']};

class CanvasVideo extends EventEmitter {
    constructor(options) {
        super();
        this.container = options.containerElement;
        this.onSubtitleSources = options.onSubtitleSources;
        this.state = {...defaults};
        this.generation = 0;
    }
    change(name,value) {
        if (this.state[name] !== value) {
            this.state[name] = value;
            this.emit('propChanged',name,value);
        }
    }
    unload() {
        this.generation++;
        this.subtitleRequest?.abort();
        this.subtitleRequest = null;
        this.player?.stop();
        this.player = null;
        this.session?.close();
        this.session = null;
        this.url = null;
        this.canvas?.remove();
        this.canvas = null;
        for (const key of ['stream','loaded','time','duration','paused','buffering','loadingMessage','audioTracks','selectedAudioTrackId']) this.change(key,defaults[key]);
    }
    destroy() { this.unload(); this.removeAllListeners(); }
    async load(args,container) {
        this.unload();
        const generation = this.generation;
        this.canvas = document.createElement('canvas');
        this.canvas.style.cssText = 'display:block;width:100%;height:100%;object-fit:contain';
        container.appendChild(this.canvas);

        this.change('stream',args.stream);
        this.change('buffering',true);
        try {
            const {url,behaviorHints} = args.stream;
            const response = await fetch('/api/open',{method:'POST',headers:{'Content-Type':'application/json'},
                body:JSON.stringify({url,headers:behaviorHints?.proxyHeaders?.request})});
            const data = await response.json();
            if (!response.ok) throw new Error(data.error);
            const {createPlayer,createPlaybackSession} = await import(/* webpackIgnore: true */ '/player.mjs');
            if (generation !== this.generation) return;
            this.session = createPlaybackSession();
            this.createPlayer = createPlayer;
            this.url = data.path;
            this.start(args.time || 0,false);
        } catch (error) { if (generation === this.generation) this.failure(error); }
    }
    failure(error) {
        this.change('buffering',false);
        this.emit('error',{critical:true,message:error.message,code:0});
    }
    discoverSubtitles() {
        if (this.subtitleRequest || !this.url) return;
        const request = new AbortController();
        this.subtitleRequest = request;
        const path = this.url.replace('/play/', '/captions/');
        fetch(path, {signal:request.signal})
            .then(response => response.ok ? response.json() : [])
            .then(sources => {
                if (!request.signal.aborted && sources.length) this.onSubtitleSources(sources.map(source => ({
                    ...source, url:new URL(source.url, location.href).href, windowed:true,
                })));
            }).catch(() => {});
    }
    async start(time,paused) {
        this.player?.stop();
        const generation = ++this.generation;
        const change = (key,value) => { if (generation === this.generation) this.change(key,value); };
        try {
            change('time',time);
            change('buffering',true);
            change('paused',paused);
            this.player = this.createPlayer(this.url,this.canvas,message=>change('loadingMessage',message),{
                session:this.session, start:time/1000, paused, trackId:this.state.selectedAudioTrackId,
                buffering:value=>change('buffering',value),
                metadata:(duration,tracks,selected)=>{
                    change('duration',Number.isFinite(duration)?Math.round(duration*1000):null);
                    change('audioTracks',tracks);change('selectedAudioTrackId',selected);
                },
                frame:seconds=>{
                    if (generation !== this.generation) return;
                    this.discoverSubtitles();
                    change('loaded',true);change('buffering',false);
                    if (Math.abs(seconds*1000-this.state.time)>=200) change('time',Math.round(seconds*1000));
                }
            });
            this.player.setVolume(this.state.muted ? 0 : this.state.volume/100);
            await this.player.run();
            if (generation === this.generation) this.emit('ended');
        } catch (error) { if (generation === this.generation) this.failure(error); }
    }
    dispatch(action, options) {
        const {propName:name,propValue:value} = action;
        if (action.type === 'observeProp') return this.emit('propValue',name,this.state[name]);
        if (action.type === 'command') {
            if (action.commandName === 'load') return this.load(action.commandArgs,this.container);
            if (action.commandName === 'destroy') return this.destroy();
            if (action.commandName === 'unload') this.unload();
            return;
        }
        if (action.type === 'setProp' && name === 'selectedSubtitlesTrackId') {
            // The subtitle wrapper maps this event to its selected overlay track.
            return this.emit('propChanged',name,null);
        }
        if (action.type === 'setProp' && ['subtitlesSize','subtitlesOffset'].includes(name)) return this.change(name,value);
        if (action.type !== 'setProp' || !this.player) return;
        if (name === 'time' && Number.isFinite(value)) return this.start(Math.max(0,value),this.state.paused);
        if (name === 'selectedAudioTrackId') {
            if (this.state.selectedAudioTrackId === value) return;
            this.change(name,value); return this.start(this.state.time,this.state.paused);
        }
        if (name === 'paused') this.player.setPaused(value).catch(()=>{});
        else if (name === 'volume' || name === 'muted') {
            this.change(name,value); this.player.setVolume(this.state.muted ? 0 : this.state.volume/100);
        } else if (name === 'videoScale') this.canvas.style.objectFit=value;
        else return;
        this.change(name,value);
    }
}
CanvasVideo.manifest = manifest;
module.exports = CanvasVideo;
