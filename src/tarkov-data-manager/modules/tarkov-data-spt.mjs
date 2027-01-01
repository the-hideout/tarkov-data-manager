import sharp from 'sharp';

import tarkovChanges from './tarkov-data-tarkov-changes.mjs';
import dataOptions from './data-options.mjs';
import getIsoLocale from './get-iso-locale.mjs';
import GithubClient from './github-client.mjs';

const pveRepo = {
    client: new GithubClient({
        repo: 'SP-Tushonka/server-csharp',
        branches: ['5.0x-dev', 'main'],
        lfsUrl: 'https://lfs.sp-tushonka.com/sp-tushonka/server-csharp/',
        cacheFolder: 'spt/server-csharp',
    }),
    dataPath: 'Libraries/SPTushonka.Server.Assets/SPT_Data/',
};

const seasonRepo = {
    client: new GithubClient({
        repo: 'SP-Tushonka/SeasonBackport',
        branches: ['main'],
        lfsUrl: 'https://lfs.sp-tushonka.com/sp-tushonka/SeasonBackport/',
        cacheFolder: 'spt/SeasonBackport',
    }),
    dataPath: 'SPTushonka.SeasonBackport.Server/SPT_Data/',
};

const repos = {
    pve: pveRepo,
    regular: pveRepo,
    'pvp-season': seasonRepo,
};

const sptLangs = {
    //'en': 'en',
    'es': 'es',
    'ge': 'de',
    'fr': 'fr',
    'cz': 'cs',
    'hu': 'hu',
    'it': 'it',
    'jp': 'ja',
    'kr': 'ko',
    'pl': 'pl',
    'po': 'pt',
    'ro': 'ro',
    'ru': 'ru',
    'sk': 'sk',
    'tu': 'tr',
    'ch': 'zh',
};

// this module defaults to the pve game mode
const defaultOptions = {
    ...dataOptions.default,
    gameMode: 'pve',
};
const merge = (options = {}, defaults = {}) => dataOptions.merge(options, {gameMode: 'pve', ...defaults});

const getRepo = (gameMode) => {
    const repo = repos[gameMode];
    if (!repo) {
        throw new Error(`No SPT repo for game mode ${gameMode}`);
    }
    return repo;
};

// A JSON file under the repo's SPT_Data folder.
// download: true checks for a newer version; otherwise the cached copy is used if there is one.
const getFile = (gameMode, path, options = {}) => {
    const { client, dataPath } = getRepo(gameMode);
    return client.getFile(`${dataPath}${path}`, {
        refresh: options.download,
        branchRetry: options.branchRetry,
    });
};

// The GitHub API listing of a folder under the repo's SPT_Data folder.
const getFolderContents = (gameMode, path, options = {}) => {
    const { client, dataPath } = getRepo(gameMode);
    return client.getFolderContents(`${dataPath}${path}`, {refresh: options.download});
};

// Every JSON file in a folder, keyed by file name without .json.
// With targetFile, only that file is fetched.
const getFolderData = async (gameMode, path, options = {}) => {
    const { client } = getRepo(gameMode);
    const listing = await getFolderContents(gameMode, path, options);
    const files = listing.filter(file => {
        if (!file.name.endsWith('.json')) {
            return false;
        }
        return !options.targetFile || file.name === `${options.targetFile}.json`;
    });
    const entries = await Promise.all(files.map(async file => [
        file.name.replace(/\.json$/, ''),
        await client.getFile(file.path, {refresh: options.download}),
    ]));
    return Object.fromEntries(entries);
};

// The season repo only holds what differs from pve: for pvp-season, fetch the
// pve data and lay the season entries over it (season wins on matching keys).
// fetch(gameMode) must resolve to an object keyed by id.
const overlaySeason = async (gameMode, fetch) => {
    if (gameMode !== 'pvp-season') {
        return fetch(gameMode);
    }
    const [baseData, seasonData] = await Promise.all([
        fetch('pve'),
        fetch(gameMode),
    ]);
    return {
        ...baseData,
        ...seasonData,
    };
};

const tarkovSpt = {
    achievements: (options = defaultOptions) => {
        const { download, gameMode } = merge(options);
        return getFile(gameMode, 'database/templates/achievements.json', {download});
    },
    handbook: (options = defaultOptions) => {
        const { download, gameMode } = merge(options);
        return getFile(gameMode, 'database/templates/handbook.json', {download});
    },
    locale: async (locale, options = defaultOptions) => {
        let localeFilename = locale;
        for (const sptLocale in sptLangs) {
            if (sptLangs[sptLocale] === locale) {
                localeFilename = sptLocale;
                break;
            }
        }
        return tarkovSpt.locales({...options, targetFile: localeFilename}).then(locales => locales[locale]);
    },
    locales: async (options = defaultOptions) => {
        const { download } = merge(options);
        // locales always come from the pve repo
        const localeData = await getFolderData('pve', 'database/locales/global', {
            download,
            targetFile: options.targetFile,
        });
        const locales = {};
        for (const sptLocale in localeData) {
            const isoLocale = sptLangs[sptLocale];
            if (!isoLocale) {
                continue;
            }
            locales[isoLocale] = localeData[sptLocale];
        }
        return locales;
    },
    quests: async (options = defaultOptions) => {
        const { download, gameMode } = merge(options);
        const data = await overlaySeason(gameMode, gm => getFile(gm, 'database/templates/quests.json', {download}));
        for (const quest of Object.values(data)) {
            for (const conditionType in quest.conditions) {
                for (const condition of quest.conditions[conditionType]) {
                    if (condition.zoneId) {
                        condition.zoneIds = [condition.zoneId];
                        delete condition.zoneId;
                    }
                }
            }
            for (const eftLocale in quest.localization) {
                const isoLocale = getIsoLocale(eftLocale);
                if (isoLocale === eftLocale) {
                    continue;
                }
                quest.localization[isoLocale] = quest.localization[eftLocale];
                delete quest.localization[eftLocale];
            }
        }
        return data;
    },
    questConfig: (options = defaultOptions) => {
        // quest config always comes from the pve repo
        const { download } = merge(options);
        return getFile('pve', 'configs/quest.json', {download});
    },
    questVariables: async (options = defaultOptions) => {
        const { download, gameMode } = merge(options);
        return overlaySeason(gameMode, gm => getFile(gm, 'database/templates/questVariables.json', {download}));
    },
    mapLoot: async (options = defaultOptions) => {
        const { download, gameMode } = merge(options);
        const [locations, sptMaps] = await Promise.all([
            tarkovChanges.locations(),
            getFolderContents(gameMode, 'database/locations', {download}),
        ]);
        const sptMapNames = new Set(sptMaps.map(m => m.name));
        const mapLoot = {};
        let missing = 0;
        await Promise.all(Object.entries(locations.locations).map(async ([id, map]) => {
            const mapName = map.Id.toLowerCase();
            if (!sptMapNames.has(mapName)) {
                return;
            }
            try {
                mapLoot[id] = await getFile(gameMode, `database/locations/${mapName}/looseLoot.json`, {
                    download,
                    branchRetry: false,
                });
            } catch (error) {
                // maps without loose loot have no file
                if (error.code !== 404) {
                    throw error;
                }
                missing++;
            }
        }));
        // some maps lack the file, but all of them missing means fetching is broken
        if (missing > 0 && Object.keys(mapLoot).length === 0) {
            const error = new Error(`SPT ${gameMode} looseLoot.json returned 404 for all ${missing} maps`);
            error.code = 404;
            throw error;
        }
        return mapLoot;
    },
    botInfo: async (botKey, options = defaultOptions) => {
        botKey = botKey.toLowerCase();
        return (await tarkovSpt.botsInfo({...options, targetFile: botKey}))[botKey];
    },
    botsInfo: async (options = defaultOptions) => {
        const { download, gameMode } = merge(options);
        return overlaySeason(gameMode, gm => getFolderData(gm, 'database/bots/types', {
            download,
            targetFile: options.targetFile,
        }));
    },
    traderAssorts: async (traderId, options = defaultOptions) => {
        const { download, gameMode } = merge(options);
        return getFile(gameMode, `database/traders/${traderId}/assort.json`, {download, branchRetry: false}).catch(error => {
            if (error.code !== 404) {
                return Promise.reject(error);
            }
            return {
                items: [],
                barter_scheme: {},
                loyal_level_items: {},
            };
        });
    },
    traderQuestAssorts: async (traderId, options = defaultOptions) => {
        const { download, gameMode } = merge(options);
        return getFile(gameMode, `database/traders/${traderId}/questassort.json`, {download, branchRetry: false}).catch(error => {
            if (error.code !== 404) {
                return Promise.reject(error);
            }
            return {};
        });
    },
    getImage: async (path) => {
        if (path.startsWith('/files/')) {
            path = path.replace('/files/', '/');
        }
        const { client, dataPath } = getRepo('pve');
        const content = await client.getBinary(`${dataPath}images${path}`, {branchRetry: false}).catch(error => {
            if (error.code === 404 || error.code === 403) {
                return null;
            }
            return Promise.reject(error);
        });
        if (!content) {
            return null;
        }
        const image = sharp(content).webp({lossless: true});
        const metadata = await image.metadata();
        if (metadata.width <= 1 || metadata.height <= 1) {
            return null;
        }
        return image;
    },
};

export default tarkovSpt;
