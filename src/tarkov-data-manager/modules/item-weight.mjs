// Underbarrel grenade launchers (GP-25, M203) don't weigh their own Weight once mounted:
// the game counts the weight of the weapon it handles them as, the item named after the
// launcher with "_settings" on the end (a GP-25 counts 2.92 kg on the gun, not 1.4)

const LAUNCHER_CATEGORY = '55818b014bdc2ddc698b456b';
const WEAPON_CATEGORY = '5422acb9af1c889c16000029';

// item _name to id, built once per items object
const namesByItems = new WeakMap();

const hasAncestor = (items, id, ancestorId) => {
    let current = items[id]?._parent;
    while (current) {
        if (current === ancestorId) {
            return true;
        }
        current = items[current]?._parent;
    }
    return false;
};

const launcherSettings = (items, id) => {
    const item = items[id];
    if (!item?._name || !hasAncestor(items, id, LAUNCHER_CATEGORY)) {
        return undefined;
    }
    let ids = namesByItems.get(items);
    if (!ids) {
        ids = {};
        for (const [otherId, other] of Object.entries(items)) {
            if (other._name && !(other._name in ids)) {
                ids[other._name] = otherId;
            }
        }
        namesByItems.set(items, ids);
    }
    const settingsId = ids[`${item._name}_settings`];
    if (!settingsId || !hasAncestor(items, settingsId, WEAPON_CATEGORY)) {
        return undefined;
    }
    return items[settingsId];
};

const itemWeight = (items, id) => {
    const settings = launcherSettings(items, id);
    if (settings && typeof settings._props?.Weight === 'number') {
        return settings._props.Weight;
    }
    return items[id]?._props?.Weight;
};

export default itemWeight;
