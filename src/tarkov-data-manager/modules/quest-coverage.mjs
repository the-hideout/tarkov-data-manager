// Compare IDs after prerequisite filtering. Counts alone can hide a lost chain
// when an update also introduces new quests.
export function assertQuestCoverage(mode, previous, tasks, isRetired) {
    const key = `${mode}/tasks`;
    if (!previous || typeof previous !== 'object' || Array.isArray(previous) ||
        !Object.keys(previous).length || Object.entries(previous).some(([id, task]) => !id || task?.id !== id)) {
        throw new Error(`Cannot verify ${key}: invalid published task index`);
    }
    if (!Array.isArray(tasks) || !tasks.length) {
        throw new Error(`Refusing to publish ${key}: empty task list`);
    }

    const ids = new Set();
    for (const task of tasks) {
        if (typeof task?.id !== 'string' || !task.id || ids.has(task.id)) {
            throw new Error(`Refusing to publish ${key}: invalid or duplicate task ID ${task?.id}`);
        }
        ids.add(task.id);
    }

    const missing = Object.keys(previous).filter(id => !ids.has(id) && !isRetired(id));
    if (missing.length) {
        const sample = missing.slice(0, 10).join(', ');
        throw new Error(`Refusing to publish ${key}: ${missing.length} previously published quest(s) missing: ${sample}`);
    }
}
