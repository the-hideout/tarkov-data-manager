import assert from 'node:assert/strict';
import test from 'node:test';

import { correctLightkeeperPrerequisite, lightkeeperRequirements, selectLightkeeperTemplates, withLightkeeperAccess } from '../modules/lightkeeper.mjs';

const trust = '6a880acc9216d0f5aa078305';
const dangerous = '6a8819620d25ca7b2908e14d';
const bite = '6a881bcf20dba6e9d70597a3';
const otherSide = '6a88255e8636c03a2d09ba37';
const acquainted = '625d700cc48e6c62a440fab5';
const retired = '625d7005a4eb80027c4f2e09';
const buyout = '626148251ed3bb5bcc5bd9ed';

const access = [
    trust, '6a880f5d9438980c42076efe', '6a88270efbd24b6243010e6d', '6a8814d20d25ca7b2908e13e',
    '6a884d69d35a46046d0e808a', dangerous, bite, '6a8820cb1f2b560baf0408a1',
    '6a8852bc184783d23e047902', otherSide, acquainted,
];

function templates() {
    return Object.fromEntries([...access, retired, buyout].map(id => [id, {
        _id: id,
        localization: { en: { [`${id} name`]: 'Example' }, ge: { text: 'Beispiel' } },
        conditions: { AvailableForStart: [], AvailableForFinish: [{ id: 'objective' }] },
    }]));
}

test('only missing access quests are copied, independently for each mode', async () => {
    const cache = selectLightkeeperTemplates(templates());
    const native = { [trust]: { _id: trust, notDisplayedQuest: true }, unrelated: { _id: 'unrelated' } };
    const first = await withLightkeeperAccess(native, () => cache);
    assert.deepEqual(new Set(Object.keys(first)), new Set([...access, 'unrelated']));
    assert.equal(first[trust], native[trust]);
    assert.equal(first.unrelated, native.unrelated);
    assert.equal(first[bite].localization.de.text, 'Beispiel');
    first[bite].conditions.AvailableForFinish.pop();
    const second = await withLightkeeperAccess(native, () => cache);
    assert.equal(second[bite].conditions.AvailableForFinish.length, 1);
    assert.equal(native[bite], undefined);
});

test('complete native data needs no SPT download', async () => {
    const native = templates();
    const result = await withLightkeeperAccess(native, () => assert.fail('unexpected SPT request'));
    assert.deepEqual(result, native);
});

test('Getting Acquainted replaces Knock-Knock once without changing other quests', () => {
    const locales = { en: { [`${otherSide} name`]: 'The Other Side' } };
    const old = { task: retired, status: ['complete'] };
    const replacement = { task: otherSide, status: ['complete'], name: 'The Other Side' };
    const task = { id: acquainted, taskRequirements: [old] };
    correctLightkeeperPrerequisite(task, locales);
    assert.deepEqual(task.taskRequirements, [replacement]);
    const existing = { ...replacement, status: ['active'] };
    task.taskRequirements = [existing, old];
    correctLightkeeperPrerequisite(task, locales);
    assert.deepEqual(task.taskRequirements, [existing]);
    const recovery = { id: buyout, taskRequirements: [old] };
    correctLightkeeperPrerequisite(recovery, locales);
    assert.deepEqual(recovery.taskRequirements, [old]);
});

test('invalid source data cannot turn into a partial access-only dataset', async () => {
    await assert.rejects(withLightkeeperAccess({}, templates), /invalid native quest index/);
    const data = templates();
    delete data[bite];
    assert.throws(() => selectLightkeeperTemplates(data), /Invalid SPT Lightkeeper template: 6a881bcf/);
});

test('Getting Acquainted includes the required hand-in cycle, excluding alternatives and recovery', () => {
    const tasks = [...access, retired, buyout].map(id => ({ id, taskRequirements: [], objectives: [] }));
    const byId = id => tasks.find(task => task.id === id);
    const path = access.filter(id => id !== bite);
    for (const [i, id] of path.entries()) {
        if (i) byId(id).taskRequirements.push({ task: path[i - 1], status: ['complete'] });
    }
    byId(bite).taskRequirements.push({ task: dangerous, status: ['active'] });
    byId(dangerous).objectives.push(
        { type: 'taskStatus', task: bite, status: ['complete'], optional: false },
        { type: 'taskStatus', task: retired, status: ['complete'], optional: true },
        { type: 'taskStatus', task: buyout, status: ['complete', 'failed'] },
    );
    byId(buyout).taskRequirements.push({ task: acquainted, status: ['complete', 'failed'] });
    assert.deepEqual(lightkeeperRequirements(tasks), new Set(access));
    assert.equal(lightkeeperRequirements(tasks.filter(task => task.id !== acquainted)).size, 0);
});
