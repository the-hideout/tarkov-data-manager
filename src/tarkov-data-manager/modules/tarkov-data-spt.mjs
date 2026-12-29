import fs from 'node:fs';
import path from 'node:path';

import sharp from 'sharp';

import tarkovChanges from './tarkov-data-tarkov-changes.mjs';
import discordWebhook from './webhook.mjs';
import dataOptions from './data-options.mjs';
import getIsoLocale from './get-iso-locale.mjs';

const sptPvePath = 'https://github.com/SP-Tushonka/server-csharp/raw/refs/heads/{branch}/';
const sptSeasonPath = 'https://github.com/SP-Tushonka/SeasonBackport/raw/refs/heads/{branch}/';
const sptPath = {
    pve: sptPvePath,
    regular: sptPvePath,
    'pvp-season': sptSeasonPath,
};

const sptPveAssetsPathStub = 'Libraries/SPTushonka.Server.Assets/SPT_Data/';
const sptSeasonAssetsPathStub = 'SPTushonka.SeasonBackport.Server/SPT_Data/';
const sptAssetsPathStub =  {
    pve: sptPveAssetsPathStub,
    regular: sptPveAssetsPathStub,
    'pvp-season': sptSeasonAssetsPathStub,
};

const sptDataPathStub = {};
const sptConfigPathStub = {};
const sptDataPath = {};
const sptConfigPath = {};

for (const gameMode in sptPath) {
    sptDataPathStub[gameMode] = `${sptAssetsPathStub[gameMode]}database/`;
    sptConfigPathStub[gameMode] = `${sptAssetsPathStub[gameMode]}configs/`;
    sptDataPath[gameMode] = `${sptPath[gameMode]}${sptDataPathStub[gameMode]}`;
    sptConfigPath[gameMode] = `${sptPath[gameMode]}${sptConfigPathStub[gameMode]}`;
}

const sptApiPath = {
    pve: 'https://api.github.com/repos/SP-Tushonka/server-csharp/',
    regular: 'https://api.github.com/repos/SP-Tushonka/server-csharp/',
    'pvp-season': 'https://api.github.com/repos/SP-Tushonka/SeasonBackport/',
};

const lfsPath = {
    pve: 'https://lfs.sp-tushonka.com/sp-tushonka/server-csharp/',
    regular: 'https://lfs.sp-tushonka.com/sp-tushonka/server-csharp/',
    'pvp-season': 'https://lfs.sp-tushonka.com/sp-tushonka/SeasonBackport/'
};
const lfsPointerRegEx = /version https:\/\/git-lfs\.github\.com\/spec\/v[0-9]\Woid sha256:(?<oid>[a-z0-9]+)\Wsize (?<size>[0-9]+)/;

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
}

const pveBranches = [
    '5.0x-dev',
    'main',
];

const seasonBranches = [
    'main',
];

const branches = {
    pve: pveBranches,
    regular: pveBranches,
    'pvp-season': seasonBranches,
};

const branch = {};
const branchSetPromise = {};

const ghHeaders = process.env.GH_API_TOKEN ? 
    {
        'Authorization': `Bearer ${process.env.GH_API_TOKEN}`,
    } : {};

// this module defaults to the pve game mode
const defaultOptions = {
    ...dataOptions.default,
    gameMode: 'pve',
};
const merge = (options = {}, defaults = {}) => dataOptions.merge(options, {gameMode: 'pve', ...defaults});

const cachePath = (filename) => {
    const pathParts = [
        import.meta.dirname,
        '..',
        'cache',
        'spt',
    ];
    if (filename) {
        pathParts.push(filename);
    }
    return path.join(...pathParts);   
}

const ensureCachePath = () => {
    const path = cachePath();
    if (fs.existsSync(path)) {
        return;
    }
    fs.mkdirSync(path, { recursive: true });
};

const writeToCache = (filename, content) => {
    ensureCachePath();
    fs.writeFileSync(cachePath(filename), content);
};

// game modes that share the pve repo keep the original unprefixed cache file names
const gameModeFileName = (filename, gameMode = 'pve') => {
    if (sptApiPath[gameMode] === sptApiPath.pve) {
        return filename;
    }
    return `${gameMode}_${filename}`;
};

const setBranch = async (gameMode = 'pve') => {
    if (branchSetPromise[gameMode]) {
        return branchSetPromise[gameMode];
    }
    branchSetPromise[gameMode] = new Promise(async (resolve, reject) => {
        try {
            const url = `${sptApiPath[gameMode]}branches`;
            const response = await fetch(url, {
                headers: ghHeaders,
            }).then(resp => resp.json());
            for (const b of branches[gameMode]) {    
                if (response.some(remoteBranch => remoteBranch.name === b)) {
                    branch[gameMode] = b;
                    console.log(`SPT ${gameMode} branch`, b);
                    return resolve();
                } else {
                    await discordWebhook.alert({title: `SPT ${gameMode} repo branch not found`, message: b});
                }
            }
            throw new Error('Could not find a valid SPT repo branch');
        } catch (error) {
            reject(error);
        }
    }).finally(() => {
        branchSetPromise[gameMode] = false;
    });
    return branchSetPromise[gameMode];
};

const downloadJson = async (fileName, path, options = {}) => {
    const {
        download = false,
        writeFile = true,
        saveElement = false,
        gameMode = 'pve',
    } = options;
    const cacheFileName = gameModeFileName(fileName, gameMode);
    if (download) {
        if (!branch[gameMode]) {
            await setBranch(gameMode);
        }
        const response = await fetch(path.replace('{branch}', branch[gameMode]));
        if (response.ok) {
            let responseBody = await response.text();
            const lfsMatch = responseBody.match(lfsPointerRegEx);
            if (lfsMatch) {
                responseBody = await lfsDownload(lfsMatch.groups.oid, lfsMatch.groups.size, gameMode);
            }
            let returnValue = JSON.parse(responseBody);
            if (saveElement) {
                returnValue = returnValue[saveElement];
            }
            if (writeFile) {
                writeToCache(cacheFileName, JSON.stringify(returnValue, null, 4));
            }
            return returnValue;
        }
        if (response.status === 404) {
            const oldBranch = branch[gameMode];
            await setBranch(gameMode);
            if (oldBranch !== branch[gameMode]) {
                return downloadJson(fileName, path, options);
            }
        }
        const error = new Error(`Response code ${response.status} (${response.statusText})`);
        error.code = response.status;
        return Promise.reject(error);
    }
    try {
        return JSON.parse(fs.readFileSync(cachePath(cacheFileName)));
    } catch (error) {
        if (error.code === 'ENOENT') {
            return downloadJson(fileName, path, {...options, download: true});
        }
        return Promise.reject(error);
    }
};

const apiRequest = async (request, options = {}) => {
    const {
        gameMode = 'pve',
        searchParams = {},
    } = options;
    if (!process.env.SPT_TOKEN) {
        //return Promise.reject(new Error('SPT_TOKEN not set'));
    }
    if (!branch[gameMode]) {
        await setBranch(gameMode);
    }
    const url = new URL(`${sptApiPath[gameMode]}${request}`);
    url.searchParams.set('ref', branch[gameMode]);
    for (const paramName in searchParams) {
        url.searchParams.set(paramName, searchParams[paramName]);
    }
    const response = await fetch(url, {
        headers: ghHeaders,
    });
    if (response.ok) {
        return response.json();
    }
    if (response.status === 404) {
        const oldBranch = branch[gameMode];
        await setBranch(gameMode);
        if (oldBranch !== branch[gameMode]) {
            return apiRequest(request, options);
        }
    }
    const error = new Error(`Response code ${response.status} (${response.statusText})`);
    error.code = response.status;
    return Promise.reject(error);
};

const getFolderIndex = async (options) => {
    const {
        download,
        folderLabel,
        gameMode,
    } = merge(options, {download: true});
    if (!folderLabel) {
        return Promise.reject('getFolderData requires folderLabel in options');
    }
    if (!options.folderPath) {
        return Promise.reject('getFolderData requires folderPath in options');
    }
    const indexFileName = gameModeFileName(`spt_${folderLabel}_index.json`, gameMode);
    if (!download) {
        try {
            return JSON.parse(fs.readFileSync(cachePath(indexFileName)));
        } catch (error) {
            if (error.code !== 'ENOENT') {
                return Promise.reject(error);
            }
        }
    }
    let folderIndex = {};
    const folderFiles = await apiRequest(options.folderPath, {gameMode, searchParams: options.searchParams});
    for (const fileData of folderFiles) {
        if (options.excludeFiles?.some(ex => `${ex}.json` === fileData.name)) {
            continue;
        }
        folderIndex[fileData.name] = fileData;
    }
    writeToCache(indexFileName, JSON.stringify(folderIndex, null, 4));
    return folderIndex;
};

const getFolderData = async (options) => {
    const {
        download,
        folderLabel,
        gameMode,
    } = merge(options, {download: true});
    if (!folderLabel) {
        return Promise.reject('getFolderData requires folderLabel in options');
    }
    if (!options.folderPath) {
        return Promise.reject('getFolderData requires folderPath in options');
    }
    let oldFolderIndex;
    try {
        oldFolderIndex = JSON.parse(fs.readFileSync(cachePath(gameModeFileName(`spt_${folderLabel}_index.json`, gameMode))));
    } catch (error) {
        if (error.code !== 'ENOENT' && 
            !error.message.includes('Unterminated string in JSON') &&
            !error.message.includes('Unexpected end of JSON input')
        ) {
            return Promise.reject(error);
        }
    }
    let folderIndex;
    if (!download && oldFolderIndex) {
        folderIndex = oldFolderIndex;
    } else {
        folderIndex = await getFolderIndex(options);
    }
    const folderData = {};
    for (const filename in folderIndex) {
        let fileIsNew = false;
        if (oldFolderIndex) {
            fileIsNew = oldFolderIndex[filename]?.sha !== folderIndex[filename]?.sha || !oldFolderIndex[filename];
        }
        let prefix = '';
        if (options.filePrefix) {
            prefix = `${options.filePrefix}_`;
        }
        if (options.targetFile && options.targetFile !== filename.replace('.json', '')) {
            continue;
        }
        folderData[filename.replace('.json', '')] = downloadJson(`${prefix}${filename}`, folderIndex[filename].download_url, {download: download && fileIsNew, gameMode});
    }
    for (const fileKey in folderData) {
        folderData[fileKey] = await folderData[fileKey];
    }
    return folderData;
};

const lfsDownload = async (oid, size, gameMode = 'pve') => {
    const lfsInfo = await fetch(`${lfsPath[gameMode]}objects/batch`, {
        method: 'POST',
        headers: {
            'Content-Type': 'application/json',
        },
        body: JSON.stringify({
            operation: 'download',
            objects: [{
                oid,
                size
            }]
        }),
    }).then(r => r.json());
    const response = await fetch(lfsInfo.objects[0].actions.download.href);
    return response.text();
};

const tarkovSpt = {
    achievements: (options = defaultOptions) => {
        const { download, gameMode } = merge(options);
        return downloadJson('achievements.json', `${sptDataPath[gameMode]}templates/achievements.json`, {download, gameMode});
    },
    handbook: (options = defaultOptions) => {
        const { download, gameMode } = merge(options);
        return downloadJson('handbook.json', `${sptDataPath[gameMode]}templates/handbook.json`, {download, gameMode});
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
        // locales always come from the pve repo
        const localeData = await getFolderData({
            ...merge(options),
            gameMode: 'pve',
            folderLabel: 'locales',
            folderPath: `contents/${sptDataPathStub.pve}locales/global`,
            filePrefix: 'locale',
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
        const downloadQuests = (gm) => downloadJson('quests.json', `${sptDataPath[gm]}templates/quests.json`, {download, gameMode: gm});
        let data;
        if (gameMode === 'pvp-season') {
            // season quests are added to and replace quests from the pve repo
            const [baseQuests, seasonQuests] = await Promise.all([
                downloadQuests('pve'),
                downloadQuests(gameMode),
            ]);
            data = {
                ...baseQuests,
                ...seasonQuests,
            };
        } else {
            data = await downloadQuests(gameMode);
        }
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
        return downloadJson('questConfig.json', `${sptConfigPath.pve}quest.json`, {download});
    },
    mapLoot: async (options = defaultOptions) => {
        const { download, gameMode } = merge(options);
        const mapLoot = {};
        const locations = await tarkovChanges.locations();
        const mapLootPromises = [];
        const apiOptions = {gameMode, searchParams: options.searchParams};
        const sptMaps = await apiRequest(`contents/${sptDataPathStub[gameMode]}locations`, apiOptions);
        for (const id in locations.locations) {
            const map = locations.locations[id];
            if (!sptMaps.some(m => m.name === map.Id.toLowerCase())) {
                continue;
            }
            let locationIndex, oldLocationIndex;
            const locationIndexFileName = gameModeFileName(`spt_location_${id}_index.json`, gameMode);
            try {
                oldLocationIndex = JSON.parse(fs.readFileSync(cachePath(locationIndexFileName)));
            } catch (error) {
                if (error.code !== 'ENOENT' && !error.message.includes('Unexpected end of JSON input')) {
                    return Promise.reject(error);
                }
            }
            if (!download && oldLocationIndex) {
                locationIndex = oldLocationIndex;
            } else {
                locationIndex = await apiRequest(`contents/${sptDataPathStub[gameMode]}locations/${map.Id.toLowerCase()}`, apiOptions);
                writeToCache(locationIndexFileName, JSON.stringify(locationIndex, null, 4));
            }
            const looseLootInfo = locationIndex?.find(f => f.name === 'looseLoot.json');
            if (!looseLootInfo) {
                continue;
            }
            const oldLooseLootInfo = oldLocationIndex?.find(f => f.name === 'looseLoot.json');
            const fileIsNew = !oldLooseLootInfo || looseLootInfo?.sha !== oldLooseLootInfo.sha;
            mapLootPromises.push(downloadJson(`${map.Id.toLowerCase()}_loot.json`, `${sptDataPath[gameMode]}locations/${locations.locations[id].Id.toLowerCase()}/looseLoot.json`, {download: download && fileIsNew, gameMode}).then(lootJson => {
                mapLoot[id] = lootJson;
            }).catch(error => {
                if (error.code === 404) {
                    mapLoot[id] = {
                        spawnpoints: [],
                        spawnpointsForced: [],
                    };
                    return;
                }
                return Promise.reject(error);
            }));
        }
        const settled = await Promise.allSettled(mapLootPromises);
        const error = settled.find(p => p.status === 'rejected')?.reason;
        if (error) {
            return Promise.reject(error);
        }
        return mapLoot;
    },
    botInfo: async (botKey, options = defaultOptions) => {
        botKey = botKey.toLowerCase();
        //return downloadJson(`${botKey}.json`, `${sptDataPath}bots/types/${botKey}.json`, {download});
        return (await tarkovSpt.botsInfo({...options, targetFile: botKey}))[botKey];
    },
    botsInfo: async (options = defaultOptions) => {
        const mergedOptions = merge(options);
        return getFolderData({
            ...mergedOptions,
            folderLabel: 'bots',
            folderPath: `contents/${sptDataPathStub[mergedOptions.gameMode]}bots/types`,
        });
    },
    traderAssorts: async (traderId, options = defaultOptions) => {
        const { download, gameMode } = merge(options);
        return downloadJson(`${traderId}_assort.json`, `${sptDataPath[gameMode]}traders/${traderId}/assort.json`, {download, gameMode}).catch(error => {
            if (!error.message.includes('Response code 404')) {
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
        return downloadJson(`${traderId}_questassort.json`, `${sptDataPath[gameMode]}traders/${traderId}/questassort.json`, {download, gameMode}).catch(error => {
            if (!error.message.includes('Response code 404')) {
                return Promise.reject(error);
            }
            return {};
        });
    },
    getImage: async (path) => {
        if (path.startsWith('/files/')) {
            path = path.replace('/files/', '/');
        }
        const fileInfo = await apiRequest(`contents/${sptAssetsPathStub.pve}images${path}`).catch(error => {
            if (error.code === 404 || error.code === 403) {
                return null;
            }
            return Promise.reject(error);
        });
        if (!fileInfo?.download_url) {
            return null;
        }
        const response = await fetch(fileInfo.download_url);
        if (!response.ok) {
            return null;
        }
        const image = sharp(await response.arrayBuffer()).webp({lossless: true});
        const metadata = await image.metadata();
        if (metadata.width <= 1 || metadata.height <= 1) {
            return null;
        }
        return image;
    },
};

export default tarkovSpt;
