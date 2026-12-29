import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import fs from 'node:fs';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';

import GithubClient from '../modules/github-client.mjs';
import { parseLfsPointer, downloadLfsObject } from '../modules/git-lfs.mjs';

const pointerFor = (content) => {
    const buffer = Buffer.from(content);
    return {
        oid: crypto.hash('sha256', buffer),
        size: buffer.length,
        text: `version https://git-lfs.github.com/spec/v1\noid sha256:${crypto.hash('sha256', buffer)}\nsize ${buffer.length}\n`,
    };
};

// A fake GitHub (API + raw files) and LFS server.
async function fixture(t, clientOptions = {}) {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'github-client-'));
    const state = {
        branches: ['main'],
        // files[branch][path] = text
        files: { main: {} },
        lfsObjects: {},
        log: [],
        alerts: [],
    };
    const server = http.createServer(async (req, res) => {
        const url = new URL(req.url, 'http://localhost');
        state.log.push(`${req.method} ${url.pathname}${url.search}`);
        let match;
        if ((match = url.pathname.match(/^\/repos\/owner\/repo\/branches\/(.+)$/))) {
            const branch = decodeURIComponent(match[1]);
            if (!state.branches.includes(branch)) {
                return res.writeHead(404).end();
            }
            res.setHeader('content-type', 'application/json');
            return res.end(JSON.stringify({ name: branch }));
        }
        if ((match = url.pathname.match(/^\/repos\/owner\/repo\/contents\/(.+)$/))) {
            const ref = url.searchParams.get('ref');
            const prefix = `${match[1]}/`;
            const listing = Object.keys(state.files[ref] ?? {})
                .filter(p => p.startsWith(prefix))
                .map(p => ({ name: p.slice(prefix.length), path: p }));
            res.setHeader('content-type', 'application/json');
            return res.end(JSON.stringify(listing));
        }
        if ((match = url.pathname.match(/^\/owner\/repo\/raw\/refs\/heads\/([^/]+)\/(.+)$/))) {
            const [, branch, filePath] = match;
            const text = state.files[branch]?.[filePath];
            if (text === undefined) {
                return res.writeHead(404).end();
            }
            const etag = `"${crypto.hash('sha256', text)}"`;
            if (req.headers['if-none-match'] === etag) {
                return res.writeHead(304, { etag }).end();
            }
            res.writeHead(200, { 'content-type': 'text/plain; charset=utf-8', etag });
            return res.end(text);
        }
        if (req.method === 'POST' && url.pathname === '/lfs/objects/batch') {
            let body = '';
            for await (const chunk of req) {
                body += chunk;
            }
            const { objects } = JSON.parse(body);
            res.setHeader('content-type', 'application/json');
            return res.end(JSON.stringify({
                objects: objects.map(({ oid, size }) => state.lfsObjects[oid] === undefined
                    ? { oid, size, error: { code: 404, message: 'Object does not exist' } }
                    : { oid, size, actions: { download: { href: `${state.base}/lfs/download/${oid}` } } }),
            }));
        }
        if ((match = url.pathname.match(/^\/lfs\/download\/(.+)$/))) {
            return res.end(state.lfsObjects[match[1]]);
        }
        res.writeHead(500).end();
    });
    t.after(() => {
        server.close();
        fs.rmSync(dir, { recursive: true, force: true });
    });
    await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
    state.base = `http://127.0.0.1:${server.address().port}`;
    state.client = new GithubClient({
        repo: 'owner/repo',
        apiUrl: state.base,
        rawUrl: state.base,
        lfsUrl: `${state.base}/lfs/`,
        alert: message => state.alerts.push(message),
        ...clientOptions,
    });
    state.client.cachePath = (name = '') => path.join(dir, name);
    state.addLfsFile = (branch, filePath, content) => {
        const pointer = pointerFor(content);
        state.lfsObjects[pointer.oid] = content;
        state.files[branch][filePath] = pointer.text;
    };
    return state;
}

test('parseLfsPointer recognizes only pointer files', () => {
    const pointer = pointerFor('{"a":1}');
    assert.deepEqual(parseLfsPointer(pointer.text), { oid: pointer.oid, size: pointer.size });
    assert.deepEqual(parseLfsPointer(pointer.text.replaceAll('\n', '\r\n')), { oid: pointer.oid, size: pointer.size });
    assert.equal(parseLfsPointer('{"a":1}'), undefined);
    assert.equal(parseLfsPointer(`{"note": "${pointer.text.replaceAll('\n', ' ')}"}`), undefined);
    assert.equal(parseLfsPointer(pointer.text + 'x'.repeat(2000)), undefined);
});

test('downloadLfsObject rejects objects the server lacks or that fail verification', async t => {
    const state = await fixture(t);
    const pointer = pointerFor('{"a":1}');
    const lfsUrl = `${state.base}/lfs`;
    await assert.rejects(downloadLfsObject(lfsUrl, pointer), error => error.code === 404 && /does not exist/.test(error.message));
    state.lfsObjects[pointer.oid] = '{"a":2}';
    await assert.rejects(downloadLfsObject(lfsUrl, pointer), /sha256/);
    state.lfsObjects[pointer.oid] = '{"a":10}';
    await assert.rejects(downloadLfsObject(lfsUrl, pointer), /expected 7/);
    state.lfsObjects[pointer.oid] = '{"a":1}';
    assert.equal(await downloadLfsObject(lfsUrl, pointer), '{"a":1}');
});

test('picks the first existing branch and alerts for missing preferred ones', async t => {
    const state = await fixture(t, { branches: ['dev', 'main'] });
    state.files.main['data/a.json'] = '{"a":1}';
    assert.deepEqual(await state.client.getFile('data/a.json'), { a: 1 });
    assert.equal(state.client.branch, 'main');
    assert.deepEqual(state.alerts, [{ title: 'owner/repo repo branch not found', message: 'dev' }]);
});

test('concurrent requests resolve the branch once', async t => {
    const state = await fixture(t, { branches: ['dev', 'main'] });
    state.files.main['a.json'] = '1';
    state.files.main['b.json'] = '2';
    await Promise.all([state.client.getFile('a.json'), state.client.getFile('b.json')]);
    assert.equal(state.log.filter(l => l.includes('/branches/main')).length, 1);
    assert.equal(state.alerts.length, 1);
});

test('rejects when no listed branch exists', async t => {
    const state = await fixture(t, { branches: ['dev'] });
    await assert.rejects(state.client.getFile('a.json'), /Could not find a valid owner\/repo repo branch/);
});

test('cache hits need no network, not even to pick a branch', async t => {
    const state = await fixture(t);
    state.files.main['data/a.json'] = '{"a":1}';
    await state.client.getFile('data/a.json');
    const client = new GithubClient({ repo: 'owner/repo', apiUrl: 'http://127.0.0.1:1', rawUrl: 'http://127.0.0.1:1' });
    client.cachePath = state.client.cachePath;
    assert.deepEqual(await client.getFile('data/a.json'), { a: 1 });
    assert.equal(client.branch, undefined);
});

test('files with the same name in different folders get separate cache files', async t => {
    const state = await fixture(t);
    state.files.main['traders/1/assort.json'] = '{"trader":1}';
    state.files.main['traders/2/assort.json'] = '{"trader":2}';
    await state.client.getFile('traders/1/assort.json');
    await state.client.getFile('traders/2/assort.json');
    assert.deepEqual(await state.client.getFile('traders/1/assort.json'), { trader: 1 });
    assert.deepEqual(await state.client.getFile('traders/2/assort.json'), { trader: 2 });
});

test('LFS pointers are replaced with their objects, and unchanged pointers are not downloaded again', async t => {
    const state = await fixture(t);
    state.addLfsFile('main', 'big.json', '{"big":true}');
    assert.deepEqual(await state.client.getFile('big.json', { refresh: true }), { big: true });
    assert.deepEqual(JSON.parse(fs.readFileSync(state.client.cachePath('big.json'))), { big: true });
    state.log.length = 0;
    assert.deepEqual(await state.client.getFile('big.json', { refresh: true }), { big: true });
    assert.deepEqual(state.log, ['GET /owner/repo/raw/refs/heads/main/big.json']);
});

test('without lfsUrl, pointer files are not resolved', async t => {
    const state = await fixture(t, { lfsUrl: undefined });
    state.addLfsFile('main', 'big.json', '{"big":true}');
    await assert.rejects(state.client.getFile('big.json', { retryLimit: 0 }), SyntaxError);
});

test('a 404 picks the branch again and retries once if it changed', async t => {
    const state = await fixture(t, { branches: ['dev', 'main'] });
    state.branches = ['dev', 'main'];
    state.files.dev = { 'a.json': '"dev"' };
    assert.equal(await state.client.getFile('a.json'), 'dev');
    // dev is deleted; the file only exists on main
    state.branches = ['main'];
    state.files.main['b.json'] = '"main"';
    assert.equal(await state.client.getFile('b.json'), 'main');
    assert.equal(state.client.branch, 'main');
});

test('a 404 on an unchanged branch is passed on with its status code', async t => {
    const state = await fixture(t);
    await assert.rejects(state.client.getFile('missing.json'), error => error.code === 404);
    assert.equal(state.log.filter(l => l.includes('/raw/')).length, 1);
});

test('folder listings use the API with the resolved branch as ref', async t => {
    const state = await fixture(t, { branches: ['dev', 'main'] });
    state.files.main['bots/types/usec.json'] = '{}';
    state.files.main['bots/types/bear.json'] = '{}';
    const listing = await state.client.getFolderContents('/bots/types', { refresh: true });
    assert.deepEqual(listing.map(f => f.name).sort(), ['bear.json', 'usec.json']);
    assert.ok(state.log.includes('GET /repos/owner/repo/contents/bots/types?ref=main'));
    assert.ok(fs.existsSync(state.client.cachePath('api_contents_bots_types.json')));
});

test('GH_API_TOKEN is sent to GitHub but not to the LFS server', async t => {
    const previous = process.env.GH_API_TOKEN;
    process.env.GH_API_TOKEN = 'secret';
    t.after(() => {
        if (previous === undefined) {
            delete process.env.GH_API_TOKEN;
        } else {
            process.env.GH_API_TOKEN = previous;
        }
    });
    const state = await fixture(t);
    const fetchSpy = t.mock.method(globalThis, 'fetch');
    state.addLfsFile('main', 'big.json', '{"big":true}');
    await state.client.getFile('big.json');
    const auth = fetchSpy.mock.calls.map(call => {
        const headers = new Headers(call.arguments[1]?.headers);
        return [new URL(call.arguments[0]).pathname, headers.get('authorization')];
    });
    assert.deepEqual(auth, [
        ['/repos/owner/repo/branches/main', 'Bearer secret'],
        ['/owner/repo/raw/refs/heads/main/big.json', 'Bearer secret'],
        ['/lfs/objects/batch', null],
        [`/lfs/download/${pointerFor('{"big":true}').oid}`, null],
    ]);
});

test('branchRetry: false skips the branch check on a 404', async t => {
    const state = await fixture(t);
    state.files.main['a.json'] = '1';
    await state.client.getFile('a.json');
    state.log.length = 0;
    await assert.rejects(state.client.getFile('missing.json', { branchRetry: false }), error => error.code === 404);
    assert.deepEqual(state.log, ['GET /owner/repo/raw/refs/heads/main/missing.json']);
});

test('getBinary returns file bytes, resolving LFS pointers', async t => {
    const state = await fixture(t);
    const png = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x00, 0xff, 0xfe, 0x10]);
    state.files.main['images/plain.png'] = png;
    state.addLfsFile('main', 'images/lfs.png', png);
    assert.deepEqual(await state.client.getBinary('images/plain.png'), png);
    assert.deepEqual(await state.client.getBinary('images/lfs.png'), png);
    await assert.rejects(state.client.getBinary('images/missing.png', { branchRetry: false }), error => error.code === 404);
});

test('getBinary retries on a new branch after a 404', async t => {
    const state = await fixture(t, { branches: ['dev', 'main'] });
    state.branches = ['dev', 'main'];
    state.files.dev = { 'a.json': '1' };
    await state.client.getFile('a.json');
    state.branches = ['main'];
    state.files.main['img.png'] = Buffer.from([1, 2, 3]);
    assert.deepEqual(await state.client.getBinary('img.png'), Buffer.from([1, 2, 3]));
});
