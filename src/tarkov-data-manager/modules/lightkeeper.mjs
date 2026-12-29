import getIsoLocale from './get-iso-locale.mjs';

const gettingAcquainted = '625d700cc48e6c62a440fab5';
const theOtherSide = '6a88255e8636c03a2d09ba37';
const knockKnock = '625d7005a4eb80027c4f2e09';

// Modes that use the reworked access chain. Seasonal is left out because there is
// no evidence for its current (1.4) quests. It keeps its own data and calculation.
const accessModes = ['regular', 'pve'];

export function hasLightkeeperAccessChain(gameMode) {
    return accessModes.includes(gameMode);
}

// Reviewed To the Light templates only. The order here does not define unlocks.
// https://github.com/the-hideout/tarkov-data-manager/issues/886
const accessIds = [
    '6a880acc9216d0f5aa078305', // Trust but Verify
    '6a880f5d9438980c42076efe', // False Call
    '6a88270efbd24b6243010e6d', // Someone Called?
    '6a8814d20d25ca7b2908e13e', // Clip Their Wings
    '6a884d69d35a46046d0e808a', // Fallen Bird
    '6a8819620d25ca7b2908e14d', // Dangerous Ambitions
    '6a881bcf20dba6e9d70597a3', // Bite the Dust
    '6a8820cb1f2b560baf0408a1', // A Time to Throw Stones
    '6a8852bc184783d23e047902', // A Time to Gather Stones
    theOtherSide,
    gettingAcquainted,
];

export function selectLightkeeperTemplates(quests) {
    const templates = {};
    for (const id of accessIds) {
        const quest = quests[id];
        if (quest?._id !== id || quest.isStoryQuest || quest.notDisplayedQuest ||
            !quest.localization?.en?.[`${id} name`] || !quest.conditions?.AvailableForFinish?.length) {
            throw new Error(`Invalid SPT Lightkeeper template: ${id}`);
        }
        const localization = {};
        for (const [locale, strings] of Object.entries(quest.localization)) {
            localization[getIsoLocale(locale)] = strings;
        }
        templates[id] = { ...quest, localization };
    }
    return templates;
}

export async function withLightkeeperAccess(native, loadTemplates) {
    if (!native || typeof native !== 'object' || Array.isArray(native) || !Object.keys(native).length) {
        throw new Error('Cannot supplement an empty or invalid native quest index');
    }
    const quests = { ...native };
    const missing = accessIds.filter(id => !Object.hasOwn(native, id));
    if (missing.length) {
        const templates = await loadTemplates();
        // The formatter sorts objectives in place. Isolate each mode from the cache.
        for (const id of missing) {
            quests[id] = structuredClone(templates[id]);
        }
    }

    return quests;
}

// Older Getting Acquainted templates still point to the retired Knock-Knock.
// https://github.com/tarkovtracker-org/TarkovTracker/issues/1586
export function correctLightkeeperPrerequisite(task, locales) {
    if (task.id !== gettingAcquainted) return;
    const requirements = task.taskRequirements;
    const old = requirements.find(req => req.task === knockKnock);
    if (!old) return;

    task.taskRequirements = requirements.filter(req => req.task !== knockKnock);
    if (!task.taskRequirements.some(req => req.task === theOtherSide)) {
        task.taskRequirements.push({ ...old, task: theOtherSide, name: locales.en[`${theOtherSide} name`] });
    }
}

export function lightkeeperRequirements(tasks) {
    const byId = new Map(tasks.map(task => [task.id, task]));
    const required = new Set();
    const pending = [gettingAcquainted];
    while (pending.length) {
        const id = pending.pop();
        const task = byId.get(id);
        if (!task || required.has(id)) continue;
        required.add(id);
        for (const req of task.taskRequirements) {
            pending.push(req.task);
        }
        // Dangerous Ambitions requires finishing Bite the Dust, which starts
        // while Dangerous Ambitions is active. Keep this out of the start graph.
        for (const obj of task.objectives) {
            if (obj.type === 'taskStatus' && !obj.optional && obj.status.length === 1 && obj.status[0] === 'complete') {
                pending.push(obj.task);
            }
        }
    }
    return required;
}
