'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const { spawn } = require('node:child_process');
const { createInterface } = require('node:readline');
const path = require('node:path');
const fs = require('node:fs');
const os = require('node:os');
const { pathToFileURL } = require('node:url');
const executable = process.env.FUSION_TEST_EXE || path.join(__dirname, '..', 'dist', 'Fusion.exe');

test('GPU model conversion preserves every finite half-precision value and rejects non-finite weights', async () => {
    const assets = path.join(__dirname, '..', 'app', 'assets', 'engines');
    const { float32Maia3, halfToFloat } = await import(pathToFileURL(path.join(assets, 'Maia3', 'float32.js')));
    const { field, get, join } = await import(pathToFileURL(path.join(assets, 'libraries', 'protobuf.js')));
    const bits = Array.from({ length: 65536 }, (_, value) => value).filter(value => (value & 0x7c00) !== 0x7c00);
    const raw = new Uint8Array(bits.length * 2);
    const view = new DataView(raw.buffer);
    bits.forEach((value, index) => view.setUint16(index * 2, value, true));
    const model = data => field(7, field(5, join([field(2, 10, 0), field(9, data)])));
    const tensor = get(get(float32Maia3(model(raw)), 7), 5);
    assert.equal(get(tensor, 2), 1);
    const converted = get(tensor, 9);
    assert.equal(converted.byteLength, bits.length * 4);
    const output = new DataView(converted.buffer, converted.byteOffset, converted.byteLength);
    bits.forEach((value, index) => assert.ok(Object.is(output.getFloat32(index * 4, true), halfToFloat(value)),
        `half value 0x${value.toString(16)}`));
    for(const value of [0x7c00, 0xfc00, 0x7e00]) {
        const invalid = new Uint8Array(2);
        new DataView(invalid.buffer).setUint16(0, value, true);
        assert.throws(() => float32Maia3(model(invalid)), /non-finite model weights/);
    }
});

test('browser Maia allowance returns a delayed policy without weakening UCI deadlines or bypassing Maia', async t => {
    const assets = path.join(__dirname, '..', 'app', 'assets', 'engines', 'Fusion');
    const { default: FusionEngine } = await import(pathToFileURL(path.join(assets, 'fusionEngine.js')));
    const { defaultOptions } = await import(pathToFileURL(path.join(assets, 'options.js')));
    t.mock.timers.enable({ apis: ['setTimeout'] });

    function pendingSearch(allowExtraMaiaTime, clockLimited = false) {
        const lines = [];
        const engine = Object.assign(Object.create(FusionEngine.prototype), {
            emit: line => lines.push(line), closed: false, standardUci: false, allowExtraMaiaTime
        });
        const search = {
            options: { ...defaultOptions(), 'Maia Wait': 1000, Randomness: 0 },
            startedAt: performance.now() - 100, movetime: 50, clockLimited, stockDone: true,
            legal: new Map([['e2e4', {}]]), frame: new Map(),
            candidates: new Map([['e2e4', { move: 'e2e4', cp: 20, depth: 1, pv: ['e2e4'] }]]),
            policy: null, neuralDone: false, finished: false
        };
        engine.current = search;
        engine.finishWhenReady(search);
        return { engine, search, lines };
    }

    for(const [browser, clock] of [[false, false], [true, true]]) {
        const { search, lines } = pendingSearch(browser, clock);
        t.mock.timers.tick(0);
        assert.equal(search.finished, true);
        assert.equal(lines.at(-1), 'bestmove (none)');
        assert.ok(lines.some(line => line.includes('raw Stockfish is never substituted')));
    }

    const delayed = pendingSearch(true);
    t.mock.timers.tick(150);
    assert.equal(delayed.search.finished, false);
    assert.ok(!delayed.lines.some(line => line.startsWith('bestmove ')));
    delayed.search.policy = { e2e4: 1 };
    delayed.search.neuralDone = true;
    delayed.engine.finishWhenReady(delayed.search);
    assert.equal(delayed.lines.at(-1), 'bestmove e2e4');
    t.mock.timers.tick(1000);
    assert.equal(delayed.lines.filter(line => line.startsWith('bestmove ')).length, 1);

    const timeout = pendingSearch(true);
    t.mock.timers.tick(999);
    assert.equal(timeout.search.finished, false);
    t.mock.timers.tick(1);
    assert.equal(timeout.lines.at(-1), 'bestmove (none)');
    assert.ok(timeout.lines.some(line => line.includes('Maia wait limit reached')));
    assert.ok(timeout.lines.some(line => line.includes('raw Stockfish is never substituted')));
});

test('Windows executable runs Maia-backed UCI searches and shuts down', { timeout: 120000 }, async t => {
    assert.equal(process.platform, 'win32', 'the packaged executable requires Windows');
    const data = fs.mkdtempSync(path.join(os.tmpdir(), 'fusion-uci-test-'));
    t.after(() => fs.rmSync(data, { recursive: true, force: true }));
    const log = path.join(data, 'logs');
    fs.mkdirSync(log);
    fs.writeFileSync(path.join(log, 'fusion-engine-log.txt'), Buffer.alloc(1024 * 1024, 65));
    const child = spawn(executable, [], { stdio: ['pipe', 'pipe', 'pipe'],
        env: { ...process.env, FUSION_DATA_DIR: data, FUSION_LOG_DIR: log,
            FUSION_DEBUG: '1', NODE_OPTIONS: '--this-is-not-a-node-option' } });
    const lines = [];
    let stderr = '', exited = false, waiter = null;
    child.stderr.setEncoding('utf8');
    child.stderr.on('data', data => { stderr += data; });
    child.on('exit', () => { exited = true; });
    const stdout = createInterface({ input: child.stdout });
    stdout.on('line', line => {
        lines.push(line);
        if(waiter) waiter();
    });
    const result = new Promise((resolve, reject) => {
        child.on('error', reject);
        child.on('exit', (code, signal) => resolve({ code, signal }));
    });
    t.after(() => {
        stdout.close();
        if(!exited) {
            child.stdin.end('quit\n');
            child.kill();
        }
    });
    let cursor = 0;
    async function until(pattern, timeout = 60000) {
        const deadline = Date.now() + timeout;
        while(true) {
            while(cursor < lines.length) {
                const line = lines[cursor++];
                if(pattern.test(line)) return line;
            }
            if(exited) throw new Error(`Fusion exited while waiting for ${pattern}: ${stderr}\n${lines.join('\n')}`);
            const remaining = deadline - Date.now();
            if(remaining <= 0) throw new Error(`Timed out waiting for ${pattern}: ${stderr}\n${lines.join('\n')}`);
            await new Promise(resolve => {
                const timer = setTimeout(() => { waiter = null; resolve(); }, remaining);
                waiter = () => { clearTimeout(timer); waiter = null; resolve(); };
            });
        }
    }
    const send = command => child.stdin.write(`${command}\n`);
    send('uci');
    await until(/^id name .*Fusion .*Stockfish 18 Lite Single/);
    await until(/^option name UCI_Elo /);
    await until(/^uciok$/);
    assert.ok(lines.some(line => line.includes('Stockfish WASM project: https://github.com/nmrugg/stockfish.js')));
    assert.ok(lines.some(line => line.includes('Maia model source: https://github.com/CSSLab/maia-platform-frontend/blob/0013cc8e6ec52c88f5b3d694781d4cc8427cb91a/public/maia3/maia3_simplified.onnx')));
    send('isready');
    await until(/^readyok$/);
    assert.ok(!lines.some(line => /^option name Threads /.test(line)));
    assert.ok(lines.some(line => /Maia 3 inference backend: (?:webgpu|wasm)/.test(line)));
    assert.ok(!lines.some(line => /Maia 3 loading (?:\d|[1-9]\d)%/.test(line)),
        'the bundled model should load directly rather than being downloaded into a temporary cache');
    send('setoption name Personal Variation value 0');
    send('setoption name Randomness value 0');
    send('position startpos');
    send('d');
    await until(/^info string Fen: /);
    send('go depth 2 searchmoves e2e4');
    await until(/^info .*score cp .* pv e2e4 prob /);
    assert.equal(await until(/^bestmove /), 'bestmove e2e4');
    send('ucinewgame');
    send('position startpos moves e2e4');
    send('go depth 2 searchmoves e7e5');
    await until(/^info .*score cp .* pv e7e5 prob /);
    assert.equal(await until(/^bestmove /), 'bestmove e7e5');
    send('go infinite');
    await until(/^info depth /);
    send('stop');
    assert.match(await until(/^bestmove /), /^bestmove (?:[a-h][1-8][a-h][1-8][qrbn]?|\(none\))/);
    send('quit');
    assert.deepEqual(await result, { code: 0, signal: null }, stderr);
    assert.equal(stderr, '');
    assert.ok(fs.statSync(path.join(log, 'fusion-engine-log.txt')).size <= 1024 * 1024);
    for(const line of lines) {
        assert.match(line, /^(?:id (?:name|author) |option name |uciok$|readyok$|bestmove |info )/, line);
        if(line.startsWith('info ') && !line.startsWith('info string ')) {
            assert.doesNotMatch(line, /\b(?:rootcp|rootmate|rootwdl|rootmove|rootpv|prob)\b/);
            if(line.includes(' pv ')) assert.match(line.split(' pv ')[1], /^[a-h][1-8][a-h][1-8][qrbn]?(?: [a-h][1-8][a-h][1-8][qrbn]?)*$/);
        }
    }
});

test('copied executable works alone when logging is unavailable', { timeout: 120000 }, async t => {
    const data = fs.mkdtempSync(path.join(os.tmpdir(), 'fusion-standalone-test-'));
    t.after(() => fs.rmSync(data, { recursive: true, force: true }));
    const folder = path.join(data, 'standalone');
    fs.mkdirSync(folder);
    const copy = path.join(folder, 'Fusion.exe');
    fs.copyFileSync(executable, copy);
    assert.deepEqual(fs.readdirSync(folder), ['Fusion.exe']);
    const badLog = path.join(data, 'not-a-directory');
    fs.writeFileSync(badLog, 'x');
    const child = spawn(copy, [], {
        stdio: ['pipe', 'pipe', 'pipe'],
        env: { ...process.env, FUSION_DATA_DIR: data, FUSION_LOG_DIR: badLog, FUSION_DEBUG: '1' }
    });
    let output = '', error = '', exited = false;
    child.stdout.on('data', chunk => {
        output += chunk;
        if (/(?:^|\n)readyok\r?\n/.test(output) && !child.stdin.destroyed) child.stdin.end('quit\n');
    });
    child.stderr.on('data', chunk => { error += chunk; });
    child.stdin.write('uci\nisready\n');
    const result = await new Promise((resolve, reject) => {
        const timer = setTimeout(() => { child.kill(); reject(new Error('Standalone startup timed out')); }, 90000);
        child.on('error', reject);
        child.on('exit', code => { clearTimeout(timer); exited = true; resolve(code); });
    });
    assert.equal(exited, true);
    assert.equal(result, 0, output);
    assert.equal(error, '');
    assert.match(output, /info string Fusion: log unavailable:/);
    assert.equal((output.match(/info string Fusion: log unavailable:/g) || []).length, 1);
    assert.match(output, /(?:^|\n)readyok\r?\n/);
});

test('concurrent cold starts share a runtime cache and persistent identity', { timeout: 180000 }, async t => {
    const data = fs.mkdtempSync(path.join(os.tmpdir(), 'fusion-identity-test-'));
    t.after(() => fs.rmSync(data, { recursive: true, force: true }));
    const stale = 'acas-fusion-runtime-2147483647-0123456789abcdef0123456789abcdef';
    fs.mkdirSync(path.join(data, stale));
    fs.writeFileSync(path.join(data, stale, 'fusion-runtime-marker'), stale);
    const run = () => new Promise((resolve, reject) => {
        const child = spawn(executable, [], {
            env: { ...process.env, FUSION_DATA_DIR: data, FUSION_CACHE_DIR: path.join(data, 'cache'),
                FUSION_LOG_DIR: path.join(data, 'logs'), TEMP: data, TMP: data }, stdio: ['pipe', 'pipe', 'pipe']
        });
        let output = '', error = '', finished = false;
        const timer = setTimeout(() => { child.kill(); reject(new Error(`Fusion startup timed out: ${error}`)); }, 120000);
        child.on('error', reject);
        child.stderr.on('data', chunk => { error += chunk; });
        child.stdout.on('data', chunk => {
            output += chunk;
            if(!finished && /(?:^|\n)readyok\r?\n/.test(output)) {
                finished = true;
                child.stdin.write('quit\n');
            }
        });
        child.on('exit', code => {
            clearTimeout(timer);
            if(code !== 0 || !finished || /(?:unable to create cache|gpu cache creation failed|failed to open persistent cache)/i.test(error))
                reject(new Error(`Fusion exited ${code}: ${error}\n${output}`));
            else resolve();
        });
        child.stdin.write('uci\nisready\n');
    });
    await Promise.all([run(), run()]);
    const seeds = fs.readdirSync(data, { recursive: true }).filter(name => path.basename(name) === 'fusion-identity-seed');
    assert.equal(seeds.length, 1);
    const seedFile = path.join(data, seeds[0]);
    const seed = fs.readFileSync(seedFile, 'utf8');
    assert.match(seed, /^[1-9]\d*$/);
    await run();
    assert.equal(fs.readFileSync(seedFile, 'utf8'), seed);
    assert.equal(fs.readdirSync(data).filter(name => /^acas-fusion-runtime-/.test(name)).length, 0,
        'runtime caches are removed after the process exits');
    assert.equal(fs.readdirSync(path.join(data, 'cache')).filter(name => /^[a-f0-9]{64}$/.test(name)).length, 1);
});
