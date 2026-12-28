import fs from 'node:fs/promises';
import path from 'node:path';
import { isDeepStrictEqual } from 'node:util';

// Lists every manual quest override next to the value it replaces, so stale entries can be found
// before they are removed. It only reads quest data: nothing here changes what gets published.
// See docs/quest-override-report.md

const files = {
    changed: 'changed_quests.json',
    gameMode: 'changed_quests_game_mode.json',
    missing: 'missing_quests.json',
};

const results = {
    same: 'The source already has this value.',
    different: 'The source has another value, shown as source.',
    missing: 'The source has nothing here, so the value only comes from the override.',
    unused: 'The job did not use this override in this mode.',
    absent: 'The source does not have this quest in this mode, so there is nothing to compare. It may come back, for example with an event.',
    unknown: 'It cannot be compared. The reason says why.',
};

// fields that only document an entry
const metadata = ['name', 'note', 'comment'];

// properties that steer the job and never exist in the source
const instructions = ['keepAllTaskRequirements'];

// display text that repeats what an ID in the same object already says
const identifiers = ['id', 'task', 'item', 'trader_id', 'station_id'];
const labels = [
    'name', 'shortName', 'item_name', 'trader_name', 'station_name', 'quest_name', 'locationNames',
];

// Snapshot only the compared values. Redaction must not affect equality.
const clean = value => JSON.parse(JSON.stringify(value ?? null, (_, v) =>
    typeof v === 'string' && /https?:\/\//i.test(v) ? null : v));

// Only these lists are sets. Reward and objective order can be significant.
const canonical = (value, field) => {
    if (Array.isArray(value)) {
        const items = value.map(item => canonical(item));
        return ['status', 'map_ids'].includes(field) ? items.sort() : items;
    }
    if (value && typeof value === 'object') {
        const hasId = identifiers.some(key => Object.hasOwn(value, key));
        const keys = Object.keys(value).filter(key => !hasId || !labels.includes(key));
        return Object.fromEntries(keys.map(key => [key, canonical(value[key], key)]));
    }
    return value;
};

const isSame = (a, b, field) => isDeepStrictEqual(canonical(a, field), canonical(b, field));

const compareValue = (source, override, field) => {
    if (isSame(source, override, field)) {
        return { result: 'same', source };
    }
    return { result: source === undefined ? 'missing' : 'different', source };
};

const unused = (reason, source) => ({ result: 'unused', source, reason });
const unknown = (reason) => ({ result: 'unknown', reason });

const compareObjectiveProperty = ({ objectiveId, key, value }, { quest, change }) => {
    const objective = quest.objectives.find(o => o.id === objectiveId);
    if (objective) {
        return compareValue(objective[key], value, key);
    }
    if (change.objectivesAdded?.some(o => o.id === objectiveId)) {
        return unknown('This objective is added by another override.');
    }
    return unused('The source quest does not have this objective.');
};

// The job fills these fields on added rewards and replacement offers.
const rewardDefaults = reward => ({ ...reward, contains: reward.contains ?? [], attributes: reward.attributes ?? [] });

const compareRewards = (rewardsKey) => ({ type, itemId, key, value }, { quest }) => {
    if (!itemId) {
        return compareValue(quest[rewardsKey][type], type === 'offerUnlock' ? value.map(rewardDefaults) : value);
    }
    const reward = quest[rewardsKey].items.find(r => r.item === itemId);
    return reward ? compareValue(reward[key], value) : unused('The source quest does not give this item.');
};

// One comparison per kind of override. quest is the formatted quest before any change, raw is the source quest.
const comparisons = {
    propertiesChanged: ({ key, value }, { quest }) => {
        if (instructions.includes(key)) {
            return unknown('This is an instruction to the job, not source data.');
        }
        return compareValue(quest[key], value, key);
    },
    taskRequirementsAdded: ({ value }, { quest }) => {
        const source = quest.taskRequirements.find(req => req.task === value.task);
        if (source && !isSame(source, value)) {
            return unused('The source already requires this task, and the job keeps the source version.', source);
        }
        return compareValue(source, value);
    },
    taskRequirementsRemoved: ({ key }, { quest, change }) => {
        const source = quest.taskRequirements.find(req => req.task === key);
        if (!source && change.taskRequirementsAdded?.some(req => req.task === key)) {
            return unknown('Another override adds this requirement first.');
        }
        return source ? { result: 'different', source, reason: 'The source still has it.' } : { result: 'same', reason: 'The source does not have it either.' };
    },
    objectivesRemoved: ({ key }, { raw }) => {
        const source = [...raw.conditions.AvailableForFinish, ...raw.conditions.Fail ?? []].find(o => o.id === key);
        if (!source) {
            return { result: 'same', reason: 'The source does not have it either.' };
        }
        return { result: 'different', source: { id: source.id, conditionType: source.conditionType }, reason: 'The source still has it.' };
    },
    objectiveIdsChanged: ({ key, value }, { raw }) => {
        const ids = [...raw.conditions.AvailableForFinish, ...raw.conditions.Fail ?? []].map(o => o.id);
        if (ids.includes(key)) {
            return { result: 'different', source: key };
        }
        return ids.includes(value) ? { result: 'same', source: value } : unused('The source quest does not have this objective.');
    },
    objectivesChanged: compareObjectiveProperty,
    objectivePropertiesChanged: compareObjectiveProperty,
    objectivesAdded: ({ value }, { quest }) => {
        const source = quest.objectives.find(o => o.id === value.id);
        if (source && !isSame(source, value)) {
            return unused('The source already has this objective, and the job keeps the source version.', source);
        }
        return compareValue(source, value);
    },
    finishRewardsAdded: ({ type, value }, { quest, traders }) => {
        if (type === 'offerUnlock' && !traders.some(t => t._id === value.trader_id)) {
            return unused('This trader is not available in this mode.');
        }
        const rewards = quest.finishRewards[type] ?? [];
        const added = rewardDefaults(value);
        const equal = rewards.find(r => isSame(r, added));
        if (equal) {
            return { result: 'same', source: equal, reason: 'The source already gives it, so it is published twice.' };
        }
        const similar = rewards.find(r => rewardId(r) === rewardId(value));
        return similar ? { result: 'different', source: similar, reason: 'Both versions are published.' } : { result: 'missing' };
    },
    finishRewardsChanged: compareRewards('finishRewards'),
    startRewardsChanged: compareRewards('startRewards'),
    translationKeys: () => unknown('This publishes an existing text and has no value of its own.'),
    locale: ({ langCode, key, value }, { locales }) => compareValue(locales[langCode]?.[key]?.trim(), value),
};

const rewardId = (reward) => reward.id ?? reward.item ?? reward.trader_id ?? reward.station_id ?? reward.name ?? reward;

// Flag candidates for manual review only.
const isStale = (modes) => {
    const found = Object.values(modes).map(({ result }) => result).filter(result => result !== 'absent');
    return found.length > 0 && found.every(result => result === 'same' || result === 'unused');
};

// Splits an entry into the smallest pieces that can be removed separately
const listOverrides = (change) => {
    const overrides = [];
    const add = (kind, keys, override) => overrides.push({ kind, path: [kind, ...keys].join('.'), ...override });
    for (const kind in change) {
        const content = change[kind];
        if (metadata.includes(kind)) {
            continue;
        }
        if (kind === 'propertiesChanged' || kind === 'objectiveIdsChanged') {
            for (const key in content) {
                add(kind, [key], { key, value: content[key] });
            }
        } else if (kind === 'objectivesChanged' || kind === 'objectivePropertiesChanged') {
            for (const objectiveId in content) {
                for (const key in content[objectiveId]) {
                    add(kind, [objectiveId, key], { objectiveId, key, value: content[objectiveId][key] });
                }
            }
        } else if (kind === 'taskRequirementsAdded') {
            content.forEach(value => add(kind, [value.task], { value }));
        } else if (kind === 'objectivesAdded') {
            content.forEach(value => add(kind, [value.id], { value }));
        } else if (kind === 'taskRequirementsRemoved') {
            content.forEach(value => add(kind, [value.id], { key: value.id }));
        } else if (kind === 'objectivesRemoved' || kind === 'translationKeys') {
            content.forEach(key => add(kind, [key], { key }));
        } else if (kind === 'finishRewardsAdded') {
            for (const type in content) {
                content[type].forEach((value, index) => add(kind, [type, index], { type, value }));
            }
        } else if (kind === 'finishRewardsChanged' || kind === 'startRewardsChanged') {
            for (const type in content) {
                if (type !== 'items') {
                    add(kind, [type], { type, value: content[type] });
                    continue;
                }
                for (const itemId in content.items) {
                    for (const key in content.items[itemId]) {
                        add(kind, [type, itemId, key], { type, itemId, key, value: content.items[itemId][key] });
                    }
                }
            }
        } else if (kind === 'locale') {
            for (const langCode in content) {
                for (const key in content[langCode]) {
                    add(kind, [langCode, key], { langCode, key, value: content[langCode][key] });
                }
            }
        } else {
            add(kind, [], { value: content });
        }
    }
    return overrides;
};

// A second override of the same field works on the first one's result, not on the source
const isStacked = ({ kind, type, objectiveId, key }, change) => {
    const field = {
        taskRequirementsAdded: 'taskRequirements',
        taskRequirementsRemoved: 'taskRequirements',
        objectivesChanged: 'objectives',
        objectivePropertiesChanged: 'objectives',
        objectivesAdded: 'objectives',
        finishRewardsAdded: 'finishRewards',
        finishRewardsChanged: 'finishRewards',
        startRewardsChanged: 'startRewards',
    }[kind];
    return !!(change.propertiesChanged && field in change.propertiesChanged) ||
        (kind === 'finishRewardsChanged' && type in (change.finishRewardsAdded ?? {})) ||
        (kind === 'objectivePropertiesChanged' && key in (change.objectivesChanged?.[objectiveId] ?? {}));
};

class QuestOverrideReport {
    constructor({ changed, gameMode, missing, logger }) {
        // the job edits the loaded overrides while it runs, so keep untouched copies
        this.overrides = structuredClone({ changed, gameMode, missing });
        this.logger = logger;
        this.modes = {};
        this.quests = Object.create(null);
    }

    // A problem in the report must never stop the quest job
    guard(action, callback) {
        try {
            return callback();
        } catch (error) {
            this.logger.warn(`Quest override report could not ${action}: ${error.message}`);
        }
    }

    startMode(mode) {
        this.mode = mode;
        this.modes[mode] = { cachedSource: false };
        this.seen = new Set();
        this.seenTasks = new Set();
    }

    usedCachedSource() {
        this.modes[this.mode].cachedSource = true;
    }

    // Call this for each source quest once it is formatted and before any override is applied to it
    addQuest({ quest, raw, locales, traders, isStory = false }) {
        this.guard(`compare quest ${quest?.id}`, () => {
            this.seen.add(quest.id);
            if (!isStory) {
                this.seenTasks.add(quest.id);
            }
            this.compareChanges(quest.id, (override, change) => {
                if (isStacked(override, change)) {
                    return unknown('Another override in this entry changes the same field first.');
                }
                return comparisons[override.kind](override, { quest, raw, locales, traders, change });
            });
        });
    }

    compareChanges(questId, compare) {
        const { changed, gameMode } = this.overrides;
        const base = changed[questId] ?? {};
        const modeChange = gameMode[questId]?.[this.mode] ?? {};
        const change = { ...base, ...modeChange };
        const add = (file, override, skipReason) => {
            let comparison;
            try {
                if (skipReason) {
                    comparison = unused(skipReason);
                } else if (file === files.gameMode && Object.hasOwn(base, override.kind)) {
                    comparison = unknown('Removing this mode section would restore the base override.');
                } else if (!Object.hasOwn(comparisons, override.kind)) {
                    comparison = unknown(`This report does not cover ${override.kind}.`);
                } else {
                    comparison = compare(override, change);
                }
            } catch (error) {
                comparison = unknown(`The comparison failed: ${error.message}`);
            }
            this.addResult(file, questId, override, comparison);
        };
        for (const override of listOverrides(base)) {
            add(files.changed, override, override.kind in modeChange && `${files.gameMode} replaces ${override.kind} in this mode.`);
        }
        for (const override of listOverrides(modeChange)) {
            add(files.gameMode, override, !changed[questId] && `The job ignores this because ${files.changed} has no entry for this quest.`);
        }
    }

    addResult(file, questId, override, { result, source, reason }) {
        const quest = this.quests[questId] ??= {
            name: this.overrides.changed[questId]?.name ?? this.overrides.missing[questId]?.name ?? this.overrides.gameMode[questId]?.name,
            overrides: {},
        };
        const row = quest.overrides[`${file} ${override.path}`] ??= { file, path: override.path, modes: {} };
        // an override can hold another value in each mode, so it is listed with the result
        row.modes[this.mode] = {
            result,
            source: clean(source),
            override: clean(override.value),
            reason,
        };
    }

    // Call this once all quests of a mode are processed. It covers the overrides whose quest never came up.
    finishMode(rawQuests) {
        this.guard(`finish ${this.mode}`, () => {
            const { changed, gameMode, missing } = this.overrides;
            for (const questId of new Set([...Object.keys(changed), ...Object.keys(gameMode)])) {
                if (this.seen.has(questId)) {
                    continue;
                }
                const comparison = rawQuests[questId] ? unused('The job skips this source quest in this mode.') : { result: 'absent' };
                this.compareChanges(questId, () => comparison);
            }
            for (const questId in missing) {
                if (questId.startsWith('_')) {
                    continue;
                }
                let comparison = { result: 'missing', reason: 'The source does not have this quest, so the fallback is used.' };
                if (missing[questId].gameMode && !missing[questId].gameMode.includes(this.mode)) {
                    comparison = unused('This fallback is not meant for this mode.');
                } else if (this.seenTasks.has(questId)) {
                    comparison = unused('The source has this quest, and the job uses that one.');
                } else if (rawQuests[questId]) {
                    comparison = { result: 'different', reason: 'The source has this quest, but the job skips it and uses the fallback.' };
                }
                this.addResult(files.missing, questId, { path: 'whole quest' }, comparison);
            }
        });
    }

    build() {
        const quests = Object.create(null);
        const modeSummary = {};
        for (const mode in this.modes) {
            modeSummary[mode] = { ...this.modes[mode], results: {} };
        }
        let total = 0;
        let stale = 0;
        for (const questId in this.quests) {
            const overrides = Object.values(this.quests[questId].overrides).map(({ file, path, modes }) => {
                const row = { file, path, stale: isStale(modes), modes };
                for (const [mode, { result }] of Object.entries(modes)) {
                    const counts = modeSummary[mode].results;
                    counts[result] = (counts[result] ?? 0) + 1;
                }
                total++;
                stale += row.stale ? 1 : 0;
                return row;
            });
            quests[questId] = { name: this.quests[questId].name, overrides };
        }
        return {
            generated: new Date(),
            about: {
                source: 'Quest data as the job received it for the mode, before any override. If several sources were merged, this is the merged value.',
                results,
                stale: 'The result is same or unused in every mode that has the quest, so review it for possible removal.',
            },
            summary: { total, stale, modes: modeSummary },
            quests,
        };
    }

    async write(folder) {
        try {
            const report = this.build();
            // The JSON page and scanner API serve top-level dump files.
            const directory = path.join(folder, 'private');
            await fs.mkdir(directory, { recursive: true, mode: 0o700 });
            await fs.writeFile(path.join(directory, 'quest_override_report.json'), JSON.stringify(report, null, 4), { mode: 0o600 });
            this.logger.log(`Quest override report: ${report.summary.stale} of ${report.summary.total} overrides look stale`);
        } catch (error) {
            this.logger.warn(`Quest override report could not be written: ${error.message}`);
        }
    }
}

export default QuestOverrideReport;
