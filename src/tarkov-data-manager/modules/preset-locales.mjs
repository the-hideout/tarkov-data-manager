// Resolving a preset also caches its base and component names. Only the preset
// owns these two keys. Ordinary items must use the current game translations.
export function presetLocales(locales, presetIds) {
    const keys = new Set(presetIds.flatMap(id => [`${id} Name`, `${id} ShortName`]));
    const result = {};
    for (const [language, translations] of Object.entries(locales)) {
        const entries = Object.entries(translations).filter(([key, value]) => keys.has(key) && value);
        if (entries.length) {
            result[language] = Object.fromEntries(entries);
        }
    }
    return result;
}
