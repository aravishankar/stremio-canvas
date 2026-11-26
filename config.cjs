const fs = require('node:fs');
const path = require('node:path');
const os = require('node:os');

const root = __dirname;
const state = path.join(root, '.local');
const install = process.env.STREMIO_INSTALL || path.join(os.homedir(), 'AppData', 'Local', 'Programs', 'Stremio');

function port(value, fallback) {
    const number = Number(value ?? fallback);
    if (!Number.isInteger(number) || number < 1 || number > 65535) throw Error('Invalid TCP port.');
    return number;
}

function readCredentials() {
    const {username, password} = JSON.parse(fs.readFileSync(path.join(state, 'credentials.json'), 'utf8'));
    if (typeof username !== 'string' || !username || /[:\r\n]/.test(username) ||
        typeof password !== 'string' || password.length < 16 || /[\r\n]/.test(password)) {
        throw Error('Set a gateway username and a password of at least 16 characters in .local/credentials.json.');
    }
    return {username, password};
}

module.exports = {root, state, install, port, readCredentials};
