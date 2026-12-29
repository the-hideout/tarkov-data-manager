import assert from 'node:assert/strict';
import test from 'node:test';

import { hasLightkeeperAccessChain } from '../modules/lightkeeper.mjs';
import tarkovData from '../modules/tarkov-data.mjs';
import spt from '../modules/tarkov-data-spt.mjs';
import tarkovDevData from '../modules/tarkov-data-tarkov-dev.mjs';

const accessIds = [
    '6a880acc9216d0f5aa078305', '6a880f5d9438980c42076efe', '6a88270efbd24b6243010e6d', '6a8814d20d25ca7b2908e13e',
    '6a884d69d35a46046d0e808a', '6a8819620d25ca7b2908e14d', '6a881bcf20dba6e9d70597a3', '6a8820cb1f2b560baf0408a1',
    '6a8852bc184783d23e047902', '6a88255e8636c03a2d09ba37', '625d700cc48e6c62a440fab5',
];
const questList = (ids, source) => Object.fromEntries(ids.map(id => [id, { _id: id, source, conditions: {} }]));
const nativeQuests = () => questList(['in both', 'native only'], 'native');
const templates = () => questList(accessIds, 'pinned');

const mockSources = (t, { native = nativeQuests(), general } = {}) => ({
    native: t.mock.method(tarkovDevData, 'quests', async () => native),
    // spt.quests() currently resolves to undefined, so the general PvE merge adds nothing.
    general: t.mock.method(spt, 'quests', async () => general),
    pinned: t.mock.method(spt, 'lightkeeperQuests', async () => templates()),
});

for (const gameMode of ['regular', 'pve']) {
    test(`${gameMode}: only the missing access quests are added`, async t => {
        const native = { ...nativeQuests(), ...questList([accessIds[0]], 'native') };
        mockSources(t, { native });
        const quests = await tarkovData.quests({ gameMode });
        assert.deepEqual(quests, { ...templates(), ...native });
    });
}

test('Seasonal is returned as its own source lists it, with no SPT request', async t => {
    const native = { ...nativeQuests(), ...questList([accessIds[0]], 'native') };
    const mocks = mockSources(t, { native, general: questList(['spt only'], 'spt') });
    assert.deepEqual(await tarkovData.quests({ gameMode: 'pvp-season' }), native);
    assert.equal(mocks.general.mock.callCount() + mocks.pinned.mock.callCount(), 0);
    assert.equal(hasLightkeeperAccessChain('pvp-season'), false);
});

test('Regular does not use the general SPT quests, also when no mode is given', async t => {
    const mocks = mockSources(t, { general: questList(['spt only'], 'spt') });
    for (const options of [{ gameMode: 'regular' }, { download: false }, undefined]) {
        assert.deepEqual(await tarkovData.quests(options), { ...nativeQuests(), ...templates() });
    }
    assert.equal(mocks.general.mock.callCount(), 0);
});

test('PvE keeps the general SPT merge and its precedence', async t => {
    const general = () => questList(['in both', 'spt only', accessIds[0]], 'spt');
    const mocks = mockSources(t, { general: general() });
    const options = { gameMode: 'pve', download: true };
    const quests = await tarkovData.quests(options);
    assert.deepEqual(quests, { ...templates(), ...nativeQuests(), ...general() });
    assert.deepEqual(mocks.general.mock.calls.map(call => call.arguments), [[options]]);
});

test('PvE still rejects when the general SPT source fails', async t => {
    const mocks = mockSources(t);
    mocks.general.mock.mockImplementation(async () => {
        throw new Error('unavailable');
    });
    await assert.rejects(tarkovData.quests({ gameMode: 'pve' }), /unavailable/);
});
