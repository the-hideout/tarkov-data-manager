import assert from 'node:assert/strict';
import test from 'node:test';

import { assertQuestCoverage } from '../modules/quest-coverage.mjs';

const previous = { arena: { id: 'arena' }, fitness: { id: 'fitness' } };
const active = () => false;

test('allows reordered quests and additions within a mode', () => {
    assertQuestCoverage('regular', previous, [
        previous.fitness, { id: 'new' }, previous.arena,
    ], active);
});

test('replacing a published quest with a new ID cannot hide a loss', () => {
    assert.throws(() => assertQuestCoverage('pve', previous, [
        previous.arena, { id: 'new' },
    ], active), /pve\/tasks: 1 .*missing: fitness/);
});

test('retiring a quest does not authorize losing its dependents', () => {
    const retired = id => id === 'arena';
    assertQuestCoverage('regular', previous, [previous.fitness], retired);
    assert.throws(() => assertQuestCoverage('regular', previous, [{ id: 'new' }], retired),
        /regular\/tasks: 1 .*missing: fitness/);
});

test('missing and malformed published indexes cannot disable the check', () => {
    for (const index of [undefined, null, {}, [], [{ id: '0' }], { arena: previous.fitness }]) {
        assert.throws(() => assertQuestCoverage('pvp-season', index, [previous.arena], active),
            /pvp-season\/tasks: invalid published task index/);
    }
});

test('empty, invalid and duplicate candidates cannot overwrite the snapshot', () => {
    const retired = () => true;
    assert.throws(() => assertQuestCoverage('regular', previous, [], retired), /empty task list/);
    for (const invalid of [previous.arena, {}, null, { id: '' }]) {
        assert.throws(() => assertQuestCoverage('regular', previous, [previous.arena, invalid], retired),
            /invalid or duplicate task ID/);
    }
});
