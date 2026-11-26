// Run Stremio's installed streaming service with a dedicated loopback listener.
const path = require('node:path');
const fs = require('node:fs');
const http = require('node:http');
const {install,state,port:parsePort} = require('./config.cjs');
process.env.APP_PATH = path.join(state, 'engine');
process.env.CASTING_DISABLED = '1';
process.env.NO_HTTPS_SERVER = '1';
process.env.NO_NETWORK_INTERFACES = '1';
process.env.FFMPEG_BIN = path.join(install, 'ffmpeg.exe');
process.env.FFPROBE_BIN = path.join(install, 'ffprobe.exe');
fs.mkdirSync(process.env.APP_PATH, {recursive:true});
const listen = http.Server.prototype.listen;
http.Server.prototype.listen = function(port,...args) {
    if (port === 11470) {
        http.Server.prototype.listen = listen;
        return listen.call(this, parsePort(process.env.ENGINE_PORT,17423), '127.0.0.1', ...args);
    }
    return listen.call(this,port,...args);
};
require(path.join(install,'server.js'));
