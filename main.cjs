'use strict';

const { app, BrowserWindow, ipcMain } = require('electron');
const http = require('node:http');
const { createReadStream, statSync } = require('node:fs');
const fsSync = require('node:fs');
const fs = require('node:fs/promises');
const { randomBytes, randomInt } = require('node:crypto');
const net = require('node:net');
const path = require('node:path');
const os = require('node:os');
const readline = require('node:readline');

app.commandLine.appendSwitch('no-proxy-server');
const defaultIdentityDirectory = app.getPath('userData');
const root = __dirname;
const prefix = `/${randomBytes(24).toString('hex')}/`;
const contentTypes = {
    '.html': 'text/html; charset=utf-8', '.js': 'text/javascript; charset=utf-8',
    '.mjs': 'text/javascript; charset=utf-8', '.json': 'application/json',
    '.wasm': 'application/wasm', '.onnx': 'application/octet-stream'
};
let window;
let rendererReady = false;
let closing = false;
const pending = [];
const pipeArgument = process.argv.find(arg => arg.startsWith('--fusion-pipe='));
const pipeName = pipeArgument?.slice('--fusion-pipe='.length);
if(!/^fusion-[a-f0-9]{32}$/.test(pipeName || '')) {
    console.error('Fusion must be started using Fusion.exe.');
    app.exit(1);
}
const temporaryRoot = os.tmpdir();
for(const entry of fsSync.readdirSync(temporaryRoot, { withFileTypes: true })) {
    const match = /^acas-fusion-runtime-(\d+)-[a-f0-9]{32}$/.exec(entry.name);
    if(!entry.isDirectory() || !match) continue;
    const directory = path.join(temporaryRoot, entry.name);
    try { if(fsSync.readFileSync(path.join(directory, 'fusion-runtime-marker'), 'utf8') !== entry.name) continue; }
    catch(error) {
        if(error.code !== 'ENOENT') console.error('Could not inspect a previous Fusion runtime:', error);
        continue;
    }
    try { process.kill(Number(match[1]), 0); }
    catch(error) {
        if(error.code === 'ESRCH') {
            try { fsSync.rmSync(directory, { recursive: true, force: true }); }
            catch(cleanupError) { console.error('Could not remove a previous Fusion runtime cache:', cleanupError); }
        } else if(error.code !== 'EPERM') console.error('Could not check a previous Fusion runtime:', error);
    }
}
const runtimeDirectory = path.join(temporaryRoot, `acas-fusion-runtime-${process.pid}-${pipeName.slice(7)}`);
fsSync.mkdirSync(runtimeDirectory);
fsSync.writeFileSync(path.join(runtimeDirectory, 'fusion-runtime-marker'), path.basename(runtimeDirectory), { flag: 'wx' });
app.setPath('userData', runtimeDirectory);
app.setPath('sessionData', runtimeDirectory);
const transport = net.createConnection(`\\\\.\\pipe\\${pipeName}`);
transport.on('error', error => { console.error('Fusion launcher connection:', error); stop(1); });

function stop(code = 0) {
    if(closing) return;
    closing = true;
    if(process.env.FUSION_DEBUG) console.error('Fusion stopping:', code);
    app.exit(code);
}

const server = http.createServer((request, response) => {
    try {
        if(process.env.FUSION_DEBUG) console.error('Fusion request:', request.method, request.url);
        const url = new URL(request.url, 'http://127.0.0.1');
        if(request.method !== 'GET' || !url.pathname.startsWith(prefix)) {
            response.writeHead(404).end();
            return;
        }
        const relative = decodeURIComponent(url.pathname.slice(prefix.length));
        const file = path.resolve(root, relative);
        if(!file.startsWith(root + path.sep) || !statSync(file).isFile()) {
            response.writeHead(404).end();
            return;
        }
        response.writeHead(200, {
            'Content-Type': contentTypes[path.extname(file)] || 'application/octet-stream',
            'Cache-Control': 'no-store',
            'X-Content-Type-Options': 'nosniff'
        });
        createReadStream(file).on('error', error => response.destroy(error)).pipe(response);
    } catch(error) {
        if(error.code === 'ENOENT' || error.code === 'ENOTDIR' || error instanceof URIError)
            response.writeHead(404).end();
        else {
            console.error('Fusion asset server:', error);
            response.writeHead(500).end();
        }
    }
});

server.on('error', error => { console.error('Fusion asset server:', error); stop(1); });
ipcMain.on('fusion-ready', event => {
    if(event.sender !== window?.webContents) return;
    rendererReady = true;
    pending.splice(0).forEach(command => window.webContents.send('fusion-command', command));
});
ipcMain.on('fusion-line', (event, line) => {
    if(event.sender === window?.webContents && typeof line === 'string') transport.write(`${line}\n`);
});
ipcMain.on('fusion-error', (event, message) => {
    if(event.sender !== window?.webContents) return;
    console.error('Fusion worker:', message);
    stop(1);
});

const input = readline.createInterface({ input: transport, crlfDelay: Infinity });
input.on('line', line => {
    if(rendererReady) window.webContents.send('fusion-command', line);
    else pending.push(line);
    if(line.trim() === 'quit') setTimeout(() => stop(), 100);
});
input.on('close', () => {
    if(process.env.FUSION_DEBUG) console.error('Fusion input closed');
    stop();
});

async function identitySeed() {
    const directory = process.env.FUSION_DATA_DIR || defaultIdentityDirectory;
    if(!path.isAbsolute(directory)) throw new Error('FUSION_DATA_DIR must be an absolute path.');
    const file = path.join(directory, 'fusion-identity-seed');
    await fs.mkdir(directory, { recursive: true });
    try { await fs.writeFile(file, String(randomInt(1, 2147483648)), { flag: 'wx' }); }
    catch(error) { if(error.code !== 'EEXIST') throw error; }
    for(let attempt = 0; attempt < 20; attempt++) {
        const value = await fs.readFile(file, 'utf8');
        if(value === '') {
            await new Promise(resolve => setTimeout(resolve, 25));
            continue;
        }
        const seed = Number(value);
        if(!/^[1-9]\d*$/.test(value) || !Number.isSafeInteger(seed) || seed > 2147483647)
            throw new Error('Invalid saved Fusion identity seed.');
        return seed;
    }
    throw new Error('Fusion identity seed could not be read.');
}

app.whenReady().then(identitySeed).then(seed => server.listen(0, '127.0.0.1', () => {
    window = new BrowserWindow({
        show: false,
        webPreferences: {
            preload: path.join(root, 'preload.cjs'),
            contextIsolation: true,
            sandbox: true,
            partition: 'fusion-engine'
        }
    });
    window.webContents.on('render-process-gone', (_event, details) => {
        console.error('Fusion renderer stopped:', details.reason);
        stop(1);
    });
    window.webContents.on('did-fail-load', (_event, code, description, url) =>
        console.error(`Fusion page failed to load ${url}: ${description} (${code})`));
    window.loadURL(`http://127.0.0.1:${server.address().port}${prefix}runner.html?identitySeed=${seed}`).catch(error => {
        console.error('Could not start Fusion:', error);
        stop(1);
    });
})).catch(error => { console.error('Could not start Fusion:', error); stop(1); });
app.on('before-quit', () => {
    closing = true;
    server.close();
});
