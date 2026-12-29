import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';

import QuestOverrideReport from '../modules/quest-override-report.mjs';

// All quests in this file are made up.
const logger = () => {
    const messages = [];
    return { messages, log: message => messages.push(message), warn: message => messages.push(`warn: ${message}`) };
};

const quest = (values = {}) => ({
    id: 'quest',
    minPlayerLevel: 10,
    experience: 500,
    taskRequirements: [{ task: 'first', name: 'First', status: ['complete'] }],
    objectives: [{ id: 'objective', count: 3, map_ids: ['a', 'b'] }],
    failConditions: [],
    startRewards: { items: [], traderStanding: [], offerUnlock: [], skillLevelReward: [], traderUnlock: [] },
    finishRewards: {
        items: [{ item: 'ammo', item_name: 'Ammo', count: 60 }],
        traderStanding: [],
        offerUnlock: [{ id: 'offer', trader_id: 'trader', level: 2, item: 'gun', contains: [], attributes: [] }],
        skillLevelReward: [{ name: 'Strength', level: 1 }],
        traderUnlock: [],
    },
    ...values,
});

const raw = { _id: 'quest', conditions: { AvailableForFinish: [{ id: 'objective', conditionType: 'HandoverItem', target: ['secret'] }], Fail: [] } };

const create = ({ changed = {}, gameMode = {}, missing = {} }) => new QuestOverrideReport({ changed, gameMode, missing, logger: logger() });

const addMode = (report, mode, quests = [quest()], { locales = {}, rawQuests } = {}) => {
    report.startMode(mode);
    for (const q of quests) {
        report.addQuest({ quest: q, raw, locales, traders: [{ _id: 'trader' }] });
    }
    report.finishMode(rawQuests ?? Object.fromEntries(quests.map(q => [q.id, raw])));
};

const rowsOf = (report, questId = 'quest') => Object.fromEntries(report.build().quests[questId].overrides.map(row => [row.path, row]));

const compare = (change, options) => {
    const report = create({ changed: { quest: { name: 'Quest', ...change } } });
    addMode(report, 'regular', options?.quests, options);
    return Object.fromEntries(Object.entries(rowsOf(report)).map(([key, row]) => [key, row.modes.regular]));
};

test('properties are listed with the source value and the override', () => {
    const rows = compare({
        propertiesChanged: {
            minPlayerLevel: 10,
            experience: 900,
            failConditions: [{ id: 'fail' }],
            taskRequirements: [{ task: 'first', name: 'Another display name', status: ['complete'] }],
            keepAllTaskRequirements: true,
        },
    });
    assert.deepEqual(rows['propertiesChanged.minPlayerLevel'], { result: 'same', source: 10, override: 10, reason: undefined });
    assert.deepEqual(rows['propertiesChanged.experience'], { result: 'different', source: 500, override: 900, reason: undefined });
    assert.deepEqual(rows['propertiesChanged.failConditions'], { result: 'different', source: [], override: [{ id: 'fail' }], reason: undefined });
    assert.equal(rows['propertiesChanged.taskRequirements'].result, 'same');
    assert.equal(rows['propertiesChanged.keepAllTaskRequirements'].result, 'unknown');
});

test('zero, false and an empty list are compared as real values', () => {
    const rows = compare(
        { propertiesChanged: { minPlayerLevel: 0, restartable: false, failConditions: [] } },
        { quests: [quest({ restartable: true, failConditions: [{ id: 'fail' }] })] },
    );
    assert.equal(rows['propertiesChanged.minPlayerLevel'].result, 'different');
    assert.equal(rows['propertiesChanged.minPlayerLevel'].override, 0);
    assert.equal(rows['propertiesChanged.restartable'].override, false);
    assert.equal(rows['propertiesChanged.restartable'].result, 'different');
    assert.equal(rows['propertiesChanged.failConditions'].result, 'different');
});

test('added and removed task requirements', () => {
    const rows = compare({
        taskRequirementsAdded: [
            { task: 'first', name: 'First', status: ['complete'] },
            { task: 'second', name: 'Second', status: ['complete'] },
        ],
        taskRequirementsRemoved: [{ id: 'first' }, { id: 'gone' }],
    });
    assert.equal(rows['taskRequirementsAdded.first'].result, 'same');
    assert.equal(rows['taskRequirementsAdded.second'].result, 'missing');
    assert.equal(rows['taskRequirementsRemoved.first'].result, 'different');
    assert.equal(rows['taskRequirementsRemoved.gone'].result, 'same');

    const status = compare({ taskRequirementsAdded: [{ task: 'first', status: ['failed'] }] });
    assert.equal(status['taskRequirementsAdded.first'].result, 'unused');
    assert.deepEqual(status['taskRequirementsAdded.first'].source.status, ['complete']);
});

test('objective changes', () => {
    const rows = compare({
        objectivesRemoved: ['objective', 'gone'],
        objectiveIdsChanged: { objective: 'renamed', old: 'objective', gone: 'other' },
        objectivesChanged: { objective: { count: 5 }, gone: { count: 1 }, added: { count: 2 } },
        objectivePropertiesChanged: { objective: { map_ids: ['b', 'a'], zoneNames: ['zone'], count: 6 } },
        objectivesAdded: [{ id: 'added', count: 1 }, { id: 'objective', count: 9 }],
    });
    assert.deepEqual(rows['objectivesRemoved.objective'].source, { id: 'objective', conditionType: 'HandoverItem' });
    assert.equal(rows['objectivesRemoved.objective'].result, 'different');
    assert.equal(rows['objectivesRemoved.gone'].result, 'same');
    assert.equal(rows['objectiveIdsChanged.objective'].result, 'different');
    assert.equal(rows['objectiveIdsChanged.old'].result, 'same');
    assert.equal(rows['objectiveIdsChanged.gone'].result, 'unused');
    assert.equal(rows['objectivesChanged.objective.count'].source, 3);
    assert.equal(rows['objectivesChanged.gone.count'].result, 'unused');
    assert.equal(rows['objectivesChanged.added.count'].result, 'unknown');
    assert.equal(rows['objectivePropertiesChanged.objective.map_ids'].result, 'same');
    assert.equal(rows['objectivePropertiesChanged.objective.zoneNames'].result, 'missing');
    // objectivesChanged already replaced this field, so the source is not what this one changes
    assert.equal(rows['objectivePropertiesChanged.objective.count'].result, 'unknown');
    assert.equal(rows['objectivesAdded.added'].result, 'missing');
    assert.equal(rows['objectivesAdded.objective'].result, 'unused');
});

test('reward changes', () => {
    const rows = compare({
        finishRewardsAdded: {
            offerUnlock: [
                { id: 'offer', trader_id: 'trader', level: 2, item: 'gun' },
                { id: 'offer', trader_id: 'trader', level: 3, item: 'gun' },
                { id: 'new', trader_id: 'trader', level: 1, item: 'hat' },
                { id: 'new', trader_id: 'elsewhere', level: 1, item: 'hat' },
            ],
        },
        finishRewardsChanged: { skillLevelReward: [{ name: 'Strength', level: 2 }], items: { ammo: { count: 60 }, gone: { count: 1 } } },
        startRewardsChanged: { traderStanding: [{ trader_id: 'trader', standing: 0.1 }] },
    });
    assert.deepEqual(
        [0, 1, 2, 3].map(index => rows[`finishRewardsAdded.offerUnlock.${index}`].result),
        ['same', 'different', 'missing', 'unused'],
    );
    assert.equal(rows['finishRewardsChanged.skillLevelReward'].result, 'different');
    assert.equal(rows['finishRewardsChanged.items.ammo.count'].result, 'same');
    assert.equal(rows['finishRewardsChanged.items.gone.count'].result, 'unused');
    assert.equal(rows['startRewardsChanged.traderStanding'].result, 'different');
});

test('texts are compared per language', () => {
    const rows = compare(
        { translationKeys: ['key'], locale: { en: { key: 'Text' }, de: { key: 'Neu' }, fr: { key: 'Texte' } } },
        { locales: { en: { key: 'Text ' }, de: { key: 'Alt' }, fr: {} } },
    );
    assert.equal(rows['locale.en.key'].result, 'same');
    assert.equal(rows['locale.de.key'].source, 'Alt');
    assert.equal(rows['locale.de.key'].result, 'different');
    assert.equal(rows['locale.fr.key'].result, 'missing');
    assert.equal(rows['translationKeys.key'].result, 'unknown');
});

test('each mode keeps its own source and result', () => {
    const report = create({
        changed: { quest: { name: 'Quest', propertiesChanged: { minPlayerLevel: 10 }, taskRequirementsRemoved: [{ id: 'gone' }] } },
        gameMode: { quest: { regular: { propertiesChanged: { experience: 500 } } }, other: { regular: { propertiesChanged: { experience: 1 } } } },
    });
    addMode(report, 'regular', [quest(), quest({ id: 'other' })]);
    addMode(report, 'pve', [quest({ minPlayerLevel: 8 })]);
    addMode(report, 'pvp-season', []);
    const rows = rowsOf(report);
    const level = rows['propertiesChanged.minPlayerLevel'];
    // the regular entry replaces the whole section
    assert.equal(level.modes.regular.result, 'unused');
    assert.equal(level.modes.pve.source, 8);
    assert.equal(level.modes.pve.result, 'different');
    assert.equal(level.modes['pvp-season'].result, 'absent');
    assert.equal(level.stale, false);
    assert.deepEqual(Object.keys(rows['propertiesChanged.experience'].modes), ['regular']);
    assert.equal(rows['propertiesChanged.experience'].file, 'changed_quests_game_mode.json');
    assert.equal(rows['propertiesChanged.experience'].stale, false);
    assert.equal(rows['taskRequirementsRemoved.gone'].stale, true);
    assert.equal(rowsOf(report, 'other')['propertiesChanged.experience'].modes.regular.result, 'unused');
});

test('an override is not called stale just because its quest is absent everywhere', () => {
    const report = create({ changed: { event: { name: 'Event', propertiesChanged: { experience: 1 } } } });
    addMode(report, 'regular');
    addMode(report, 'pve');
    assert.equal(rowsOf(report, 'event')['propertiesChanged.experience'].stale, false);
    assert.equal(report.build().summary.stale, 0);
});

test('missing quests show whether the fallback is used', () => {
    const report = create({
        missing: { _comment: 'text', quest: { name: 'Quest' }, gone: { name: 'Gone' }, pve: { name: 'PvE', gameMode: ['pve'] }, skipped: { name: 'Skipped' } },
    });
    addMode(report, 'regular', [quest()], { rawQuests: { quest: raw, skipped: raw } });
    const result = id => rowsOf(report, id)['whole quest'].modes.regular.result;
    assert.equal(result('quest'), 'unused');
    assert.equal(result('gone'), 'missing');
    assert.equal(result('pve'), 'unused');
    assert.equal(result('skipped'), 'different');
    assert.equal(report.build().quests._comment, undefined);
});

test('the report neither changes its input nor follows later changes', () => {
    const changed = { quest: { propertiesChanged: { taskRequirements: [{ task: 'first', status: ['complete'] }] } } };
    const source = quest();
    const before = structuredClone({ changed, source });
    const report = create({ changed });
    addMode(report, 'regular', [source]);
    assert.deepEqual({ changed, source }, before);

    source.taskRequirements[0].status.push('failed');
    changed.quest.propertiesChanged.taskRequirements.push({ task: 'later' });
    const { regular } = rowsOf(report)['propertiesChanged.taskRequirements'].modes;
    assert.deepEqual(regular.source, [{ task: 'first', name: 'First', status: ['complete'] }]);
    assert.equal(regular.override.length, 1);
});

test('links and other source fields stay out of the report', () => {
    const report = create({ changed: { quest: { wikiLink: 'x', propertiesChanged: { image: 'https://example.com/override.png', experience: 1 } } } });
    addMode(report, 'regular', [quest({ image: 'https://example.com/source.png', private: 'secret' })]);
    assert.equal(rowsOf(report)['propertiesChanged.image'].stale, false);
    const text = JSON.stringify(report.build());
    assert.doesNotMatch(text, /https?:/);
    assert.doesNotMatch(text, /secret|ammo|objective/);
});

test('a failed comparison is marked and never stops the job', async () => {
    const report = create({ changed: { quest: { propertiesChanged: { experience: 500 }, objectivesRemoved: ['a'], somethingNew: 1 } } });
    report.startMode('regular');
    report.addQuest({ quest: quest(), raw: {}, locales: {}, traders: [] });
    report.addQuest({});
    report.finishMode({});
    const rows = rowsOf(report);
    assert.equal(rows['objectivesRemoved.a'].modes.regular.result, 'unknown');
    assert.equal(rows.somethingNew.modes.regular.result, 'unknown');
    assert.equal(rows['propertiesChanged.experience'].modes.regular.result, 'same');
    assert.match(report.logger.messages[0], /^warn: /);
});

test('the report is written to the folder, and a write error is only logged', async (t) => {
    const folder = await fs.mkdtemp(path.join(os.tmpdir(), 'override-report-'));
    t.after(() => fs.rm(folder, { recursive: true }));
    const report = create({ changed: { quest: { propertiesChanged: { experience: 500 } } } });
    addMode(report, 'regular');
    report.usedCachedSource();
    await report.write(folder);
    assert.deepEqual(await fs.readdir(folder), ['private']);
    const file = path.join(folder, 'private', 'quest_override_report.json');
    if (process.platform !== 'win32') assert.equal((await fs.stat(file)).mode & 0o077, 0);
    const written = JSON.parse(await fs.readFile(file, 'utf8'));
    assert.deepEqual(written.summary, { total: 1, stale: 1, modes: { regular: { cachedSource: true, results: { same: 1 } } } });

    await report.write(file);
    assert.match(report.logger.messages.at(-1), /^warn: .*could not be written/);
});

test('missing fields differ from empty lists and null, and list order matters for rewards', () => {
    const rows = compare({ propertiesChanged: { a: [], b: null, rewards: [1, 2] } }, { quests: [quest({ rewards: [2, 1] })] });
    assert.equal(rows['propertiesChanged.a'].result, 'missing');
    assert.equal(rows['propertiesChanged.b'].result, 'missing');
    assert.equal(rows['propertiesChanged.rewards'].result, 'different');
});

test('a mode override can mask a different base value even when it matches the source', () => {
    const report = create({
        changed: { quest: { propertiesChanged: { experience: 900 } } },
        gameMode: { quest: { regular: { propertiesChanged: { experience: 500 } } } },
    });
    addMode(report, 'regular');
    const row = report.build().quests.quest.overrides.find(row => row.file === 'changed_quests_game_mode.json');
    assert.equal(row.stale, false);
});

test('later changes to added requirements and rewards are not called stale', () => {
    const rows = compare({
        taskRequirementsAdded: [{ task: 'new' }],
        taskRequirementsRemoved: [{ id: 'new' }],
        finishRewardsAdded: { items: [{ item: 'new', count: 1 }] },
        finishRewardsChanged: { items: { new: { count: 2 } } },
    });
    assert.equal(rows['taskRequirementsRemoved.new'].result, 'unknown');
    assert.equal(rows['finishRewardsChanged.items.new.count'].result, 'unknown');
});

test('reward comparisons apply job defaults and preserve contained item slots', () => {
    const ammo = { item: 'ammo', count: 60 };
    const offer = { id: 'offer', trader_id: 'trader', item: 'gun' };
    const source = quest({ finishRewards: {
        items: [{ ...ammo, contains: [], attributes: [] }],
        offerUnlock: [{ ...offer, contains: [{ item: 'scope', slot: 'top' }], attributes: [] }],
    } });
    const rows = compare({ finishRewardsAdded: { items: [ammo], offerUnlock: [
        { ...offer, contains: [{ item: 'scope', slot: 'side' }], attributes: [] },
    ] } }, { quests: [source] });
    assert.equal(rows['finishRewardsAdded.offerUnlock.0'].result, 'different');
    assert.equal(rows['finishRewardsAdded.items.0'].result, 'same');
    const replacement = compare({ finishRewardsChanged: { offerUnlock: [
        { ...offer, contains: [{ item: 'scope', slot: 'top' }] },
    ] } }, { quests: [source] });
    assert.equal(replacement['finishRewardsChanged.offerUnlock'].result, 'same');
});
