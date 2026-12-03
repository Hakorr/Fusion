'use strict';
const { spawnSync } = require('node:child_process');
const fs = require('node:fs');
const path = require('node:path');
const crypto = require('node:crypto');

if(process.platform !== 'win32') throw new Error('The Fusion executable must be built on Windows.');
const root = __dirname;
const buildDirectory = path.resolve(root, process.env.FUSION_BUILD_DIR || 'dist');
const output = path.join(buildDirectory, 'win-unpacked');
const payload = path.join(buildDirectory, 'fusion-payload.zip');
const payloadId = path.join(buildDirectory, 'fusion-payload-id.txt');
const compiler = path.join(process.env.WINDIR || 'C:\\Windows', 'Microsoft.NET', 'Framework64', 'v4.0.30319', 'csc.exe');
if(!fs.existsSync(compiler)) throw new Error(`Windows .NET Framework C# compiler not found: ${compiler}`);

function run(command, args, env = process.env) {
    const result = spawnSync(command, args, { cwd: root, env, stdio: 'inherit' });
    if(result.error) throw result.error;
    if(result.status !== 0) throw new Error(`${path.basename(command)} exited with ${result.status}`);
}

run(process.execPath, [path.join(root, 'node_modules', 'electron-builder', 'cli.js'),
    '--win', 'dir', '--x64', '--publish', 'never', `--config.directories.output=${buildDirectory}`],
    { ...process.env, CSC_IDENTITY_AUTO_DISCOVERY: 'false' });
fs.copyFileSync(path.join(root, 'README.md'), path.join(output, 'README.md'));
fs.copyFileSync(path.join(root, 'LICENSE'), path.join(output, 'LICENSE.txt'));
fs.cpSync(path.join(root, 'licenses'), path.join(output, 'licenses'), { recursive: true });
try {
    if(fs.existsSync(payload)) fs.unlinkSync(payload);
    run('tar.exe', ['-a', '-cf', payload, '-C', output, '.']);
    const hash = crypto.createHash('sha256');
    const fd = fs.openSync(payload, 'r');
    try {
        const buffer = Buffer.allocUnsafe(1024 * 1024);
        let length;
        while((length = fs.readSync(fd, buffer, 0, buffer.length, null)) > 0) hash.update(buffer.subarray(0, length));
    } finally { fs.closeSync(fd); }
    fs.writeFileSync(payloadId, hash.digest('hex'), 'ascii');
    run(compiler, ['/nologo', '/target:exe', '/platform:x64',
        '/reference:System.IO.Compression.dll', '/reference:System.IO.Compression.FileSystem.dll',
        `/resource:${payload},FusionPayload`, `/resource:${payloadId},FusionPayloadId`,
        `/out:${path.join(buildDirectory, 'Fusion.exe')}`, path.join(root, 'launcher.cs')]);
} finally {
    if(fs.existsSync(payload)) fs.unlinkSync(payload);
    if(fs.existsSync(payloadId)) fs.unlinkSync(payloadId);
}
console.log(`Single-file Fusion executable: ${path.join(buildDirectory, 'Fusion.exe')}`);
