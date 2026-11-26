import fs from 'node:fs';
import path from 'node:path';
import os from 'node:os';
import {randomBytes} from 'node:crypto';
import {execFileSync} from 'node:child_process';
import config from '../config.cjs';

fs.mkdirSync(config.state, {recursive:true, mode:0o700});
const credentials = path.join(config.state, 'credentials.json');
if (!fs.existsSync(credentials)) {
    const settings = {username:'viewer', password:randomBytes(24).toString('base64url')};
    fs.writeFileSync(credentials, JSON.stringify(settings, null, 2)+'\n', {flag:'wx', mode:0o600});
}
config.readCredentials();
const key = path.join(config.state, 'source.key');
const cert = path.join(config.state, 'source.crt');
if (fs.existsSync(key) !== fs.existsSync(cert)) throw Error('Incomplete internal TLS pair in .local. Restore both files or move the remaining file aside and rerun setup.');
if (!fs.existsSync(key)) {
    const git = execFileSync('where.exe', ['git.exe'], {encoding:'utf8'}).trim().split(/\r?\n/)[0];
    const bundled = path.resolve(path.dirname(git), '../usr/bin/openssl.exe');
    const openssl = fs.existsSync(bundled) ? bundled : 'openssl.exe';
    const temp = fs.mkdtempSync(path.join(os.tmpdir(), 'canvas-cert-'));
    try {
        const args = ['req','-x509','-newkey','rsa:2048','-nodes','-days','3650','-subj','/CN=localhost',
            '-keyout',path.join(temp,'key'),'-out',path.join(temp,'cert')];
        execFileSync(openssl, args, {stdio:'pipe'});
        fs.copyFileSync(path.join(temp,'key'), key, fs.constants.COPYFILE_EXCL);
        fs.copyFileSync(path.join(temp,'cert'), cert, fs.constants.COPYFILE_EXCL);
    } finally { fs.rmSync(temp,{recursive:true,force:true}); }
}
