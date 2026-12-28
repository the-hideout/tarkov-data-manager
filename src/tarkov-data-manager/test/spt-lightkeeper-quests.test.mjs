import assert from 'node:assert/strict';
import fs from 'node:fs';
import test from 'node:test';

import spt from '../modules/tarkov-data-spt.mjs';

const revision = 'e29211caea9e0fca37bba4c7ae0faf9b56fb35a0';
const accessIds = [
    '6a880acc9216d0f5aa078305', '6a880f5d9438980c42076efe', '6a88270efbd24b6243010e6d', '6a8814d20d25ca7b2908e13e',
    '6a884d69d35a46046d0e808a', '6a8819620d25ca7b2908e14d', '6a881bcf20dba6e9d70597a3', '6a8820cb1f2b560baf0408a1',
    '6a8852bc184783d23e047902', '6a88255e8636c03a2d09ba37', '625d700cc48e6c62a440fab5',
];

test('access quests come from the pinned revision and its own cache file, downloaded once', async t => {
    const source = Object.fromEntries([...accessIds, 'unrelated'].map(id => [id, {
        _id: id,
        localization: { en: { [`${id} name`]: 'Example' } },
        conditions: { AvailableForFinish: [{ id: 'objective' }] },
    }]));
    // Keep the test away from the network and the developer's cache folder.
    t.mock.method(fs, 'mkdirSync', () => {});
    t.mock.method(fs, 'readFileSync', () => {
        throw Object.assign(new Error('no cache'), { code: 'ENOENT' });
    });
    const write = t.mock.method(fs, 'writeFileSync', () => {});
    const fetch = t.mock.method(globalThis, 'fetch', async () => ({
        ok: true, status: 200, text: async () => JSON.stringify(source),
    }));

    const quests = await spt.lightkeeperQuests();
    assert.deepEqual(new Set(Object.keys(quests)), new Set(accessIds));
    await spt.lightkeeperQuests();

    assert.equal(fetch.mock.callCount(), 1);
    assert.ok(fetch.mock.calls[0].arguments[0].includes(`/raw/${revision}/`));
    assert.deepEqual(write.mock.calls.map(call => call.arguments[0].endsWith(`quests-${revision}.json`)), [true]);
});
