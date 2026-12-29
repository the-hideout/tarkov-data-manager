import assert from 'node:assert/strict';
import fs from 'node:fs';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';

import ApiClient from '../modules/api-client.mjs';

async function fixture(t) {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'api-client-'));
    const state = { version: 'A', requests: [] };
    const server = http.createServer((req, res) => {
        const tag = JSON.stringify(state.version);
        const sent = req.headers['if-none-match'];
        state.requests.push(sent);
        if (sent === tag) {
            state.onMatch?.();
            res.writeHead(304, { etag: tag }).end();
            return;
        }
        const body = JSON.stringify({ version: state.version });
        res.setHeader('content-type', 'application/json');
        if (!state.omitTag) res.setHeader('etag', tag);
        if (state.interrupt) {
            state.interrupt = false;
            res.setHeader('content-length', Buffer.byteLength(body));
            res.write('{');
            setTimeout(() => res.destroy(), 50);
            return;
        }
        res.end(state.invalid ? '{' : body);
    });
    t.after(() => {
        server.close();
        fs.rmSync(dir, { recursive: true, force: true });
    });
    await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
    const client = new ApiClient({ urlBase: `http://127.0.0.1:${server.address().port}` });
    client.cachePath = (name = '') => path.join(dir, name);
    state.file = client.cachePath('tasks.json');
    state.client = client;
    state.get = (options = {}) => client.get({
        cachedName: 'tasks.json', refresh: true, retryLimit: 0, ...options,
    });
    await state.get();
    return state;
}

test('failed JSON parsing keeps the previous validator for the next refresh', async t => {
    const state = await fixture(t);
    state.version = 'B';
    state.invalid = true;
    await assert.rejects(state.get(), SyntaxError);
    state.invalid = false;
    assert.deepEqual(await state.get(), { version: 'B' });
    assert.deepEqual(state.requests, [undefined, '"A"', '"A"']);
});

test('a failed cache write cannot advance the validator', async t => {
    const state = await fixture(t);
    state.version = 'B';
    const write = t.mock.method(state.client, 'writeToCache', () => { throw new Error('disk full'); });
    await assert.rejects(state.get(), /disk full/);
    write.mock.restore();
    assert.deepEqual(await state.get(), { version: 'B' });
});

test('a 304 uses the matching body without rewriting the cache', async t => {
    const state = await fixture(t);
    const write = t.mock.method(state.client, 'writeToCache');
    assert.deepEqual(await state.get(), { version: 'A' });
    assert.deepEqual(state.requests, [undefined, '"A"']);
    assert.equal(write.mock.callCount(), 0);
});

test('replaced bodies and different URLs cannot reuse the previous validator', async t => {
    const state = await fixture(t);
    fs.writeFileSync(state.file, '{"version":"old"}');
    assert.deepEqual(await state.get(), { version: 'A' });
    await state.get({ pathname: '/other' });
    assert.deepEqual(state.requests, [undefined, undefined, undefined]);
});

test('an untagged response retires the previous validator', async t => {
    const state = await fixture(t);
    state.omitTag = true;
    state.version = 'B';
    await state.get();
    state.omitTag = false;
    state.version = 'A';
    assert.deepEqual(await state.get(), { version: 'A' });
});

test('an interrupted transfer retries with the last complete version', async t => {
    const state = await fixture(t);
    state.version = 'B';
    state.interrupt = true;
    assert.deepEqual(await state.get({ retryLimit: 1 }), { version: 'B' });
    assert.deepEqual(state.requests, [undefined, '"A"', '"A"']);
});

test('a 304 applies only to the body validated before the request', async t => {
    const state = await fixture(t);
    state.onMatch = () => fs.writeFileSync(state.file, '{"version":"other"}');
    assert.deepEqual(await state.get(), { version: 'A' });
    assert.deepEqual(JSON.parse(fs.readFileSync(state.file)), { version: 'other' });
});
