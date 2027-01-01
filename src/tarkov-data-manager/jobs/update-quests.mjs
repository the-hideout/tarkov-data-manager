import fs from 'node:fs/promises';
import path from 'node:path';

import sharp from 'sharp';

import DataJob from '../modules/data-job.mjs';
import remoteData from '../modules/remote-data.mjs';
import tarkovData from '../modules/tarkov-data.mjs';
import { getLocalBucketContents } from '../modules/upload-s3.mjs';
import presetData from '../modules/preset-data.mjs';
import tarkovDevData from '../modules/tarkov-data-tarkov-dev.mjs';
import { createAndUploadFromSource } from '../modules/image-create.mjs';
import cloudflare from '../modules/cloudflare.mjs';

class UpdateQuestsJob extends DataJob {
    constructor(options) {
        super({...options, name: 'update-quests', loadLocales: true});
        this.kvName = 'quest_data';
    }

    async run() {
        this.logger.log('Processing quests...');
        [
            this.tdQuests,
            this.achievements,
            this.achievementStats,
            this.items,
            this.locations,
            this.mapLoot,
            this.mapDetails,
            this.itemResults,
            this.missingQuests,
            this.changedQuestsOriginal,
            this.changedQuestsGameMode,
            this.removedQuests,
            this.neededKeys,
            this.globalVariables,
            this.questConfig,
            this.s3Images,
            this.customization,
            this.storyChapters,
        ] = await Promise.all([
            fetch('https://tarkovtracker.github.io/tarkovdata/quests.json').then(r => r.json()),
            tarkovData.achievements(),
            tarkovData.achievementStats(),
            tarkovData.items(),
            tarkovData.locations(),
            tarkovData.mapLoot().then(result => Object.keys(result).reduce((all, mapId) => {
                all[mapId] = result[mapId].spawnpointsForced || [];
                return all;
            }, {})),
            tarkovData.mapDetails(),
            remoteData.get(),
            fs.readFile(path.join(import.meta.dirname, '..', 'data', 'missing_quests.json')).then(json => JSON.parse(json)),
            fs.readFile(path.join(import.meta.dirname, '..', 'data', 'changed_quests.json')).then(json => JSON.parse(json)),
            fs.readFile(path.join(import.meta.dirname, '..', 'data', 'changed_quests_game_mode.json')).then(json => JSON.parse(json)),
            fs.readFile(path.join(import.meta.dirname, '..', 'data', 'removed_quests.json')).then(json => JSON.parse(json)),
            fs.readFile(path.join(import.meta.dirname, '..', 'data', 'needed_keys.json')).then(json => JSON.parse(json)),
            fs.readFile(path.join(import.meta.dirname, '..', 'data', 'global_variables.json')).then(json => JSON.parse(json)),
            tarkovData.questConfig(),
            getLocalBucketContents(),
            tarkovData.customization(),
            tarkovData.storyChapters().then(data => data.chapters),
        ]);
        this.maps = await this.jobOutput('update-maps');
        this.hideout = await this.jobOutput('update-hideout');
        this.traders = (await this.jobOutput('update-traders'));
        this.itemMap = await this.jobOutput('update-item-cache');
        this.presets = remoteData.getPresets();

        // only keep details for active maps
        this.mapDetails = Object.keys(this.mapDetails).reduce((valid, mapId) => {
            if (this.maps.some(m => m.id === mapId)) {
                valid[mapId] = this.mapDetails[mapId];
            }
            return valid;
        }, {});
        this.locations.locations = Object.keys(this.locations.locations).reduce((valid, mapId) => {
            if (this.maps.some(m => m.id === mapId)) {
                valid[mapId] = this.locations.locations[mapId];
            }
            return valid;
        }, {});

        // only keep loot for active maps
        this.mapLoot = Object.keys(this.mapLoot).reduce((valid, mapId) => {
            if (this.maps.some(m => m.id === mapId)) {
                valid[mapId] = this.mapLoot[mapId];
            }
            return valid;
        }, {});

        const missingImages = new Set();

        const allQuests = {};
        for (const gameMode of this.gameModes) {
            this.questMode = 'tasks';
            this.changedQuests = {};
            for (const id in this.changedQuestsOriginal) {
                this.changedQuests[id] = {
                    ...this.changedQuestsOriginal[id],
                    ...this.changedQuestsGameMode[id]?.[gameMode.name],
                };
            }
            const questItemMap = new Map();
            for (const [id, item] of this.itemResults) {
                if (item.types?.includes('quest')) {
                    questItemMap.set(id, item);
                }
            }

            let prestigeGameMode = gameMode.name;
            if (prestigeGameMode === 'pvp-season') {
                prestigeGameMode = 'regular';
            }
            [
                this.rawQuestData,
                this.rawTraders,
                this.prestige,
                this.questVariables,
            ] = await Promise.all([
                tarkovData.quests({gameMode: gameMode.name, download: true}).catch(error => {
                    this.logger.error(`Error getting ${gameMode.name} quests`);
                    this.logger.error(error);
                    return tarkovData.quests({gameMode: gameMode.name, download: false});
                }),
                tarkovData.traders({gameMode: gameMode.name}),
                tarkovData.prestige({gameMode: prestigeGameMode}),
                tarkovData.questVariables({gameMode: gameMode.name, download: true}).catch(error => {
                    this.logger.error(`Error getting ${gameMode.name} questVariables`);
                    this.logger.error(error);
                    return tarkovData.questVariables({gameMode: gameMode.name, download: false});
                }),
            ]);
            this.questItems = {};
            const quests = {
                Task: [],
                Story: [],
            };
            this.Tasks = quests.Task;
            allQuests[gameMode.name] = quests;

            for (const questId in this.rawQuestData) {
                if (this.removedQuests[questId]) {
                    this.logger.warn(`Skipping quest ${this.locales.en[`${questId} name`]} ${questId} - removed`);
                    continue;
                }
                const eventQuestConfig = this.questConfig.eventQuests[questId];
                if (new Date() >= eventQuestConfig?.endTimestamp) {
                    this.logger.warn(`Skipping quest ${this.locales.en[`${questId} name`]} ${questId} - event quest`);
                    continue;
                }
                this.addQuestLocalizations(this.rawQuestData[questId]);
                if (this.rawQuestData[questId].isStoryQuest || this.rawQuestData[questId].notDisplayedQuest) {
                    //this.logger.warn(`Skipping story quest ${this.locales.en[`${questId} name`]} ${questId}`);
                    continue;
                }
                if (!this.locales.en[`${questId} name`]) {
                    this.logger.warn(`Skipping quest ${this.locales.en[`${questId} name`]} ${questId} - localization not found`);
                    continue;
                }
                if (skipQuests.includes(questId)) {
                    this.logger.warn(`Skipping quest ${this.locales.en[`${questId} name`]} ${questId} - manual skip`);
                    continue;
                }
                const giver = this.rawTraders.find(t => t._id === this.rawQuestData[questId].traderId);
                if (!giver) {
                    this.logger.warn(`Skipping quest ${this.locales.en[`${questId} name`]} ${questId} - invalid quest giver`);
                    continue;
                }
                const missingTraderForRequiredLevel = this.rawQuestData[questId].conditions.AvailableForStart.some(cond => cond.conditionType === 'TraderLoyalty' && !this.rawTraders.find(t => t._id === cond.target));
                if (missingTraderForRequiredLevel) {
                    this.logger.warn(`Skipping quest ${this.locales.en[`${questId} name`]} ${questId} - invalid trader for required loyalty level`);
                    continue;
                }
                //const missingTraderForUnlock = this.rawQuestData[questId].rewards.Success.some(r => r.type === 'TraderUnlock' && !this.rawTraders.find(t => t._id === r.target));
                const missingTraderForUnlock = Object.keys(this.rawQuestData[questId].rewards).some(rcat => this.rawQuestData[questId].rewards[rcat].some(r => r.type === 'TraderUnlock' && !this.rawTraders.find(t => t._id === r.target)));
                if (missingTraderForUnlock) {
                    this.logger.warn(`Skipping quest ${this.locales.en[`${questId} name`]} ${questId} - invalid trader unlock`);
                    continue;
                }
                const lockedToGameModes = this.lockedToGameModes(questId);
                if (lockedToGameModes?.length && !lockedToGameModes.includes(gameMode.name)) {
                    this.logger.warn(`Skipping quest ${this.locales.en[`${questId} name`]} ${questId} - locked to ${lockedToGameModes.join(', ')}`);
                    continue;
                }
                quests.Task.push(await this.formatRawQuest(this.rawQuestData[questId]));
            }
            
            for (const questId in this.missingQuests) {
                if (questId.startsWith('_')) {
                    continue;
                }
                const quest = {...this.missingQuests[questId]};
                if (quest.gameMode && !quest.gameMode.includes(gameMode.name)) {
                    continue;
                }
                if (quests.Task.some(q => q.id === questId)) {
                    this.logger.warn(`Missing quest ${quest.name} ${questId} already exists...`);
                    continue;
                }
                try {
                    this.logger.warn(`Adding missing quest ${this.getTranslation(quest.name)} ${quest.id}...`);
                    if (quest.locale) {
                        for (const langCode in quest.locale) {
                            for (const translationKey in quest.locale[langCode]) {
                                this.addTranslation(translationKey, langCode, quest.locale[langCode][translationKey]);
                            }
                        }
                        delete quest.locale;
                    }
                    quest.name = this.addTranslation(`${questId} name`);
                    for (const obj of quest.objectives) {
                        obj.description = this.addTranslation(obj.id);
                        if (obj.type.endsWith('QuestItem')) {
                            this.questItems[obj.item_id] = {
                                id: obj.item_id
                            };
                        }
                        if (obj.type === 'extract') {
                            obj.exitStatus = this.addTranslation(obj.exitStatus.map(this.getExtractStatus));
                        }
                        if (obj.type === 'shoot') {
                            obj.target = this.addMobTranslation(obj.target);
                            obj.targetNames = [this.addMobTranslation(obj.target)];
                            if (obj.usingWeaponTypes) {
                                obj.usingWeapon = obj.usingWeaponTypes.reduce((weapons, categoryId) => {
                                    Object.values(this.itemMap).forEach(item => {
                                        if (!item.categories.includes(categoryId)) {
                                            return;
                                        }
                                        if (item.types.includes('preset')) {
                                            return;
                                        }
                                        if (item.types.includes('disabled')) {
                                            return;
                                        }
                                        weapons.push({
                                            id: item.id,
                                            name: this.locales.en[item.name],
                                        });
                                    });
                                    return weapons;
                                }, []);
                            }
                            if (obj.notWearing) {
                                obj.notWearing = obj.notWearing.reduce((notWearing, item) => {
                                    const ids = this.getItemsIdsIfCategory(item.id);
                                    for (const id of ids) {
                                        if (notWearing.some(i => i.id === id)) {
                                            continue;
                                        }
                                        notWearing.push({
                                            id,
                                            name: this.itemResults.get(id).name,
                                        });
                                    }
                                    if (ids.length === 0 && !notWearing.some(i => i.id === item.id)) {
                                        notWearing.push(item);
                                    }
                                    return notWearing;
                                }, []);
                            }
                        }
                        if (obj.item && !obj.items) {
                            obj.items = [obj.item];
                        }
                        this.addMapFromDescription(obj);
                    }
                    for (const skillReward of quest.finishRewards.skillLevelReward) {
                        this.addTranslation(skillReward.name);
                    }
                    quests.Task.push(quest);
                } catch (error) {
                    this.logger.error(error);
                    this.addJobSummary(`${this.locales.en[quest.name]} ${questId}\n${error.stack}`, 'Error Adding Missing Quest');
                }
            }

            this.questMode = 'story';
            for (const ch of this.storyChapters) {
                const chapterId = ch.ChapterId;
                if (!this.locales.en[`${chapterId} name`]) {
                    this.logger.warn(`Skipping chapter ${chapterId}; no name found`);
                    continue;
                }
                const chapter = {
                    id: chapterId,
                    name: this.addTranslation(`${chapterId} name`),
                    _name: this.getTranslation(`${chapterId} name`),
                    taskRequirements: [],
                    traderRequirements: [],
                    tasks: [],
                };
                quests.Story.push(chapter);
                const chapterData = this.rawQuestData[chapterId];
                if (!chapterData) {
                    this.logger.warn(`Skipping chapter ${chapterId}; chapter task found`);
                    continue;
                }
                this.logger.log(`Processing story chapter ${this.getTranslation(`${chapterId} name`)}`);
                this.loadStartConditions(chapter, chapterData);
                for (const req of this.sortObjectives(chapterData.conditions.AvailableForFinish)) {
                    if (req.conditionType === 'Quest') {
                        const storyTask = this.rawQuestData[req.target];
                        if (!storyTask) {
                            this.logger.warn(`Skipping story task ${req.target}, quest not found`);
                            continue;
                        }
                        this.addQuestLocalizations(storyTask);
                        const formattedTask = await this.formatRawQuest(storyTask, {chapter: chapterId});
                        chapter.tasks.push(formattedTask);
                    } else {
                        this.logger.log(`Weird finish condition type for ${req.id}: ${req.conditionType}`)
                    }
                }
            }

            for (const changedId in this.changedQuests) {
                if (!this.changedQuests[changedId].objectiveIdsChanged) {
                    continue;
                }
                if (Object.keys(this.changedQuests[changedId].objectiveIdsChanged).length > 0) {
                    this.logger.warn(`Changed quest ${changedId} has unused objectiveIdsChanged`);
                }
            }

            for (const task of quests.Task) {
                const rewardCategory = [
                    'startRewards',
                    'finishRewards',
                    'failureOutcome',
                ];
                const rewardTypes = [
                    'traderStanding',
                    'items',
                    'offerUnlock',
                    'skillLevelReward',
                    'traderUnlock',
                    'craftUnlock',
                    'achievement',
                    'customization',
                ];
                for (const category of rewardCategory) {
                    if (!task[category]) {
                        task[category] = {};
                    }
                    for (const r of rewardTypes) {
                        if (!task[category][r]) {
                            task[category][r] = [];
                        }
                    }
                }
            }

            // quest pools may only list quests that are in the output, as tasks or story tasks
            const outputQuestIds = new Set([
                ...quests.Task.map(t => t.id),
                ...quests.Story.flatMap(chapter => chapter.tasks.map(t => t.id)),
            ]);
            const filterQuestPool = (pool, owner) => {
                if (pool.type !== 'questPool') {
                    return;
                }
                pool.quests = pool.quests.filter(id => outputQuestIds.has(id));
                if (pool.weights) {
                    pool.weights = Object.fromEntries(Object.entries(pool.weights).filter(([id]) => pool.quests.includes(id)));
                    if (!Object.keys(pool.weights).length) {
                        delete pool.weights;
                    }
                }
                if (!pool.quests.length) {
                    this.logger.warn(`Quest pool ${pool.id} of ${this.getTranslation(owner.name)} ${owner.id} has no valid quests`);
                }
            };
            const filterQuestPools = (owner) => {
                for (const field of ['objectives', 'failConditions', 'otherRequirements']) {
                    owner[field]?.forEach(pool => filterQuestPool(pool, owner));
                }
            };
            for (const chapter of quests.Story) {
                filterQuestPools(chapter);
                chapter.tasks.forEach(filterQuestPools);
            }

            // filter out invalid task ids
            for (const task of quests.Task) {
                //task.taskRequirements = task.taskRequirements.filter(req => quests.Task.some(t => t.id === req.task));
                task.failConditions = task.failConditions.filter(obj => {
                    if (obj.type !== 'taskStatus') {
                        return true;
                    }
                    return quests.Task.some(t => t.id === obj.task);
                });
                task.objectives = task.objectives.filter(obj => {
                    if (obj.type !== 'taskStatus') {
                        return true;
                    }
                    return quests.Task.some(t => t.id === obj.task);
                });
                filterQuestPools(task);

                // get old tarkovdata quest ids
                for (const tdQuest of this.tdQuests) {
                    if (task.id == tdQuest.gameId || this.getTranslation(task.name) === tdQuest.title) {
                        task.tarkovDataId = tdQuest.id;
                        break;
                    }
                }
            }
            
            // validate task requirements

            quests.Task = this.filterOutQuestsWithMissingPrecursor(quests.Task);

            const getMinPlayerLevelForTraderLevel = (traderId, traderLevel) => {
                const trader = this.rawTraders.find(t => t._id === traderId);
                if (!trader) {
                    return 0;
                }
                const tLevel = trader.loyaltyLevels[traderLevel-1];
                if (!tLevel) {
                    return 0;
                }
                return tLevel.minLevel;
            };
            const getQuestMinLevel = (questId, isPrereq = false) => {
                const quest = quests.Task.find(q => q.id === questId);
                if (!quest) {
                    return 0;
                }
                let actualMinLevel = quest.minPlayerLevel;
                for (const req of quest.traderRequirements) {
                    if (req.requirementType !== 'level') {
                        continue;
                    }
                    const traderMinPlayerLevel = getMinPlayerLevelForTraderLevel(req.trader_id, req.level);
                    if (traderMinPlayerLevel > actualMinLevel) {
                        actualMinLevel = traderMinPlayerLevel;
                    }
                }
                if (isPrereq) {
                    for (const obj of quest.objectives) {
                        if (obj.type !== 'traderLevel') {
                            continue;
                        }
                        const traderMinPlayerLevel = getMinPlayerLevelForTraderLevel(obj.trader_id, obj.level);
                        if (traderMinPlayerLevel > actualMinLevel) {
                            actualMinLevel = traderMinPlayerLevel;
                        }
                    }
                }
                for (const req of quest.taskRequirements) {
                    const reqMinLevel = getQuestMinLevel(req.task, true);
                    if (reqMinLevel > actualMinLevel) {
                        actualMinLevel = reqMinLevel;
                    }
                }
                return actualMinLevel;
            };

            const filteredPrerequisiteTasks = {};
            const normalizedNames = {};
            for (const quest of quests.Task) {
                const nameForNormalization = this.locales.en[quest.name] ?? this.getTranslation(quest.name);
                quest.normalizedName = this.normalizeName(nameForNormalization)+(quest.factionName !== 'Any' ? `-${this.normalizeName(quest.factionName)}` : '');
                if (!normalizedNames[quest.normalizedName]) {
                    normalizedNames[quest.normalizedName] = 1;
                } else {
                    normalizedNames[quest.normalizedName]++;
                }
                if (normalizedNames[quest.normalizedName] > 1) {
                    quest.normalizedName = `${quest.normalizedName}-${normalizedNames[quest.normalizedName]}`;
                }

                /*const removeReqs = [];
                for (const req of quest.taskRequirements) {
                    const questIncluded = quests.Task.some(q => q.id === req.task);
                    if (questIncluded) {
                        continue;
                    }
                    this.logger.warn(`${this.locales.en[quest.name]} (${quest.id}) task requirement ${req.name} (${req.task}) is not a valid task`);
                    removeReqs.push(req.task);
                }
                quest.taskRequirements = quest.taskRequirements.filter(req => !removeReqs.includes(req.task));*/

                quest.minPlayerLevel = getQuestMinLevel(quest.id);

                const trader = this.traders.find(t => t.normalizedName === quest.normalizedName);
                const map = this.maps.find(m => m.normalizedName === quest.normalizedName);
                let wikiLinkSuffix = '';
                if (trader || map) {
                    wikiLinkSuffix = '_(quest)';
                }
                const questName = this.getTranslation(quest.name);
                if (questName === 'New Beginning') {
                    wikiLinkSuffix = '_(Prestige_1)';
                    if (quest.requiredPrestige) {
                        const prestige = this.prestige.find(p => p.id === quest.requiredPrestige);
                        if (prestige) {
                            const prestigeName = this.locales.en[`${prestige.id} name`];
                            if (prestigeName) {
                                const prevPrestige = parseInt(prestigeName.split(' ')[1]);
                                wikiLinkSuffix = `_(Prestige_${prevPrestige+1})`;
                            }
                        }
                    }
                }
                quest.wikiLink = this.getWikiLink(`${questName}${wikiLinkSuffix}`);

                quest.kappaRequired = false;
                quest.lightkeeperRequired = false;

                const earlierTasks = new Set();
                const addEarlier = (id) => {
                    earlierTasks.add(id);
                    quests.Task.find(q => q.id === id)?.taskRequirements.map(req => req.task).forEach(reqId => {
                        earlierTasks.add(reqId);
                        addEarlier(reqId);
                    });
                };
                const requiredIds = quest.taskRequirements.map(req => req.task);
                for (const reqId of requiredIds) {
                    quests.Task.find(q => q.id === reqId).taskRequirements.forEach(req => {
                        addEarlier(req.task);
                    });
                }
                for (const reqId of requiredIds) {
                    if (quest.keepAllTaskRequirements) {
                        break;
                    }
                    if (earlierTasks.has(reqId)) {
                        //const requiredTask = quests.Task.find(q => q.id === reqId);
                        //this.logger.warn(`${this.locales.en[quest.name]} ${quest.id} required task ${this.locales.en[requiredTask.name]} ${requiredTask.id} is a precursor to another required task`);
                        quest.taskRequirements = quest.taskRequirements.filter(req => req.task !== reqId); 
                        if (!(quest.id in filteredPrerequisiteTasks)) {
                            filteredPrerequisiteTasks[quest.id] = 0;
                        }
                        filteredPrerequisiteTasks[quest.id]++;
                    }
                }
                delete quest.keepAllTaskRequirements;

                // add locations for zones and quest items
                for (const obj of quest.objectives) {
                    this.getObjectiveZones(obj);
                }
                for (const obj of quest.failConditions) {
                    this.getObjectiveZones(obj);
                }

                // add objective maps from extracts
                for (const obj of quest.objectives) {
                    if (obj.type !== 'extract' || !obj.exitName) {
                        continue;
                    }
                    let mapId = this.getMapFromExtractName(obj.exitName) || extractMap[obj.exitName];
                    if (mapId && !obj.map_ids.includes(mapId)) {
                        obj.map_ids.push(mapId);
                    } else if (!mapId) {
                        this.logger.warn(`${quest.name} objective ${obj.id} has no known map for extract ${obj.exitName}`);
                    }
                }
        
                // add lighthouse map if turning in items to Lightkeeper
                if (quest.trader === '638f541a29ffd1183d187f57') {
                    for (const obj of quest.objectives) {
                        if (obj.type.startsWith('give') && !obj.map_ids.includes('5704e4dad2720bb55b8b4567')) {
                            obj.map_ids.push('5704e4dad2720bb55b8b4567');
                        }
                    }
                }
                this.addNeededKeys(quest);
                
                const imageLink = await this.getTaskImageLink(quest);
                if (imageLink) {
                    quest.taskImageLink = imageLink;
                } else {
                    quest.taskImageLink = `https://${cloudflare.buckets.images.domain}/unknown-task.webp`;
                    missingImages.add(quest.id);
                }

                for (const obj of quest.objectives) {
                    if (!obj.locale_map) {
                        continue;
                    }
                    for (const key of Object.values(obj.locale_map)) {
                        this.addTranslation(key);
                    }
                    delete obj.locale_map;
                }
            }
            if (Object.keys(filteredPrerequisiteTasks).length > 0) {
                this.logger.warn('Filtered out redundant prerequisite tasks:');
                for (const questId in filteredPrerequisiteTasks) {
                    const quest = quests.Task.find(q => q.id === questId);
                    this.logger.log(`${this.locales.en[quest.name]} ${questId}: ${filteredPrerequisiteTasks[questId]}`);
                }
            }

            const neededForKappa = new Set();
            const neededForLightkeeper = new Set();
            const addPreviousRequirements = (neededSet, taskId, hardRequired) => {
                if (hardRequired) {
                    neededSet.add(taskId);
                }
                const task = quests.Task.find(task => task.id === taskId);
                if (!task) {
                    this.logger.warn(`Task ${taskId} not found for previous requirements`);
                    return;
                }
                for (const failOn of task.failConditions) {
                    if (failOn.type !== 'taskStatus' || failOn.status[0] !== 'complete') {
                        continue;
                    }
                    neededSet.add(failOn.task);
                }
                for (const req of task.taskRequirements) {
                    //addPreviousRequirements(neededSet, req.task, req.status.length === 1 && req.status[0] === 'complete');
                    addPreviousRequirements(neededSet, req.task, true);
                }
            };
            addPreviousRequirements(neededForKappa, '5c51aac186f77432ea65c552', true);
            addPreviousRequirements(neededForLightkeeper, '625d7005a4eb80027c4f2e09', true);
            for (const task of quests.Task) {
                if (neededForKappa.has(task.id)) {
                    task.kappaRequired = true;
                }
                if (neededForLightkeeper.has(task.id)) {
                    task.lightkeeperRequired = true;
                }

                // sort task requirements by the minimum level required for each
                task.taskRequirements.sort((a, b) => {
                    const taskA = quests.Task.find(q => q.id === a.task);
                    const taskB = quests.Task.find(q => q.id === b.task);
                    return taskA.minPlayerLevel - taskB.minPlayerLevel;
                });

                task.traderLevelRequirements = task.traderRequirements.filter(req => req.requirementType === 'level');
            }

            // sort all tasks so lowest level tasks are first
            quests.Task = quests.Task.sort((taskA,taskB) => {
                let aMinLevel = taskA.minPlayerLevel;
                let bMinLevel = taskB.minPlayerLevel;
                if (!aMinLevel) {
                    aMinLevel = 100;
                }
                if (!bMinLevel) {
                    bMinLevel = 100;
                }
                if (aMinLevel === bMinLevel) {
                    aMinLevel = taskA.taskRequirements.reduce((totalMinLevel, req) => {
                        const reqTask = quests.Task.find(q => q.id === req.task);
                        totalMinLevel += reqTask.minPlayerLevel;
                        return totalMinLevel;
                    }, aMinLevel);
                    bMinLevel = taskB.taskRequirements.reduce((totalMinLevel, req) => {
                        const reqTask = quests.Task.find(q => q.id === req.task);
                        totalMinLevel += reqTask.minPlayerLevel;
                        return totalMinLevel;
                    }, bMinLevel);
                }
                return aMinLevel - bMinLevel;
            });

            for (const id in this.questItems) {
                if (this.items[id]) {
                    //all quest items have a yellow background
                    //questItems[id].backgroundColor = items[id]._props.BackgroundColor;
                    this.questItems[id].width = this.items[id]._props.Width;
                    this.questItems[id].height = this.items[id]._props.Height;
                    this.questItems[id].name = this.addTranslation(`${id} Name`);
                    this.questItems[id].shortName = this.addTranslation(`${id} ShortName`);
                    this.questItems[id].description = this.addTranslation(`${id} Description`);
                }
                if (questItemMap.has(id)) {
                    const itemData = questItemMap.get(id);
                    if (!itemData.image_8x_link) {
                        try {
                            const image = await this.fenceFetchImage(`/item-image/${id}`);
                            await createAndUploadFromSource(image, id);
                            this.logger.success(`Created ${id} quest item images`);
                        } catch (error) {
                            this.logger.error(`Error creating ${id} quest item images ${error}`);
                        }
                    }
                    this.questItems[id].iconLink = itemData.icon_link || 'https://assets.tarkov.dev/unknown-item-icon.jpg';
                    this.questItems[id].gridImageLink = itemData.grid_image_link || 'https://assets.tarkov.dev/unknown-item-grid-image.jpg';
                    this.questItems[id].baseImageLink = itemData.base_image_link || 'https://assets.tarkov.dev/unknown-item-base-image.png';
                    this.questItems[id].inspectImageLink = itemData.image_link || 'https://assets.tarkov.dev/unknown-item-inspect.webp';
                    this.questItems[id].image512pxLink = itemData.image_512_link || 'https://assets.tarkov.dev/unknown-item-512.webp';
                    this.questItems[id].image8xLink = itemData.image_8x_link || 'https://assets.tarkov.dev/unknown-item-512.webp';
                } else {
                    this.logger.warn(`Quest item ${id} not found in DB`);
                }
                this.questItems[id].normalizedName = this.normalizeName(this.locales.en[this.questItems[id].name]);
            }

            quests.QuestItem = this.questItems;

            quests.Quest = await this.jobManager.runJob('update-quests-legacy', {data: this.tdQuests, parent: this});

            quests.Achievement = await Promise.all(this.achievements.map(a => this.processAchievement(a)));

            quests.Prestige = [];
            if (gameMode.name !== 'pvp-season') {
                quests.Prestige = await Promise.all(this.prestige.map((p, i) => this.processPrestige(p, i)));;
            }

            quests.locale = this.kvData.locale;

            let kvName = this.kvName;
            if (gameMode.name !== 'regular') {
                kvName += `_${gameMode.name}`;
            }
            await this.cloudflarePut(quests, kvName);
            await this.updateStaticApi(quests, gameMode.name);

            this.logger.success(`Finished processing ${quests.Task.length} quests`);
        }

        if (missingImages.size > 0) {
            this.logger.warn(`${missingImages.size} quests are missing images`);
        }
        await fs.writeFile('./cache/quests_missing_images.json', JSON.stringify([...missingImages], null, 4));

        return allQuests;
    }

    getQuestItemLocations = (questItemId, objectiveId) => {
        const foundItems = [];
        const forceMap = forceObjectiveMap[objectiveId];
        const spawnsPerMap = {};
        // first we get all the spawns we can from the SPT data
        for (const mapId in this.mapLoot) {
            if (!spawnsPerMap[mapId]) {
                spawnsPerMap[mapId] = 0;
            }
            if (forceMap && forceMap !== mapId) {
                continue;
            }
            const spawns = this.mapLoot[mapId].reduce((allSpawns, lootInfo) => {
                if (lootInfo.template.Items.some(lootItem => lootItem._tpl === questItemId)) {
                    allSpawns.push(lootInfo.template.Position);
                }
                return allSpawns;
            }, []);
            if (spawns.length > 0) {
                // track how many spawn points we've found for each map
                spawnsPerMap[mapId] += spawns.length;
                foundItems.push({map: mapId, positions: spawns});
            }
        }
        for (const mapId in this.mapDetails) {
            if (forceMap && forceMap !== mapId) {
                continue;
            }
            const spawns = this.mapDetails[mapId].quest_items.reduce((allSpawns, q) => {
                if (q.id === questItemId) {
                    allSpawns.push(...q.locations ?? [q.location.position]);
                }
                return allSpawns;
            }, []);
            if (spawns.length === 0) {
                // we didn't find any spawns, so move on
                continue;
            }
            if (spawnsPerMap[mapId] === 1) {
                // this item only had one spawn in the SPT data, so we should replace
                foundItems.find(s => s.map === mapId).positions = spawns;
            } else if (!spawnsPerMap[mapId]) {
                // no spawns in SPT data, so we add
                foundItems.push({map: mapId, positions: spawns});
            }
            // if multiple spawns in spt data, we leave it alone
        }
        return foundItems;
    }

    getMapFromExtractName = extractName => {
        for (const mapData of this.maps) {
            for (const exit of this.locations.locations[mapData.id].exits) {
                if (exit.Name === extractName) {
                    return mapData.id;
                }
            }
        }
        return undefined;
    }

    getMapFromTransitName = transitName => {
        for (const mapData of this.maps) {
            if (!this.locations.locations[mapData.id]?.transits) {
                continue;
            }
            for (const transit of this.locations.locations[mapData.id].transits) {
                if (transit.name === transitName) {
                    return mapData.id;
                }
            }
        }
        return undefined;
    }

    getMapFromExtractOrTransitName = exitName => {
        return this.getMapFromExtractName(exitName) ?? this.getMapFromTransitName(exitName);
    }

    getMapFromNameId = nameId => {
        for (const map of this.maps) {
            if (map.nameId === nameId) {
                return map;
            }
        }
        this.logger.error(`Could not find map with nameId ${nameId}`);
        return false;
    }

    getTdLocation = id => {
        for (const name in this.tdMaps) {
            const map = this.tdMaps[name];
            if (map.id === id) return map.locale.en;
        }
    }

    descriptionMentionsMap = desc => {
        if (!desc) return false;
        const onMapRegex = new RegExp(`on (?<mapName>${this.maps.map(m => m.name).join('|')})`);
        //console.log(onMapRegex)
        const match = desc.match(onMapRegex);
        if (match) {
            for(const map of this.maps) {
                if (map.name === match.groups.mapName) {
                    return map;
                }
            }
            this.logger.warn(`Map ${match.groups.mapName} not found in maps`);
        }
        return false;
    }

    addMapFromDescription = obj => {
        if (obj.locationNames.length > 0) return;
        const foundMap = this.descriptionMentionsMap(obj.description);
        if (!foundMap) return;
        obj.locationNames.push(foundMap.name);
        obj.map_ids.push(foundMap.id);
    }

    getRewardItems = async (reward) => {
        if (reward.value > 1) {
            reward.items = reward.items.reduce((rewardItems, current) => {
                if (!current.parentId || rewardItems.some(r => r._id === current.parentId)) {
                    rewardItems.push(current);
                }
                return rewardItems;
            }, []);
        }
        reward.items = reward.items.filter(rewardItem => {
            if (this.itemResults.get(rewardItem._tpl)?.types.includes('quest')) {
                this.logger.warn(`Reward item ${rewardItem._tpl} is a quest item`);
                return false;
            }
            return true;
        });
        if (reward.items.length === 0) {
            return null;
        }
        const rewardData = {
            item: reward.items[0]._tpl,
            item_name: this.locales.en[`${reward.items[0]._tpl} Name`],
            count: reward.items[0].upd?.StackObjectsCount ?? 1,
            contains: [],
            attributes: []
        };
        for (let i = 1; i < reward.items.length; i++) {
            const item = reward.items[i];
            if (item.parentId && this.items[reward.items.find(it => it._id === item.parentId)?._tpl]?._parent === '543be5cb4bdc2deb348b4568') {
                // skip ammo pack contents
                continue;
            }
            if (this.items[item._tpl]._parent === '65649eb40bf0ed77b8044453') {
                // skip built-in armor inserts
                continue;
            }
            if (item._tpl === rewardData.item) {
                rewardData.count += item.upd?.StackObjectsCount ?? 1;
                continue;
            }
            const containedItem = {
                item: item._tpl,
                name: this.locales.en[`${item._tpl} Name`],
                slot: item.slotId,
                count: 1
            };
            if (item.upd) {
                containedItem.count = item.upd.StackObjectsCount;
            }
            const existingItem = rewardData.contains.find(c => c.item === containedItem.item);
            if (existingItem) {
                existingItem.count += containedItem.count;
            } else {
                rewardData.contains.push(containedItem);
            }
        }

        // check if item is armor
        const armorTypes = [
            '5448e54d4bdc2dcc718b4568',
            '5448e5284bdc2dcb718b4567',
        ];
        if (armorTypes.includes(this.items[rewardData.item]?._parent)) {
            // all armors are default presets
            const matchedPreset = Object.values(this.presets).find(preset => {
                return preset?.properties.items[0]._tpl === rewardData.item && preset?.properties.default;
            });
            if (matchedPreset) {
                rewardData.item = matchedPreset.id;
                //rewardData.item_name = matchedPreset.name;
                rewardData.base_item_id = matchedPreset.baseId;
                rewardData.contains = [];
                return rewardData;
            }
        }
        // contains no items, so not a preset
        if (rewardData.contains.length === 0) {
            return rewardData;
        }

        let breakpoint = false;
        let matchedPreset = presetData.findPreset(reward.items.reduce((all, current, currentIndex) => {
            // sometimes the flat item list includes multiple composite items
            // stop adding items after the first
            if (breakpoint) {
                return all;
            }
            if (currentIndex > 0 && !current.parentId) {
                breakpoint = true;
                return all;
            }
            // filter out soft armor inserts
            const bsgItem = this.items[current._tpl];
            if (bsgItem._parent !== '65649eb40bf0ed77b8044453') {
                all.push(current);
            }
            return all;
        }, []));
        /*let matchedPreset = Object.values(this.presets).find(preset => {
            if (!preset) {
                return false;
            }
            if (preset.properties.items[0]._tpl !== rewardData.item) return false;
            if (preset.containsItems.length !== rewardData.contains.length+1) return false;
            for (const part of preset.containsItems) {
                if (part.item.id === preset.baseId) continue;
                if (!rewardData.contains.some(rewardPart => rewardPart.item === part.item.id)) {
                    return false;
                }
            }
            return true;
        });*/

        if (!matchedPreset) {
            try {
                const presetImage = await this.fenceFetchImage('/preset-image', {
                    method: 'POST',
                    body: JSON.stringify(reward),
                });
                matchedPreset = await presetData.addJsonPreset(reward);
                this.addJobSummary(`${matchedPreset.name} ${matchedPreset.id}`, 'Created Preset');
                this.logger.log('Created preset');
                this.logger.log(JSON.stringify(reward, null, 4));
                await createAndUploadFromSource(presetImage, matchedPreset.id);
            } catch (error) {
                this.logger.error(`Error creating JSON preset: ${error.message}`);
            }
        } else {
            // update last_used value of preset
            // calling here ensures that only prior-existing presets
            // are updated instead of updating a newly-created one
            await presetData.presetUsed(matchedPreset.id);
            this.logger.log(`Matched reward preset ${matchedPreset.name}`);
            //this.logger.log(JSON.stringify(matchedPreset, null, 4));
        }

        if (matchedPreset) {
            //this.logger.success('Reward matches preset '+matchedPreset.name);
            rewardData.item = matchedPreset.id;
            rewardData.item_name = matchedPreset.name;
            rewardData.base_item_id = matchedPreset.properties.items[0]._tpl;
            rewardData.contains = presetData.flatItemsToContainedItems(matchedPreset.properties.items);
        } else {
            this.logger.warn('Could not match preset to reward');
            this.logger.log(JSON.stringify(reward, null, 4));
        }
        return rewardData;
    }

    loadRewards = async (questData, rewardsType, sourceRewards) => {
        questData[rewardsType].traderStanding ??= [];
        questData[rewardsType].items ??= [];
        questData[rewardsType].offerUnlock ??= [];
        questData[rewardsType].skillLevelReward ??= [];
        questData[rewardsType].traderUnlock ??= [];
        questData[rewardsType].traderDialogueUnlock ??= [];
        questData[rewardsType].craftUnlock ??= [];
        questData[rewardsType].achievement ??= [];
        questData[rewardsType].customization ??= [];
        questData[rewardsType].locationUnlock ??= [];
        for (const reward of sourceRewards) {
            const ignoreRewardTypes = [
                'NotificationPopup',
                'WebPromoCode',
            ];
            if (ignoreRewardTypes.includes(reward.type)) {
                continue;
            }
            if (reward.type === 'Experience') {
                questData.experience = parseInt(reward.value);
            } else if (reward.type === 'TraderStanding') {
                if (!this.rawTraders.find(t => t._id === reward.target)) {
                    continue;
                }
                questData[rewardsType].traderStanding.push({
                    trader_id: reward.target,
                    name: this.locales.en[`${reward.target} Nickname`],
                    standing: parseFloat(reward.value)
                });
            } else if (reward.type === 'Item') {
                const rewardItems = await this.getRewardItems(reward);
                if (!rewardItems) {
                    continue;
                }
                questData[rewardsType].items.push(rewardItems);
            } else if (reward.type === 'AssortmentUnlock') {
                if (!this.locales.en[`${reward.items[0]._tpl} Name`]) {
                    this.logger.warn(`No name found for unlock item "${reward.items[0]._tpl}" for completion reward ${reward.id} of ${questData.name}`);
                    continue;
                }
                if (!this.rawTraders.find(t => t._id === reward.traderId)) {
                    this.logger.warn(`Invalid trader ${reward.traderId} for offer unlock`);
                    continue;
                }
                let unlock = {
                    id: reward.id,
                    trader_id: reward.traderId,
                    trader_name: this.locales.en[`${reward.traderId} Nickname`],
                    level: reward.loyaltyLevel,
                    /*item_id: reward.items[0]._tpl,
                    item_name: en.templates[reward.items[0]._tpl].Name,
                    item_contains: []*/
                };
                /*for (let i = 1; i < reward.items.length; i++) {
                    const item = reward.items[i];
                    unlock.item_contains.push({
                        id: item._tpl,
                        name: en.templates[item._tpl].Name,
                        slot: item.slotId
                    });
                }*/
                const rewardItems = await this.getRewardItems(reward);
                if (!rewardItems) {
                    continue;
                }
                unlock = {
                    ...unlock,
                    ...rewardItems,
                };
                questData[rewardsType].offerUnlock.push(unlock);
            } else if (reward.type === 'Skill') {
                const skillLevel = {
                    name: this.addTranslation(reward.target, (lang) => {
                        return lang[reward.target] || reward.target;
                    }),
                    level: parseInt(reward.value) / 100,
                };
                questData[rewardsType].skillLevelReward.push(skillLevel);
            } else if (reward.type === 'TraderUnlock') {
                if (!this.rawTraders.find(t => t._id === reward.target)) {
                    continue;
                }
                questData[rewardsType].traderUnlock.push({
                    trader_id: reward.target,
                    trader_name: this.locales.en[`${reward.target} Nickname`]
                });
            } else if (reward.type === 'TraderDialogueUnlock') {
                if (!this.rawTraders.find(t => t._id === reward.target)) {
                    continue;
                }
                questData[rewardsType].traderDialogueUnlock.push(reward.target);
            } else if (reward.type === 'LocationUnlock') {
                questData[rewardsType].locationUnlock.push(reward.target);
            } else if (reward.type === 'ProductionScheme') {
                const station = this.hideout.find(s => s.areaType == reward.traderId);
                if (!station) {
                    this.logger.warn(`Unrecognized hideout area type "${reward.traderId}" for ${rewardsType} reward ${reward.id} of ${questData.name}`);
                    continue;
                }
                const rewardItems = reward.items.reduce((combined, current) => {
                    const existingItem = combined.find(i => i._tpl === current._tpl);
                    if (existingItem) {
                        existingItem.upd.StackObjectsCount += current.upd.StackObjectsCount;
                    } else {
                        combined.push(current);
                    }
                    return combined;
                }, []);
                questData[rewardsType].craftUnlock.push({
                    items: rewardItems.map(item => {
                        return {
                            id: item._tpl,
                            name: this.locales.en[`${item._tpl} Name`],
                            count: item.upd?.StackObjectsCount || 1,
                        }
                    }),
                    station_id: station.id,
                    station_name: station.name,
                    level: reward.loyaltyLevel,
                });
            } else if (reward.type === 'Achievement') {
                questData[rewardsType].achievement.push(reward.target);
            } else if (reward.type === 'CustomizationDirect') {
                const cust = this.getCustomization(reward.target);
                if (!cust) {
                    this.logger.warn(`Unrecognized customization reward "${reward.target}" for ${rewardsType} reward ${reward.id} of ${questData.name}`);
                    continue;
                }
                const customizationType = this.customization[cust._parent]._name;
                if (!this.isValidCustomizationType(cust)) {
                    this.logger.warn(`Invalid customization reward type ${customizationType} for${reward.target} in ${rewardsType} reward ${reward.id} of ${questData.name}`);
                    continue;
                }
                const customizationData = {
                    __typename: 'CustomizationItemBasic',
                    id: reward.target,
                    name: this.getCustomizationName(cust),
                    imageLink: await this.getCustomizationImage(cust),
                    customizationType,
                    customizationTypeName: this.getCustomizationTypeName(cust),
                };
                if (customizationType === 'DogTags') {
                    customizationData.__typename = 'CustomizationItems'
                    customizationData.items = [];
                    if (cust._props.BearTemplateId) {
                        customizationData.items.push(cust._props.BearTemplateId);
                    }
                    if (cust._props.UsecTemplateId) {
                        customizationData.items.push(cust._props.UsecTemplateId);
                    }
                }
                questData[rewardsType].customization.push(customizationData);
            } else if (reward.type === 'Stub') {
                questData[rewardsType].customization.push({
                    __typename: 'CustomizationItemBasic',
                    id: reward.id,
                    name: this.addTranslation('UI/Quest/Reward/StubCaption'),
                    customizationType: 'Stub',
                    customizationTypeName: 'UI/Quest/Reward/StubCaption',
                });
            } else {
                this.logger.warn(`Unrecognized reward type "${reward.type}" for ${rewardsType} ${reward.id} of ${this.locales.en[questData.name] ?? questData.id}`);
            }
        }
    }

    addNeededKeys = (questData) => {
        const neededKeys = this.neededKeys[questData.id];
        if (!neededKeys) {
            return;
        }
        questData.neededKeys = [];
        for (const obj of questData.objectives) {
            if (!neededKeys[obj.id]) {
                continue;
            }
            obj.requiredKeys = neededKeys[obj.id];
            const mapId = obj.map_ids.length > 0 ? obj.map_ids[0] : null;
            for (const neededKey of neededKeys[obj.id]) {
                const newKeys = neededKey.filter(keyId => !questData.neededKeys.some(nk => nk.key_ids.includes(keyId) && nk.map_id === mapId));
                if (newKeys.length === 0) {
                    continue;
                }
                const mapNeeedKeys = questData.neededKeys.find(nk => nk.map_id === mapId);
                if (!mapNeeedKeys) {
                    questData.neededKeys.push({
                        key_ids: newKeys,
                        map_id: mapId,
                    });
                } else {
                    mapNeeedKeys.key_ids.push(...newKeys);
                }
            }
        }
    }

    formatRawQuest = async (quest, options = {}) => {
        const questId = quest._id;
        this.logger.log(`Processing ${this.locales.en[`${questId} name`]} ${questId}`);
        /*if (!en.locations[quest.location]) {
            this.logger.warn(`Could not find location name for ${quest.location} of ${en.quest[questId].name}`);
            continue;
        }*/
        let locationName = 'any';
        let locationId = null;
        if (quest.location !== 'any' && quest.location !== 'marathon') {
            locationName = this.locales.en[`${quest.location} Name`];
            locationId = quest.location;
        }
        const questData = {
            id: questId,
            name: this.addTranslation(`${questId} name`),
            trader: quest.traderId,
            traderName: this.locales.en[`${quest.traderId} Nickname`],
            location_id: locationId,
            locationName: locationName,
            wikiLink: ``,
            minPlayerLevel: 0,
            taskRequirements: [],
            traderLevelRequirements: [],
            traderRequirements: [],
            objectives: [],/*{
                findItem: [],
                findQuestItem: [],
                giveItem: [],
                giveQuestItem: [],
                visit: [],
                extract: [],
                shoot: [],
                mark: [],
                plantItem: [],
                plantQuestItem: [],
                skill: [],
                gunsmith: [],
                traderLevel: [],
                quest: [],
                level: [],
                experience: []
            },*/
            failConditions: [],
            startRewards: {
                traderStanding: [],
                items: [],
                offerUnlock: [],
                skillLevelReward: [],
                traderUnlock: [],
                craftUnlock: [],
                achievement: [],
                customization: [],
            },
            finishRewards: {
                traderStanding: [],
                items: [],
                offerUnlock: [],
                skillLevelReward: [],
                traderUnlock: [],
                craftUnlock: [],
                achievement: [],
                customization: [],
            },
            failureOutcome : {
                traderStanding: [],
                items: [],
                offerUnlock: [],
                skillLevelReward: [],
                traderUnlock: [],
                craftUnlock: [],
                achievement: [],
                customization: [],
            },
            restartable: quest.restartable,
            experience: 0,
            tarkovDataId: undefined,
            factionName: 'Any',
            neededKeys: [],
            availableDelaySecondsMin: 0,
            availableDelaySecondsMax: 0,
        };
        for (const objective of this.sortObjectives(quest.conditions.AvailableForFinish)) {
            const obj = this.formatObjective(questData.id, objective, {type: 'complete'});
            if (!obj) {
                continue;
            }
            questData.objectives.push(obj);
        }
        for (const objective of quest.conditions.Fail) {
            const obj = this.formatObjective(questData.id, objective, {type: 'fail'});
            if (obj) {
                questData.failConditions.push(obj);
            }
        }
        /*for (const req of quest.conditions.AvailableForStart) {
            if (req.conditionType === 'Level') {
                questData.minPlayerLevel = parseInt(req.value);
            } else if (req.conditionType === 'Quest') {
                const questReq = {
                    task: req.target,
                    name: this.locales.en[`${req.target} name`],
                    status: []
                };
                for (const statusCode of req.status) {
                    if (!questStatusMap[statusCode]) {
                        this.logger.warn(`Unrecognized quest status "${statusCode}" for quest requirement ${this.locales.en[req.target]} ${req.target} of ${questData.name}`);
                        continue;
                    }
                    questReq.status.push(questStatusMap[statusCode]);
                }
                questData.taskRequirements.push(questReq);
                if (req.availableAfter && req.availableAfter !== 15) {
                    if (!questData.availableDelaySecondsMin || req.availableAfter < questData.availableDelaySecondsMin) {
                        questData.availableDelaySecondsMin = req.availableAfter;
                    }
                    if (req.availableAfter + req.dispersion > questData.availableDelaySecondsMax) {
                        questData.availableDelaySecondsMax = req.availableAfter + req.dispersion;
                    }
                }
            } else if (req.conditionType === 'TraderLoyalty' || req.conditionType === 'TraderStanding') {
                const requirementTypes = {
                    TraderLoyalty: 'level',
                    TraderStanding: 'reputation',
                };
                questData.traderRequirements.push({
                    id: req.id,
                    trader_id: req.target,
                    name: this.locales.en[`${req.target} Nickname`],
                    requirementType: requirementTypes[req.conditionType],
                    compareMethod: req.compareMethod,
                    value: parseInt(req.value),
                    level: parseInt(req.value),
                });
            } else {
                this.logger.warn(`Unrecognized quest prerequisite type ${req.conditionType} for quest requirement ${req.id} of ${this.locales.en[questData.name]}`)
            }
        }*/
       this.loadStartConditions(questData, quest, options);
        await this.loadRewards(questData, 'finishRewards', quest.rewards.Success);
        await this.loadRewards(questData, 'startRewards', quest.rewards.Started);
        await this.loadRewards(questData, 'failureOutcome', quest.rewards.Fail);
        if (this.questConfig.usecOnlyQuests.includes(questData.id)) {
            questData.factionName = 'USEC';
        } else if (this.questConfig.bearOnlyQuests.includes(questData.id)) {
            questData.factionName = 'BEAR';
        } else if (factionMap[questData.id]) {
            questData.factionName = factionMap[questData.id];
        }
        //if (this.missingQuests[questData.id]) delete this.missingQuests[questData.id];
    
        if (this.changedQuests[questData.id]) {
            if (this.changedQuests[questData.id].propertiesChanged) {
                for (const key of Object.keys(this.changedQuests[questData.id].propertiesChanged)) {
                    /*if (key === 'taskRequirements' && questData.taskRequirements.length > 0) {
                        this.logger.warn(`Overwriting existing task requirements with:`);
                        this.logger.warn(JSON.stringify(this.changedQuests[questData.id].propertiesChanged[key], null, 4));
                    } else if (key === 'taskRequirements' && questData.taskRequirements.length === 0) {
                        this.logger.warn(`Adding missing task requirements`);
                        this.logger.warn(JSON.stringify(this.changedQuests[questData.id].propertiesChanged[key], null, 4));
                    } else {
                        this.logger.warn(`Changing ${key} property to: ${JSON.stringify(this.changedQuests[questData.id].propertiesChanged[key], null, 4)}`);
                    }*/
                    questData[key] = this.changedQuests[questData.id].propertiesChanged[key];
                }
            }
            if (this.changedQuests[questData.id].taskRequirementsAdded) {
                let skippedAdditions = [];
                for (const newReq of this.changedQuests[questData.id].taskRequirementsAdded) {
                    if (questData.taskRequirements.some(req => req.task === newReq.task)) {
                        skippedAdditions.push(newReq)
                        continue;
                    }
                    questData.taskRequirements.push(newReq);
                }
                if (skippedAdditions.length > 0) {
                    this.logger.warn('Manually added task requirements already present');
                    for(const req of skippedAdditions) {
                        console.log(req);
                    }
                }
            }
            if (this.changedQuests[questData.id].taskRequirementsRemoved) {
                const reqsCount = questData.taskRequirements.length;
                questData.taskRequirements = questData.taskRequirements.filter(questReq => {
                    const reqRemoved = this.changedQuests[questData.id].taskRequirementsRemoved.find(req => req.id === questReq.task);
                    /*if (reqRemoved) {
                        this.logger.warn('Removing quest requirement');
                        this.logger.warn(JSON.stringify(questReq, null, 4));
                    }*/
                    return !reqRemoved;
                });
                if (questData.taskRequirements.length === reqsCount) {
                    this.logger.warn('No matching quest requirements to remove');
                    this.logger.warn(JSON.stringify(this.changedQuests[questData.id].taskRequirementsRemoved, null, 4));
                }
            }
            if (this.changedQuests[questData.id].objectivesChanged) {
                for (const objId in this.changedQuests[questData.id].objectivesChanged) {
                    const obj = questData.objectives.find(o => o.id === objId);
                    if (!obj) {
                        this.logger.warn(`Objective ${objId} not found in quest data`);
                        continue;
                    }
                    for (const key of Object.keys(this.changedQuests[questData.id].objectivesChanged[obj.id])) {
                        //this.logger.warn(`Changing objective ${objId} ${key} to ${JSON.stringify(this.changedQuests[questData.id].objectivesChanged[obj.id], null, 4)}`);
                        obj[key] = this.changedQuests[questData.id].objectivesChanged[obj.id][key];
                    }
                }
            }
            if (this.changedQuests[questData.id].objectivesAdded) {
                let addedCount = 0;
                for (const newObj of this.changedQuests[questData.id].objectivesAdded) {
                    if (questData.objectives.some(obj => obj.id === newObj.id)) {
                        continue;
                    }
                    if (!newObj.locale_map) {
                        newObj.locale_map = {};
                    }
                    newObj.locale_map.description = newObj.id;
                    questData.objectives.push(newObj);
                    addedCount++;
                }
                if (addedCount === 0) {
                    this.logger.warn('Manually added objectives already present');
                }
            }
            if (this.changedQuests[questData.id].objectivePropertiesChanged) {
                for (const objId in this.changedQuests[questData.id].objectivePropertiesChanged) {
                    const obj = questData.objectives.find(o => o.id === objId);
                    if (!obj) {
                        continue;
                    }
                    const changes = this.changedQuests[questData.id].objectivePropertiesChanged[objId];
                    for (const propName in changes) {
                        obj[propName] = changes[propName];
                    }
                }
            }
            if (this.changedQuests[questData.id].finishRewardsAdded) {
                //this.logger.warn('Adding finish rewards');
                //this.logger.warn(JSON.stringify(this.changedQuests[questData.id].finishRewardsAdded), null, 4);
                for (const rewardType in this.changedQuests[questData.id].finishRewardsAdded) {
                    for (const reward of this.changedQuests[questData.id].finishRewardsAdded[rewardType]) {
                        if (rewardType === 'offerUnlock' && !this.rawTraders.find(t => t._id === reward.trader_id)) {
                            continue;
                        }
                        reward.contains ??= [];
                        reward.attributes ??= [];
                        questData.finishRewards[rewardType].push(reward);
                    }
                }
            }
            const handleRewardsChanged = (rewardsChanged, rewardsTarget) => {
                for (const rewardType in rewardsChanged) {
                    if (rewardType === 'items') {
                        for (const itemId in rewardsChanged[rewardType]) {
                            const itemReward = rewardsTarget[rewardType].find(r => r.item === itemId);
                            if (!itemReward) {
                                this.logger.error(`Item reward ${itemId} not found for change`);
                                continue;
                            }
                            for (const propertyName in rewardsChanged[rewardType][itemId]) {
                                itemReward[propertyName] = rewardsChanged[rewardType][itemId][propertyName];
                            }
                        }
                        continue;
                    }
                    rewardsTarget[rewardType] = rewardsChanged[rewardType];
                    if (rewardType === 'skillLevelReward') {
                        for (const reward of rewardsTarget[rewardType]) {
                            reward.name = this.addTranslation(reward.name);
                        }
                    }
                    if (rewardType === 'offerUnlock') {
                        for (const reward of rewardsTarget[rewardType]) {
                            reward.contains ??= [];
                            reward.attributes ??= [];
                        }
                    }
                }
            };
            if (this.changedQuests[questData.id].finishRewardsChanged) {
                //this.logger.warn('Changing finish rewards');
                //this.logger.warn(JSON.stringify(this.changedQuests[questData.id].finishRewardsChanged), null, 4);
                handleRewardsChanged(this.changedQuests[questData.id].finishRewardsChanged, questData.finishRewards);
            }
            if (this.changedQuests[questData.id].startRewardsChanged) {
                //this.logger.warn('Changing start rewards');
                //this.logger.warn(JSON.stringify(this.changedQuests[questData.id].startRewardsChanged), null, 4);
                handleRewardsChanged(this.changedQuests[questData.id].startRewardsChanged, questData.startRewards);
            }
            if (this.changedQuests[questData.id].translationKeys) {
                for (const key of this.changedQuests[questData.id].translationKeys) {
                    this.addTranslation(key);
                }
            }
            if (this.changedQuests[questData.id].locale) {
                for (const langCode in this.changedQuests[questData.id].locale) {
                    for (const translationKey in this.changedQuests[questData.id].locale[langCode]) {
                        if (questId === '68ee1c18b4e5bc9a68018cd7') {
                            console.info(langCode, translationKey, this.changedQuests[questData.id].locale[langCode][translationKey]);
                        }
                        this.addTranslation(translationKey, langCode, this.changedQuests[questData.id].locale[langCode][translationKey]);
                    }
                }
            }
        }
        const locationTypes = [
            'visit',
            'findQuestItem',
            'plantItem',
            'mark',
            'shoot',
        ];
        for (const obj of questData.objectives) {
            if (obj.map_ids.length === 0 && locationTypes.includes(obj.type)) {
                if (obj.map_ids.length === 0 && questData.location_id) {
                    obj.locationNames.push(questData.locationName);
                    obj.map_ids.push(questData.location_id);
                }
            }
        }
        return questData;
    }

    formatObjective(questId, objective, options = {}) {
        options.type ??= 'complete';
        if (this.changedQuests[questId]?.objectivesRemoved?.includes(objective.id)) {
            return false;
        }
        if (!objective.id) {
            return false;
        }
        if (options.type !== 'fail' && objective.zoneIds && this.rawQuestData[questId].conditions.Fail?.some(f => (f.zoneIds ?? [f.zoneId]).some(zoneId => objective.zoneIds.includes(zoneId)))) {
            return false;
        }
        let objectiveId = objective.id;
        const changedIds = this.changedQuests[questId]?.objectiveIdsChanged;
        if (changedIds && changedIds[objectiveId]) {
            const objectiveIdChanged = changedIds[objectiveId];
            logger.warn(`Changing objective id ${objectiveId} to ${objectiveIdChanged}`);
            objectiveId = objectiveIdChanged;
        }

        let descriptionKey = objectiveId;
        let hasDescription = !!this.locales.en[descriptionKey];
        if (!hasDescription && objective.questNodeId) {
            descriptionKey = `${objective.questNodeId} questNoteText`;
            hasDescription = !!this.locales.en[descriptionKey];
        }

        const obj = {
            id: objectiveId,
            description: hasDescription ? this.addTranslation(descriptionKey) : this.addTranslation(objectiveId, 'en', ''),
            type: null,
            count: isNaN(objective.value) ? null : parseInt(objective.value),
            optional: Boolean((objective.parentId)),
            locationNames: [],
            map_ids: [],
            zoneKeys: [],
            zoneNames: [],
        };
        if (obj.count === 9999999999) {
            obj.count = 1;
        }
        if (objective.conditionType === 'FindItem' || objective.conditionType === 'HandoverItem' || objective.conditionType === 'SellItemToTrader' || objective.conditionType === 'HasItem') {
            const targetItem = this.items[objective.target[0]];
            let verb = 'give';
            if (objective.conditionType === 'FindItem' || (objective.conditionType === 'HandoverItem' && obj.optional)) {
                verb = 'find';
            }
            if (objective.conditionType === 'SellItemToTrader') {
                verb = 'sell';
            }
            if (objective.conditionType === 'HasItem') {
                verb = 'have';
            }
            obj.item_id = objective.target[0];
            obj.item_name = this.locales.en[`${objective.target[0]} Name`];
            //obj.count = parseInt(objective.value);
            if (!targetItem || targetItem._props.QuestItem) {
                obj.type = `${verb}QuestItem`;
                //obj.questItem = objective.target[0];
                this.questItems[objective.target[0]] = {
                    id: objective.target[0]
                };
                obj.possibleLocations = [];
            } else {
                obj.type = `${verb}Item`;
                obj.item = objective.target[0];
                obj.items = objective.target.filter(id => this.itemResults.has(id) && !this.itemResults.get(id).types.includes('disabled') && !this.itemResults.get(id).types.includes('quest'));
                obj.dogTagLevel = objective.dogtagLevel;
                obj.maxDurability = objective.maxDurability;
                obj.minDurability = objective.minDurability;
                obj.foundInRaid = Boolean(objective.onlyFoundInRaid);
            }
        } else if (objective.conditionType === 'CounterCreator') {
            const counter = objective.counter;
            const ignoreConditions = [
                'ArenaGameMode',
                'ArenaMatchPlace',
                'ArenaPlayerInTeamPlace',
                'Time',
            ];
            for (const cond of counter.conditions) {
                if (ignoreConditions.includes(cond.conditionType)) {
                    continue;
                }
                if (cond.conditionType === 'VisitPlace') {
                    //obj.description = en.quest[questId].conditions[objective.id];
                    obj.zoneKeys.push(cond.target);
                } else if (cond.conditionType === 'Kills' || cond.conditionType === 'Shots') {
                    obj.target = this.locales.en[`QuestCondition/Elimination/Kill/Target/${cond.target}`] || cond.target;
                    //obj.count = parseInt(objective.value);
                    obj.shotType = 'kill';
                    if (cond.conditionType === 'Shots') obj.shotType = 'hit';
                    //obj.bodyParts = [];
                    if (cond.bodyPart) {
                        obj.bodyParts = this.addTranslation(cond.bodyPart.map(part => `QuestCondition/Elimination/Kill/BodyPart/${part}`));
                    }
                    obj.usingWeapon = [];
                    obj.usingWeaponMods = [];
                    obj.distance = null;
                    obj.timeFromHour = null;
                    obj.timeUntilHour = null;
                    if (!obj.wearing) obj.wearing = [];
                    if (!obj.notWearing) obj.notWearing = [];
                    if (!obj.healthEffect) obj.healthEffect = null;
                    obj.enemyHealthEffect = null;
                    if (cond.distance) {
                        obj.distance = cond.distance;
                    }
                    if (cond.weapon) {
                        for (const itemId of cond.weapon) {
                            if (!this.itemMap[itemId] || this.itemMap[itemId].types.includes('disabled')) {
                                //this.logger.warn(`Unrecognized weapon ${itemId} for objective ${obj.id} of ${questData.name}`);
                                continue;
                            }
                            obj.usingWeapon.push({
                                id: itemId,
                                name: this.locales.en[`${itemId} Name`]
                            });
                        }
                    }
                    if (cond.weaponModsInclusive) {
                        for (const modArray of cond.weaponModsInclusive) {
                            const modSet = [];
                            for (const itemId of modArray) {
                                if (!this.locales.en[`${itemId} Name`]) {
                                    this.logger.warn(`Unrecognized weapon mod ${itemId} for objective ${obj.id}`);
                                    continue;
                                }
                                if (!this.itemMap[itemId] || this.itemMap[itemId].types.includes('disabled')) {
                                    this.logger.warn(`Disabled weapon mod ${itemId} for objective ${obj.id}`);
                                    continue;
                                }
                                modSet.push({
                                    id: itemId,
                                    name: this.locales.en[`${itemId} Name`]
                                })
                            }
                            obj.usingWeaponMods.push(modSet);
                        }
                    }
                    if (cond.enemyHealthEffects?.length) {
                        obj.enemyHealthEffect = {
                            ...cond.enemyHealthEffects[0],
                            time: null,
                        };
                        if (cond.enemyHealthEffects[0].bodyParts) {
                            obj.enemyHealthEffect.bodyParts = this.addTranslation(cond.enemyHealthEffects[0].bodyParts.map(part => `QuestCondition/Elimination/Kill/BodyPart/${part}`));
                        }
                        if (cond.enemyHealthEffects[0].effects) {
                            obj.enemyHealthEffect.effects = this.addTranslation(cond.enemyHealthEffects[0].effects.map(eff => {
                                if (eff === 'Stimulator') {
                                    return '5448f3a64bdc2d60728b456a Name';
                                }
                                return eff;
                            }));
                        }
                    }
                    let targetCode = cond.target;
                    obj.targetNames = [this.addMobTranslation(targetCode)];
                    if (cond.savageRole?.length) {
                        const ignoreRoles = [
                            'assault',
                            'cursedAssault',
                            'followerStormtrooper',
                            'followerTest',
                        ];
                        const allowedRoles = cond.savageRole.filter(role => !ignoreRoles.includes(role)).reduce((roles, role) => {
                            const key = this.getMobKey(role);
                            if (!roles.includes(key)) {
                                roles.push(key);
                            }
                            return roles;
                        }, []);
                        if (allowedRoles.length < 1) {
                            allowedRoles.push('savage');
                        }
                        obj.targetLocations = Array.from(allowedRoles.reduce((locs, mob) => {
                            locs = this.getMobMaps(mob, locs)
                            return locs;
                        }, obj.targetLocations));

                        targetCode = allowedRoles[0];
                        obj.targetNames = allowedRoles.map(key => this.addMobTranslation(key));
                    }
                    obj.target = obj.targetNames[0];
                    if (cond.daytime) {
                        obj.timeFromHour = cond.daytime.from;
                        obj.timeUntilHour = cond.daytime.to;
                    }
                } else if (cond.conditionType === 'Location') {
                    for (const loc of cond.target) {
                        if (loc === 'develop') continue;
                        const map = this.getMapFromNameId(loc);
                        if (map) {
                            obj.locationNames.push(map.name);
                            obj.map_ids.push(map.id);
                        } else {
                            this.logger.warn(`Unrecognized map name ${loc} for objective ${obj.id}`);
                        }
                    }
                } else if (cond.conditionType === 'ExitStatus') {
                    obj.exitStatus = this.addTranslation(cond.status.map(this.getExtractStatus));
                } else if (cond.conditionType === 'ExitName') {
                    obj.exitName = this.addTranslation(cond.exitName)
                    if (cond.exitName && obj.map_ids.length === 0) {
                        const mapIdWithExit = this.getMapFromExtractOrTransitName(cond.exitName);
                        if (mapIdWithExit) {
                            obj.map_ids.push(mapIdWithExit);
                        } else {
                            this.logger.warn(`No map found for extract ${cond.exitName}`);
                        }
                    }
                } else if (cond.conditionType === 'Equipment') {
                    if (!obj.wearing) obj.wearing = [];
                    if (!obj.notWearing) obj.notWearing = [];
                    if (cond.equipmentInclusive) {
                        for (const outfit of cond.equipmentInclusive) {
                            const outfitData = [];
                            for (const itemId of outfit) {
                                outfitData.push({
                                    id: itemId,
                                    name: this.locales.en[`${itemId} Name`]
                                });
                            }
                            obj.wearing.push(outfitData);
                        }
                    }
                    if (cond.equipmentExclusive) {
                        for (const outfit of cond.equipmentExclusive) {
                            for (const itemId of outfit) {
                                obj.notWearing.push({
                                    id: itemId,
                                    name: this.locales.en[`${itemId} Name`]
                                });
                            }
                        }
                    }
                } else if (cond.conditionType === 'InZone') {
                    obj.zoneKeys.push(...cond.zoneIds);
                } else if (cond.conditionType === 'Shots') {
                    //already handled with Kills
                } else if (cond.conditionType === 'HealthEffect') {
                    obj.healthEffect = {
                        bodyParts: cond.bodyPartsWithEffects[0].bodyParts,
                        effects: cond.bodyPartsWithEffects[0].effects,
                        time: null,
                    };
                    if (cond.bodyPartsWithEffects[0].bodyParts) {
                        obj.bodyParts = this.addTranslation(cond.bodyPartsWithEffects[0].bodyParts.map(part => `QuestCondition/Elimination/Kill/BodyPart/${part}`));
                        obj.healthEffect.bodyParts = obj.bodyParts;
                    }
                    if (cond.bodyPartsWithEffects[0].effects) {
                        obj.effects = this.addTranslation(cond.bodyPartsWithEffects[0].effects.map(eff => {
                            if (eff === 'Stimulator') {
                                return '5448f3a64bdc2d60728b456a Name';
                            }
                            return eff;
                        }));
                        obj.healthEffect.effects = obj.effects;
                    }
                    if (cond.time) obj.healthEffect.time = cond.time;
                } else if (cond.conditionType === 'UseItem') {
                    obj.useAny = cond.target.filter(id => this.itemMap[id]).reduce((allItems, current) => {
                        if (!allItems.includes(current)) {
                            allItems.push(current);
                        }
                        return allItems;
                    }, []);
                    obj.compareMethod = cond.compareMethod;
                    obj.count = cond.value;
                } else if (cond.conditionType === 'LaunchFlare') {
                    obj.useAny = flareColors[conditionFlares[cond.id] ?? 'yellow'];
                    obj.count = 1;
                    obj.compareMethod = '>=';
                    obj.zoneKeys.push(cond.target);
                } else {
                    this.logger.warn(`Unrecognized counter condition type "${cond.conditionType}" for objective ${objective.id}`);
                }
            }
            if (obj.shotType) {
                obj.type = 'shoot';
                obj.playerHealthEffect = obj.healthEffect;
                delete obj.healthEffect;
            } else if (obj.exitStatus) {
                obj.type = 'extract';
            } else if (obj.healthEffect) {
                obj.type = 'experience';
            } else if (obj.useAny) {
                obj.type = 'useItem';
            } else {
                obj.type = 'visit';
            }
        } else if (objective.conditionType === 'PlaceBeacon') {
            obj.type = 'mark';
            obj.item = objective.target[0];
            obj.item_id = objective.target[0];
            obj.item_name = this.locales.en[`${objective.target[0]} Name`];
            obj.zoneKeys = [...objective.zoneIds];
        } else if (objective.conditionType === 'LeaveItemAtLocation') {
            obj.count = parseInt(objective.value);
            obj.zoneKeys = [...objective.zoneIds];
            if (this.items[objective.target[0]]._props.QuestItem) {
                obj.type = 'plantQuestItem';
                obj.item_id = objective.target[0];
                this.questItems[objective.target[0]] = {
                    id: objective.target[0]
                };
            } else {
                obj.type = 'plantItem';
                obj.item = objective.target[0];
                obj.items = objective.target.filter(id => this.itemResults.has(id) && !this.itemResults.get(id).types.includes('disabled'));
                obj.item_name = this.locales.en[`${objective.target[0]} Name`];
                obj.dogTagLevel = 0;
                obj.maxDurability = 100;
                obj.minDurability = 0;
                obj.foundInRaid = false;
            }
        } else if (objective.conditionType === 'Skill') {
            obj.type = 'skill';
            obj.skillLevel = {
                name: this.addTranslation(objective.target),
                level: objective.value,
            };
        } else if (objective.conditionType === 'WeaponAssembly') {
            obj.type = 'buildWeapon';
            obj.item = objective.target[0];
            obj.item_name = this.locales.en[`${objective.target[0]} Name`];
            objective.ergonomics.value = parseInt(objective.ergonomics.value);
            objective.recoil.value = parseInt(objective.recoil.value);
            obj.attributes = [
                {
                    name: 'accuracy',
                    requirement: objective.baseAccuracy
                },
                {
                    name: 'durability',
                    requirement: objective.durability
                },
                {
                    name: 'effectiveDistance',
                    requirement: objective.effectiveDistance
                },
                {
                    name: 'ergonomics',
                    requirement: objective.ergonomics
                },
                {
                    name: 'height',
                    requirement: objective.height
                },
                {
                    name: 'magazineCapacity',
                    requirement: objective.magazineCapacity
                },
                {
                    name: 'muzzleVelocity',
                    requirement: objective.muzzleVelocity
                },
                {
                    name: 'recoil',
                    requirement: objective.recoil
                },
                {
                    name: 'weight',
                    requirement: objective.weight
                },
                {
                    name: 'width',
                    requirement: objective.width
                }
            ];
            for (const att of obj.attributes) {
                att.requirement.value = parseFloat(att.requirement.value);
            }
            /*obj.accuracy = objective.baseAccuracy;
            obj.durability = objective.durability;
            obj.effectiveDistance = objective.effectiveDistance;
            obj.ergonomics = objective.ergonomics;
            obj.height = objective.height;
            obj.magazineCapacity = objective.magazineCapacity;
            obj.muzzleVelocity = objective.muzzleVelocity;
            obj.recoil = objective.recoil;
            obj.weight = objective.weight;
            obj.width = objective.width;
            obj.ergonomics.value = parseInt(obj.ergonomics.value);
            obj.recoil.value = parseInt(obj.recoil.value);*/
            obj.containsAll = [];
            obj.containsOne = [];
            obj.containsCategory = [];
            for (const itemId of objective.containsItems) {
                obj.containsAll.push({
                    id: itemId,
                    name: this.locales.en[`${itemId} Name`]
                });
            }
            for (const itemId of objective.hasItemFromCategory) {
                if (this.itemMap[itemId] && this.itemMap[itemId].types.includes('disabled')) {
                    continue;
                }
                obj.containsCategory.push({
                    id: itemId,
                    name: this.locales.en[`${itemId} Name`]
                });
                Object.values(this.itemMap).forEach(item => {
                    if (item.categories.includes(itemId)) {
                        obj.containsOne.push({
                            id: item.id,
                            name: item.name
                        });
                    }
                });
            }
        } else if (objective.conditionType === 'TraderLoyalty') {
            obj.type = 'traderLevel';
            obj.trader_id = objective.target;
            obj.trader_name = this.locales.en[`${objective.target} Nickname`];
            obj.level = objective.value;
        } else if (objective.conditionType === 'TraderStanding') {
            obj.type = 'traderStanding';
            obj.trader_id = objective.target;
            obj.trader_name = this.locales.en[`${objective.target} Nickname`];
            obj.compareMethod = objective.compareMethod;
            obj.value = objective.value;
        } else if (objective.conditionType === 'VisitPlace') {
            obj.type = 'visit';
        } else if (objective.conditionType === 'Quest') {
            obj.type = 'taskStatus';
            obj.task = objective.target;
            obj.quest_name = this.locales.en[`${objective.target} name`];
            obj.status = [];
            for (const statusCode of objective.status) {
                if (!questStatusMap[statusCode]) {
                    this.logger.warn(`Unrecognized quest status "${statusCode}" for quest objective ${this.locales.en[`${req.target}`]} ${req.target}`);
                    continue;
                }
                obj.status.push(questStatusMap[statusCode]);
            }
        } else if (objective.conditionType === 'Level') {
            obj.type = 'playerLevel';
            obj.playerLevel = parseInt(objective.value);
        } else if (objective.conditionType === 'HideoutArea') {
            obj.type = 'hideoutStation';
            const hideoutStation = this.hideout.find(s => s.areaType === objective.areaType);
            if (!hideoutStation) {
                this.logger.warn(`Could not find hideout station of type ${objective.areaType}`);
                return;
            }
            obj.station = hideoutStation.id;
            obj.stationLevel = objective.value;
        } else if (objective.conditionType === 'GlobalVariableValue') {
            const gvObj = this.getGlobalVariableObjective(objective.target) ??
                this.getQuestPool(objective.target, objective.value, objective.compareMethod, questId);
            if (gvObj) {
                Object.assign(obj, gvObj);
            } else {
                this.logger.warn(`Objective ${objective.id} is GlobalVariableValue ${objective.target} ${objective.compareMethod} ${objective.value}`);
                obj.type = 'globalVariable';
                obj.globalVariable = {
                    value: objective.value,
                    compareMethod: objective.compareMethod,
                    id: objective.target,
                };
            }
        } else if (objective.conditionType === 'CompletableItem') {
            obj.type = 'studyItems';
            obj.items = [objective.target];
        } else if (objective.conditionType === 'LocationTrigger') {
            obj.type = 'visit';
            obj.zoneKeys.push(objective.target);
        } else {
            this.logger.warn(`Unrecognized type "${objective.conditionType}" for objective ${objective.id}`);
            return;
        }
        if (obj.zoneKeys.length > 0) {
            const reducedZones = obj.zoneKeys.reduce((reducedKeys, key) => {
                if (!this.locales.en[key]) {
                    if (obj.type === 'shoot' || obj.type === 'extract' || obj.type === 'useItem') {
                        this.logger.warn(`No translation for zone ${key} for objective ${objective.id}`);
                    }
                    return reducedKeys;
                }
                if (!reducedKeys.some(savedKey => this.locales.en[savedKey] === this.locales.en[key])) {
                    reducedKeys.push(key);
                }
                return reducedKeys;
            }, []);
            obj.zoneNames = this.addTranslation(reducedZones);
        } else {
            delete obj.zoneKeys;
        }
        this.addMapFromDescription(obj);
        return obj;
    }

    loadStartConditions(questData, quest, options = {}) {
        const startConditions = structuredClone(quest.conditions.AvailableForStart);
        for (const cond of quest.conditions.AutoStart ?? []) {
            let duplicate;
            if (cond.conditionType === 'CompletableItem') {
                duplicate = startConditions.some(c => c.target === cond.target);
            }
            if (duplicate) {
                continue;
            }
            startConditions.push(cond);
        }
        questData.taskRequirements ??= [];
        questData.traderRequirements ??= [];
        questData.otherRequirements ??= [];
        for (const req of startConditions) {
            if (req.conditionType === 'Level') {
                questData.minPlayerLevel = parseInt(req.value);
            } else if (req.conditionType === 'Quest') {
                if (req === options.chapter && req.status.includes(2)) {
                    continue;
                }
                const questReq = {
                    task: req.target,
                    name: this.locales.en[`${req.target} name`],
                    status: []
                };
                for (const statusCode of req.status) {
                    if (!questStatusMap[statusCode]) {
                        this.logger.warn(`Unrecognized quest status "${statusCode}" for quest requirement ${this.locales.en[req.target]} ${req.target} of ${questData.name}`);
                        continue;
                    }
                    questReq.status.push(questStatusMap[statusCode]);
                }
                questData.taskRequirements.push(questReq);
                if (req.availableAfter && req.availableAfter !== 15) {
                    if (!questData.availableDelaySecondsMin || req.availableAfter < questData.availableDelaySecondsMin) {
                        questData.availableDelaySecondsMin = req.availableAfter;
                    }
                    if (req.availableAfter + req.dispersion > questData.availableDelaySecondsMax) {
                        questData.availableDelaySecondsMax = req.availableAfter + req.dispersion;
                    }
                }
            } else if (req.conditionType === 'TraderLoyalty' || req.conditionType === 'TraderStanding') {
                const requirementTypes = {
                    TraderLoyalty: 'level',
                    TraderStanding: 'reputation',
                };
                questData.traderRequirements.push({
                    id: req.id,
                    trader_id: req.target,
                    name: this.locales.en[`${req.target} Nickname`],
                    requirementType: requirementTypes[req.conditionType],
                    compareMethod: req.compareMethod,
                    value: parseInt(req.value),
                    level: parseInt(req.value),
                });
            } else if (req.conditionType === 'CompletableItem') {
                questData.otherRequirements.push({
                    id: req.id,
                    type: 'studyItems',
                    items: [req.target],
                });
            } else if (req.conditionType === 'GlobalVariableValue') {
                const gvObj = this.getGlobalVariableObjective(req.target) ??
                    this.getQuestPool(req.target, req.value, req.compareMethod, questData.id);
                if (gvObj) {
                    questData.otherRequirements.push({
                        id: req.id,
                        ...gvObj,
                    });
                    continue;
                }
                questData.otherRequirements.push({
                    id: req.id,
                    type: 'globalVariable',
                    variableId: req.target,
                    compareMethod: req.compareMethod,
                    value: req.value,
                });
            } else {
                this.logger.warn(`Unrecognized quest prerequisite type ${req.conditionType} for quest requirement ${req.id} of ${this.locales.en[questData.name]}`)
            }
        }
    }

    sortObjectives(objectives) {
        const parentIds = objectives.filter(parent => objectives.some(objective => objective.visibilityConditions?.find(cond => cond.target === parent.id))).map(objective => objective.id);
        const getIndex = (objectiveId) => {
            const obj = objectives.find(o => o.id === objectiveId);
            let ind = obj.index;
            const isParent = parentIds.includes(obj.id);
            if (isParent) {
                ind -= 100;
            }
            if (obj.parentId) {
                const parentIndex = getIndex(obj.parentId);
                ind = parentIndex + ((ind + 1) / 10);
            }
            return ind;
        };
        return objectives.sort((a, b) => {
            const ind = {
                a: {
                    index: a.index,
                    parent: a.parentId,
                    objective: a,
                },
                b: {
                    index: b.index,
                    parent: b.parentId,
                    objective: b,
                },
            };
            for (const i in ind) {
                ind[i].index = getIndex(ind[i].objective.id);
            }
            return ind.a.index - ind.b.index;
        });
    }

    getGlobalVariableTraderDialogue(id) {
        const traders = [];
        for (const trader of this.globalVariables.traders) {
            if (trader.ids.includes(id)) {
                traders.push(trader.id);
            }
        }
        return traders;
    }

    // A global variable counted from completed quests (questVariables.json),
    // as "complete value of these quests". The owning quest is left out, since
    // it can't count toward its own requirement. Returns undefined when there
    // are no quests to list, so the caller falls back to a plain global variable.
    getQuestPool(variableId, value, compareMethod, ownerId) {
        const variable = this.questVariables?.[variableId];
        if (!variable) {
            return;
        }
        // direct members count once; filler quests count for filler.members
        const questWeights = new Map(Object.keys(variable.quests ?? {}).map(id => [id, 1]));
        for (const filler of variable.fillers ?? []) {
            const weight = parseInt(filler.members ?? 1);
            for (const id of filler.quests ?? []) {
                questWeights.set(id, Math.max(questWeights.get(id) ?? 0, weight));
            }
        }
        questWeights.delete(ownerId);
        if (!questWeights.size) {
            return;
        }
        if (compareMethod !== '>=') {
            this.logger.warn(`Quest variable ${variableId} uses unexpected compare method ${compareMethod}`);
        }
        const pool = {
            type: 'questPool',
            value: parseInt(value),
            compareMethod,
            quests: [...questWeights.keys()],
            variableId: variableId,
        };
        // only quests that count for more than 1 are listed
        const weights = Object.fromEntries([...questWeights].filter(([, weight]) => weight !== 1));
        if (Object.keys(weights).length) {
            pool.weights = weights;
        }
        return pool;
    }

    getGlobalVariableObjective(id) {
        const manualObjective = this.globalVariables.manual[id];
        if (manualObjective) {
            return manualObjective;
        }
        const traderDialogue = this.getGlobalVariableTraderDialogue(id);
        if (traderDialogue.length) {
            return {
                type: 'dialogue',
                traders: traderDialogue,
            }
        }
    }

    async processAchievement(ach) {
        return {
            id: ach.id,
            name: this.addTranslation(`${ach.id} name`),
            normalizedName: this.normalizeName(this.getTranslation(`${ach.id} name`)),
            description: this.addTranslation(`${ach.id} description`),
            hidden: ach.hidden,
            side: this.addTranslation(ach.side),
            normalizedSide: this.normalizeName(this.getTranslation(ach.side)),
            rarity: this.addTranslation(`Achievements/Tab/${ach.rarity}Rarity`),
            normalizedRarity: this.normalizeName(this.getTranslation(`Achievements/Tab/${ach.rarity}Rarity`)),
            playersCompletedPercent: this.achievementStats[ach.id] || 0,
            adjustedPlayersCompletedPercent: parseFloat((((this.achievementStats[ach.id] || 0) / this.achievementStats['65141c30ec10ff011f17cc3b']) * 100).toFixed(2)),
            imageLink: await this.retrieveImage({
                filename: `achievement-${ach.id}-icon.webp`,
                fetch: async () => {
                    try {
                        const [backplate, frame, icon] = await Promise.all([
                            this.fenceFetch(`/achievement/backplate/${ach.rarity.toLowerCase()}`).then(res => res.arrayBuffer()).then(buffer => sharp(buffer)),
                            this.fenceFetch(`/achievement/frame/${ach.rarity.toLowerCase()}`).then(res => res.arrayBuffer()),
                            this.fencePassthrough(ach.imageUrl).then(res => res.arrayBuffer()),
                        ]);
                        const imageBuffer = await backplate.composite([
                            {input: Buffer.from(icon)},
                            {input: Buffer.from(frame)},
                        ]).png().toBuffer();
                        return new Response(imageBuffer, {
                            status: 200,
                            headers: {
                                'Content-Type': 'image/png',
                                'Content-Length': imageBuffer.length.toString(),    
                            },
                        });
                    } catch (error) {
                        return new Response(`Error composing achievement image: ${error.message}`, {
                            status: 500,
                            headers: {
                                'Content-Type': 'text/plain',
                            },
                        });
                    }
                },
            }),
        };
    }

    async processPrestige(prestige, prestigeIndex) {
        const prestigeData = {
            id: prestige.id,
            name: this.addTranslation(`${prestige.id} name`),
            prestigeLevel: prestigeIndex+1,
            conditions: prestige.conditions.map(condition => this.formatObjective(prestige.id, condition, {type: 'prestige'})),
            rewards: {
                traderStanding: [],
                items: [],
                offerUnlock: [],
                skillLevelReward: [],
                traderUnlock: [],
                craftUnlock: [],
                achievement: [],
                customization: [],
            },
            transferSettings: [
                {
                    gridWidth: prestige.transferConfigs.stashConfig.xCellCount,
                    gridHeight: prestige.transferConfigs.stashConfig.yCellCount,
                    itemFilters: {
                        allowedCategories: prestige.transferConfigs.stashConfig.filters.includedItems.filter(id => {
                            return this.items[id]._type === 'Node';
                        }),
                        allowedItems: prestige.transferConfigs.stashConfig.filters.includedItems.filter(id => {
                            if (this.items[id]._type === 'Node') {
                                return false;
                            }
                            const itemFound = this.itemResults.get(id);
                            if (!itemFound) {
                                this.logger.warn(`Prestige transfer allowed item ${id} not found`);
                            }
                            if (itemFound.types.includes('disabled')) {
                                return false;
                            }
                            return !!itemFound;
                        }),
                        excludedItems: prestige.transferConfigs.stashConfig.filters.excludedItems.filter(id => {
                            if (this.items[id]._type === 'Node') {
                                return false;
                            }
                            const itemFound = this.itemResults.get(id);
                            if (!itemFound) {
                                this.logger.warn(`Prestige transfer excluded item ${id} not found`);
                            }
                            if (itemFound.types.includes('disabled')) {
                                return false;
                            }
                            return !!itemFound;
                        }),
                        excludedCategories: prestige.transferConfigs.stashConfig.filters.excludedItems.filter(id => {
                            return this.items[id]._type === 'Node';
                        }),
                    },
                },
                {
                    name: this.addTranslation('arena/career/tabs/skills'),
                    skillType: 'skills',
                    transferRate: parseFloat((1 - prestige.transferConfigs.skillConfig.transferMultiplier).toFixed(2)),
                },
                {
                    name: this.addTranslation('WeaponMastering', (lang) => {
                        return lang['weapon mastering'].replace(/(?<!^|\s)\p{Lu}/gu, substr => {
                            return substr.toLowerCase();
                        });
                    }),
                    skillType: 'mastering',
                    transferRate: parseFloat((1 - prestige.transferConfigs.masteringConfig.transferMultiplier).toFixed(2)),
                },
            ],
        };
        prestigeData.conditions = prestigeData.conditions.filter(condition => {
            if (condition.type !== 'taskStatus') {
                return true;
            }
            return this.Tasks.some(t => t.id === condition.task);
        });
        await this.loadRewards(prestigeData, 'rewards', prestige.rewards);
        for (const reward of prestigeData.rewards.customization) {
            if (reward.customizationType !== 'Stub') {
                continue;
            }
            const rawReward = prestige.rewards.find(r => r.id === reward.id);
            reward.imageLink = await this.retrieveImage({
                filename: `customization-${reward.id}.webp`,
                fetch: () => {
                    return this.fencePassthrough(`https://s3-prod.escapefromtarkov.com/regular${rawReward.illustrationConfig.image}`);
                },
            });
        }
        for (const reward of prestigeData.rewards.customization) {
            if (reward.customizationType !== 'MannequinPose') {
                continue;
            }
            const rawReward = prestige.rewards.find(r => r.target === reward.id);
            reward.imageLink = await this.retrieveImage({
                filename: `customization-${reward.id}.webp`,
                fetch: () => {
                    return this.fencePassthrough(`https://s3-prod.escapefromtarkov.com/regular${rawReward.illustrationConfig.image}`);
                },
            });
        }
        for (const reward of prestigeData.rewards.customization) {
            if (reward.customizationType !== 'EnvironmentUI') {
                continue;
            }
            const rawReward = prestige.rewards.find(r => r.target === reward.id);
            reward.imageLink = await this.retrieveImage({
                filename: `customization-${reward.id}.webp`,
                fetch: () => {
                    return this.fencePassthrough(`https://s3-prod.escapefromtarkov.com/regular${rawReward.illustrationConfig.image}`);
                },
            });
        }
        prestigeData.iconLink = await this.retrieveImage({
            filename: `prestige-${prestigeIndex+1}-icon.webp`,
            fetch: () => {
                return this.fencePassthrough(`https://s3-prod.escapefromtarkov.com/regular${prestige.image}`);
            },
        });
        prestigeData.imageLink = await this.retrieveImage({
            filename: `prestige-${prestigeIndex+1}-image.webp`,
            fetch: () => {
                return this.fencePassthrough(`https://s3-prod.escapefromtarkov.com/regular${prestige.bigImage}`);
            },
        });
        return prestigeData;
    }

    getMobMaps(mobName, locationSet) {
        mobName = mobName.toLowerCase();
        return Object.keys(this.locations.locations).reduce((onMaps, mapId) => {
            const map = this.locations.locations[mapId];
            if (mapId !== '59fc81d786f774390775787e' && (!map.Enabled || map.Locked)) {
                return onMaps;
            }
            if (!this.maps.some(m => m.id === mapId)) {
                return onMaps;
            }
            if (mobName === 'savage' && map.waves.some(w => w.WildSpawnType === 'assault')) {
                onMaps.add(mapId);
            }
            if (mobName === 'marksman' && map.waves.some(w => w.WildSpawnType === 'marksman')) {
                onMaps.add(mapId);
            }
            const boss = map.BossLocationSpawn.some(spawn => {
                if (!spawn.BossChance) {
                    return false;
                }
                if (spawn.BossName.toLowerCase() === mobName) {
                    return true;
                }
                if (spawn.BossEscortAmount !== '0' && spawn.BossEscortType.toLowerCase() === mobName && spawn.BossName !== 'bossKnight') {
                    return true;
                }
                return !!spawn.Supports?.some(support => {
                    return support.BossEscortAmount !== '0' && support.BossEscortType.toLowerCase() === mobName;
                });
            });
            if (boss) {
                onMaps.add(mapId);
            }
            return onMaps;
        }, locationSet || new Set());
    }

    async getTaskImageLink(task) {
        const s3FileName = `${task.id}.webp`;
        const s3ImageLink = `https://${cloudflare.buckets.images.domain}/${s3FileName}`;
        if (this.s3Images.includes(s3FileName)) {
            return s3ImageLink;
        }
        return null;
    }

    getExtractStatus(stat) {
        if (stat === 'Transit') {
            return 'marathon Name';
        }
        return `ExpBonus${stat}`;
    }

    getObjectiveZones(obj) {
        const forceMap = forceObjectiveMap[obj.id];
        obj.zones = [];
        obj.zoneKeys?.forEach((zoneId) => {
            for (const mapId in this.mapDetails) {
                if (forceMap && forceMap !== mapId) {
                    continue;
                }
                for (const trigger of this.mapDetails[mapId].zones) {
                    // some zone ids in the quest data have stray spaces
                    if (trigger.id.trim() !== zoneId.trim()) {
                        continue;
                    }
                    obj.zones.push({
                        id: trigger.id,
                        map: mapId,
                        ...trigger.location,
                    });        
                    if (!obj.map_ids.includes(mapId)) {
                        obj.map_ids.push(mapId);
                    }
                }
            }
            if (obj.zones.length === 0) {
                const forcedMap = forceObjectiveMap[obj.id];
                if (forcedMap || obj.map_ids.length) {
                    this.logger.warn(`Zone key ${zoneId} precise location is unknown`);
                } else {
                    this.logger.warn(`Zone key ${zoneId} is not associated with a map`);
                }
            }
        });
        // add objective map from zone
        if (obj.map_ids.length === 0 && obj.zones?.length) {
            obj.map_ids = obj.zones.reduce((maps, zone) => {
                if (!maps.includes(zone.map)) {
                    maps.push(zone.map);
                }
                return maps;
            }, []);
        }
        // add objective map from targets
        if (obj.map_ids.length === 0 && obj.targetLocations?.length) {
            obj.map_ids = obj.targetLocations;
        }
        delete obj.targetLocations;
        
        if (obj.type !== 'findQuestItem') {
            return;
        }

        // add objective map from quest item
        const itemInfo = this.getQuestItemLocations(obj.item_id, obj.id);
        if (itemInfo.length > 0) {
            if (!obj.possibleLocations) {
                obj.possibleLocations = [];
            }
            for (const spawn of itemInfo) {
                obj.possibleLocations.push(spawn);
                if (!obj.map_ids.includes(spawn.map)) {
                    obj.map_ids.push(spawn.map);
                }
            }
        } else if (questItemLocations[obj.item_id]) {    
            // quest item location is manually set   
            const mapId = questItemLocations[obj.item_id];
            if (!obj.map_ids.includes(mapId)) {
                obj.map_ids.push(mapId);
            }
            this.logger.warn(`objective ${obj.id} item ${obj.item_name} ${obj.item_id} has no known coordinates`);
        } else {
            this.logger.warn(`objective ${obj.id} item ${obj.item_name} ${obj.item_id} has no known spawn`);
        }
    }

    filterOutQuestsWithMissingPrecursor(quests) {
        for (const quest of quests) {
            const precursorsMissing = quest.taskRequirements.filter(req => {
                const reqQuest = quests.find(q => q.id === req.task);
                return !reqQuest;
            });
            if (precursorsMissing.length > 0) {
                this.logger.warn(`Quest ${this.locales.en[`${quest.id} name`]} ${quest.id} is missing precursor quest(s) ${precursorsMissing.map(req => `${req.name} ${req.task}`).join(', ')}; removing`);
                quests = quests.filter(q => q.id !== quest.id);
                return this.filterOutQuestsWithMissingPrecursor(quests);
            }
            const failConditionMissing = quest.failConditions.filter(cond => {
                if (cond.type !== 'taskStatus') {
                    return false;
                }
                const failConditionTask = quests.find(q => q.id === cond.task);
                return !failConditionTask;
            });
            if (failConditionMissing.length > 0) {
                this.logger.warn(`Quest ${this.locales.en[`${quest.id} name`]} ${quest.id} is missing fail condition quest(s) ${failConditionMissing.map(req => `${req.name} ${req.task}`).join(', ')}; removing`);
                quests = quests.filter(q => q.id !== quest.id);
                return this.filterOutQuestsWithMissingPrecursor(quests);
            }
        }
        return quests;
    }

    lockedToGameModes(questId) {
        const questName = this.locales.en[`${questId} name`];
        if (!questName) {
            return [];
        }
        for (const lockedText in questModeZoneMap) {
            if (questName.includes(lockedText)) {
                return questModeZoneMap[lockedText];
            }
        }
        return [];
    }

    getItemsIdsIfCategory(id) {
        const itemIds = [];
        const catItem = this.items[id];
        if (!catItem) {
            return itemIds;
        }
        if (catItem._type === 'Item') {
            return itemIds;
        }
        for (const bsgItem of Object.values(this.items)) {
            if (bsgItem._parent !== id) {
                continue;
            }
            const item = this.itemResults.get(bsgItem._id);
            if (!item || item.types.includes('disabled')) {
                continue;
            }
            itemIds.push(item.id);
        }
        return itemIds;
    }

    addQuestLocalizations(quest) {
        if (!quest.localization) {
            return;
        }
        for (const locale in this.locales) {
            if (!quest.localization[locale]) {
                continue;
            }
            for (const translationKey in quest.localization[locale]) {
                this.locales[locale][translationKey] = quest.localization[locale][translationKey];
            }
        }
    }

    async updateStaticApi(data, gameMode) {
        const apiData = {
            tasks: {},
            questItems: {},
            achievements: {},
            story: [],
        };
        const fixRewards = (rewards) => {
            for (const rew of rewards.traderStanding) {
                rew.trader = rew.trader_id;
                delete rew.trader_id;
                delete rew.name;
            }
            for (const rew of rewards.items) {
                delete rew.item_name;
                delete rew.contains;
                delete rew.base_item_id;
                rew.attributes = this.objectifyAttributes(rew.attributes);
            }
            for (const unlock of rewards.offerUnlock) {
                unlock.trader = unlock.trader_id;
                delete unlock.trader_id;
                delete unlock.trader_name;
                delete unlock.item_name;
                delete unlock.base_item_id;
            }
            for (const rew of rewards.skillLevelReward) {
                rew.skill = rew.name;
                delete rew.name;
            }
            rewards.traderUnlock = rewards.traderUnlock.map(rew => rew.trader_id);
            for (const rew of rewards.craftUnlock) {
                rew.station = rew.station_id;
                delete rew.station_id;
                delete rew.station_name;
                rew.item = rew.items[0].id;
                rew.count = rew.items[0].count;
                delete rew.items;
            }
            for (const rew of rewards.customization) {
                delete rew.__typename;
            }
        };
        const fixObjectives = (objectives) => {
            for (const obj of objectives) {
                obj.maps = obj.map_ids;
                delete obj.map_ids;
                delete obj.zoneKeys;
                delete obj.item_name;
                delete obj.locationNames;
                delete obj.target;
                delete obj.quest_name;
                delete obj.containsOne;
                for (const z of obj.zones ?? []) {
                    if (obj.zoneNames?.includes(z.id)) {
                        z.name = z.id;
                    }
                }
                delete obj.zoneNames;
                if (obj.map_ids) {
                    obj.maps = obj.map_ids;
                    delete obj.map_ids;
                }
                if (obj.skillLevel) {
                    obj.skill = obj.skillLevel.name;
                    obj.level = obj.skillLevel.level;
                    delete obj.count;
                    delete obj.skillLevel;
                }
                if (obj.type === 'visit') {
                    delete obj.count;
                }
                if (obj.type === 'giveItem') {
                    delete obj.zones;
                    delete obj.maps;
                }
                if (obj.type === 'extract') {
                    delete obj.zones;
                }
                if (obj.type === 'findQuestItem') {
                    delete obj.zones;
                }
                if (obj.type === 'plantQuestItem') {
                    obj.questItem = obj.item_id;
                }
                if (obj.type === 'giveQuestItem') {
                    delete obj.zones;
                    delete obj.possibleLocations;
                }
                if (obj.type === 'mark') {
                    obj.markerItem = obj.item_id;
                }
                if (obj.type === 'buildWeapon') {
                    obj.buildAttributes = obj.attributes.reduce((atts, att) => {
                        atts[att.name] = att.requirement;
                        return atts;
                    }, {});
                    delete obj.attributes;
                }
                if (obj.containsAll) {
                    obj.containsAll = obj.containsAll.map(cont => cont.id);
                }
                if (obj.containsCategory) {
                    obj.containsCategory = obj.containsCategory.map(cont => cont.id);
                }
                if (obj.usingWeapon) {
                    obj.usingWeapon = obj.usingWeapon.map(weap => {
                        return weap.id;
                    });
                }
                if (obj.usingWeaponMods) {
                    obj.usingWeaponMods = obj.usingWeaponMods.reduce((modGroups, group) => {
                        modGroups.push(group.map(mod => mod.id));
                        return modGroups;
                    }, []);
                }
                if (obj.type === 'findQuestItem' || obj.type === 'giveQuestItem') {
                    obj.questItem = obj.item_id;
                }
                if (obj.type !== 'buildWeapon') {
                    delete obj.item;
                }
                if (obj.trader_id) {
                    obj.trader = obj.trader_id;
                    delete obj.count;
                    delete obj.zones;
                    delete obj.maps;
                }
                delete obj.trader_id;
                delete obj.trader_name;
                delete obj.item_id;
            }
        };
        const fixTask = (task) => {
            delete task.traderName;
            task.map = task.location_id;
            delete task.location_id;
            delete task.locationName;
            delete task.traderLevelRequirements;
            delete task.tarkovDataId;
            for (const req of task.taskRequirements) {
                delete req.name;
            }
            for (const req of task.traderRequirements) {
                req.trader = req.trader_id;
                delete req.trader_id;
                delete req.name;
                delete req.level;
            }
            fixObjectives(task.objectives);
            fixObjectives(task.failConditions);
            fixRewards(task.startRewards);
            fixRewards(task.finishRewards);
            fixRewards(task.failureOutcome);
            for (const nk of task.neededKeys ?? []) {
                nk.map = nk.map_id;
                nk.keys = nk.key_ids;
                delete nk.map_id;
                delete nk.key_ids;
            }
            return task;
        };
        for (const task of structuredClone(data.Task)) {
            apiData.tasks[task.id] = fixTask(task);
        }
        for (const chapter of structuredClone(data.Story)) {
            apiData.story.push(chapter);
            chapter.tasks = chapter.tasks.map(task => fixTask(task));
        }
        // not ready for prime time
        if (process.env.NODE_ENV === 'production') {
            delete apiData.story;
        }
        /*let storySummary = '';
        for (const chapter of apiData.story) {
            storySummary += `\nChapter: ${this.getTranslation(`${chapter.id} name`)} ${chapter.id}`;
            if (chapter.taskRequirements.length || chapter.traderRequirements.length || chapter.otherRequirements.length) {
                storySummary += `\n\t- Requirements`;
                for (const req of chapter.taskRequirements) {
                    storySummary += `\n\t\t- Task: ${this.getTranslation(`${req.task} name`)} ${req.task}: ${req.status.join(', ')}`;
                }
                for (const req of chapter.traderRequirements) {
                    storySummary += `\n\t\t- Trader level: ${this.getTranslation(`${req.trader} Nickname`)}: ${req.requirementType} ${req.compareMethod} ${req.value}`;
                }
                for (const req of chapter.otherRequirements) {
                    if (req.type === 'studyItems') {
                        storySummary += `\n\t\t- Study items: ${req.items.map(id => this.getTranslation(`${id} Name`) + ` ${id}`).join(', ')}`;
                    }
                    if (req.type === 'globalVariable') {
                        storySummary += `\n\t\t- Global variable: ${req.variableId} ${req.compareMethod} ${req.value}`;
                    }
                }
            }
            for (const storyTask of chapter.tasks) {
                storySummary += `\n\t- Section ${storyTask.id}`;
                if (storyTask.taskRequirements.length || storyTask.traderRequirements.length || storyTask.otherRequirements.length) {
                    storySummary += `\n\t\t- Requirements`;
                    for (const req of storyTask.taskRequirements) {
                        storySummary += `\n\t\t\t- Task: ${this.getTranslation(`${req.task} name`)} ${req.task}: ${req.status.join(', ')}`;
                    }
                    for (const req of storyTask.traderRequirements) {
                        storySummary += `\n\t\t\t- Trader level: ${this.getTranslation(`${req.trader} Nickname`)}: ${req.requirementType} ${req.compareMethod} ${req.value}`;
                    }
                    for (const req of storyTask.otherRequirements) {
                        if (req.type === 'studyItems') {
                            storySummary += `\n\t\t\t- Study items: ${req.items.map(id => this.getTranslation(`${id} Name`) + ` ${id}`).join(', ')}`;
                        }
                        if (req.type === 'globalVariable') {
                            storySummary += `\n\t\t\t- Global variable: ${req.variableId} ${req.compareMethod} ${req.value}`;
                        }
                    }
                }
                storySummary += `\n\t\t- Objectives`;
                for (const obj of storyTask.objectives) {
                    storySummary += `\n\t\t\t- ${this.getTranslation(`${obj.id}`)} ${obj.id}`;
                    if (obj.globalVariable) {
                        storySummary += `\n\t\t\t\t- Global variable ${obj.globalVariable.id} ${obj.globalVariable.compareMethod} ${obj.globalVariable.value}`;
                    }
                }
            }
        }
        await fs.writeFile(path.join(import.meta.dirname, '..', this.writeFolder, 'story_quests_outline.txt'), storySummary);*/
        apiData.questItems = structuredClone(data.QuestItem);
        for (const ach of structuredClone(data.Achievement)) {
            apiData.achievements[ach.id] = ach;
        }
        apiData.prestige = structuredClone(data.Prestige);
        for (const prestige of apiData.prestige) {
            fixObjectives(prestige.conditions);
            fixRewards(prestige.rewards);
        }
        await this.r2Put(`${gameMode}/tasks`,
            {data: apiData, translations: [
                '$.data.tasks.*.name',
                '$.data.tasks.*.objectives[*].description',
                '$.data.tasks.*.objectives[*].exitName',
                '$.data.tasks.*.objectives[*].exitStatus[*]',
                '$.data.tasks.*.objectives[*].zones[*].name',
                '$.data.tasks.*.objectives[*].targetNames[*]',
                '$.data.tasks.*.objectives[*]..bodyParts[*]',
                "$.data.tasks.*.objectives[*]['healthEffect','playerHealthEffect','enemyHealthEffect'].effects[*]",
                "$.data.tasks.*['startRewards','finishRewards','failureOutcome'][*].customization[*].name",
                "$.data.tasks.*['startRewards','finishRewards','failureOutcome'][*].customization[*].customizationTypeName",
                '$.data.questItems.*.name',
                '$.data.questItems.*.shortName',
                '$.data.questItems.*.description',
                '$.data.achievements.*.name',
                '$.data.achievements.*.description',
                '$.data.achievements.*.side',
                '$.data.achievements.*.rarity',
                '$.data.prestige[*].name',
                '$.data.prestige[*].conditions[*].description',
                '$.data.prestige[*].transferSettings[*].name',
                '$.data.prestige.*.rewards.customization.*.name',
                '$.data.prestige.*.rewards.customization.*.customizationTypeName',
                '$.data.story.*.name',
                '$.data.story.*.tasks.*.name',
                '$.data.story.*.tasks.*.objectives[*].description',
                '$.data.story.*.tasks.*.objectives[*].exitName',
                '$.data.story.*.tasks.*.objectives[*].exitStatus[*]',
                '$.data.story.*.tasks.*.objectives[*].zones[*].name',
                '$.data.story.*.tasks.*.objectives[*].targetNames[*]',
                '$.data.story.*.tasks.*.objectives[*]..bodyParts[*]',
                "$.data.story.*.tasks.*.objectives[*]['healthEffect','playerHealthEffect','enemyHealthEffect'].effects[*]",
                "$.data.story.*.tasks.*['startRewards','finishRewards','failureOutcome'][*].customization[*].name",
                "$.data.story.*.tasks.*['startRewards','finishRewards','failureOutcome'][*].customization[*].customizationTypeName",
            ]},
        );
    }
}

const questItemLocations = {};

const extractMap = {};

const skipQuests = [
    '6603fe74e773dcf3b0099f88', // The Tarkov Mystery
    '6658a15615cbb1b2c6014d5b', // Hustle 2024
    '6672ec2a2b6f3b71be794cc5', // A Key to Salvation
    '668bcccc167d507eb01a268b', // Import Control
    '66a78dada472ad7f845b71f7', // Supply and Demand
    '66a74c628410476dd65543be', // Gunsmith - Special Order
    '66a75b44243a6548ff5e5ff9', // Gun Connoisseur
    '66a77394243a6548ff5e601d', // Customer Communication
    '668bccf963acb16d63707043', // What's Your Evidence?
    '668bcd1b194be70f18427a00', // Caught Red-Handed
    '66e01aca214f88109006a4b5', // Into the Inferno
    '66e01ad15a8890455a0d9eea', // In and Out
    '66e01ad6835f78499f049180', // Ours by Right
    '66e01adbd3d014f3ae061c12', // Provide Cover
    '66e01ae0c391e4c94903d220', // Cream of the Crop
    '66e01c4c475acf7e0102d296', // Before the Rain
    '66e3e2ee2136472d220bcb36', // Night of the Cult
    '66e3e2fcb26de0e0790d3fe6', // The Graven Image
    '66e3e3027804a21d860755d6', // Until Dawn
    '670404a2ea1caa8f2e0be106', // Don't Believe Your Eyes
    '67040b3d10b18d153a08f636', // Dirty Blood
    '67040b6c45eaf70db10dbec6', // Burn it Down
    '67040ba4578a46e44a05c0a8', // The Root Cause
    '67040c22cc1f3752720376e9', // Matter of Technique
    '67040c43ce929d6ee506c7c7', // Find the Source
    '67040c5b4ac6d9c18c0ade26', // Gloves Off
    '67040c78bf4be8a4ef041a65', // Sample IV - A New Hope
    '67040c92bf4be8a4ef041a6c', // Darkest Hour Is Just Before Dawn
    '6727ef2c6015b7cc540ea754', // Contagious Beast
    '67190f6c1b3f4964d90d71e9', // Global Threat
    '67190f9c7b0991dc22064766', // Watch the Watcher
    '67040cae4ac6d9c18c0ade2c', // Radical Treatment
    '67040ccdcc1f3752720376ef', // Forgotten Oaths
    '6707e6614e617ec94f0e63dc', // Clear Conscience
    '67190febcce4a5fdf605d4f8', // Not a Step Back!
    '671910d5dbd4354ac10e9784', // Conservation Area
    '6719116460f6f081570d05f7', // Every Man for Himself
    '67191048eddf081d340d4c6e', // Pressured by Circumstances
    '671911bbcee3738f8502d401', // Reduce the Distance
    '6719101deddf081d340d4c60', // Spread the Damage
    '67190f157b0991dc22064755', // Foreign Support
    '67165d59a9c06627040a9094', // Forces Measure
    '674647f38466ebb03408b291', // That's a Great Plan, Walter
    '675031d3884e1da4a90b3bc9', // Chilly
    '67503219527c9a38e80496ae', // Illegal Logging
    '675031e1f300496cc4104450', // Hide in Plain Sight
    '67503260899713ccad00060e', // Enough Drinks for that One
    '675031be899713ccad00060c', // Christmas Dinner
    '6750320e23fc8fd9cc087d14', // Holiday Beyonds the Means
    '676c243fb16f4b14b905e7f4', // This Is My Party
    '676c243577f0257dd50239e6', // The Price of Celebration
    '675031f57775aada6b0f96a1', // Cheer Up
    '67503247622398376d0b57cd', // Khorovod
    '5dc53acb86f77469c740c893', // The Stylish One
    '64f1cc571a5f313cb144bf90', // Overseas Trust - Part 1
    '64f1d6e732bed22c3e0c7423', // Overseas Trust - Part 2
    /*'67a09636b8725511260bc421', // Shady Contractor
    '67a0964e972c11a3f507731b', // Needle in a Haystack
    '67a096577e86e067eb045733', // Hidden Layer
    '67a0966817e34930e500754c', // Forced Alliance
    '67a0967c003a9986cb0f5ac1', // Sensory Analysis - Part 1
    '67a096ed77dd677f600804ba', // Sensory Analysis - Part 2
    '67a0970744893b9f3f0d9b68', // Offensive Reconnaissance
    '67d03be712fb5f8fd2096332', // Vacate the Premises
    '67a0970f05d1611ed90be75d', // Hypothesis Testing
    '67a09724972c11a3f5077324', // Confidential Info
    '67a097379f2068e74603c6ac', // Indisputable Authority
    '67a0972e77dd677f600804bd', // This Tape Sucks
    '67a09761e720611a6a01f288', // Keeper's Word*/
    '67f3ea581cd4c15d3d040305', // Fight Back
    '67f3ea78c54fde6cc2004855', // Secret Benefactor
    '67f3ea873daf3aaf3e0e7ff5', // An Alternative
    '67f3eaa3a7799274d50a8b66', // Preemptive Strive
    '67f3eab9a33cd296b20ee695', // Staff Shortage
    '67f3eacef649e7bceb0bb455', // Fearless Beast
    '67a096f605d1611ed90be75a', // Hot Zone
    //'67a09673972c11a3f507731d', // The Tarkov Butcher
    '669fa394e0c9f9fafa082897', // Forklift Certified
];

// Secure Folder 0013 appears on multiple maps
// this restricts a particular objective to being found on one map
const forceObjectiveMap = {
    '5a2819c886f77460ba564f38': '5704e554d2720bac5b8b456e', // Cargo X - Part 2
    '5979fc2686f77426d702a0f2': '56f40101d2720b2a4d8b45d6', // Chemical - Part 1
    '5a3fbe3a86f77414422e0d9b': '5704e3c2d2720bac5b8b4567', // Ice Cream Cones
    '6926fcc872a6499d1fa29327': '5714dbc024597771384a510d', // The Blood of War - Part 1
    '66aba85403e0ee3101042878': '5714dc692459777137212e12', // Beneath the Streets
    '6840714469caa738cc1225c3': '56f40101d2720b2a4d8b45d6', // Hobby Club
    '6840711071516aad97bd9156': '5704e5fad2720bc05b8b4567', // Hobby Club
    '6a5ab1920a2a6d86771ee14a': '56f40101d2720b2a4d8b45d6', // Supplements
    '59c128b986f77415037680df': '56f40101d2720b2a4d8b45d6', // Oil Run
};

const questStatusMap = {
    0: 'locked',
    1: 'availableForStart',
    2: 'active',
    3: 'availableForFinish',
    4: 'complete',
    5: 'failed',
    6: 'failedRestartable',
    7: 'markedFailed',
    8: 'expired',
    9: 'availableAfter',
};

const factionMap = {
    '5e381b0286f77420e3417a74': 'BEAR', // Textile - Part 1
    '5e4d4ac186f774264f758336': 'BEAR', // Textile - Part 2
    '6179b5eabca27a099552e052': 'USEC', // Counteraction
    '639282134ed9512be67647ed': 'USEC', // Road Closed
    '66151401efb0539ae10875ae': 'USEC', // Drip-Out - Part 1
    '6615141bfda04449120269a7': 'USEC', // Drip-Out - Part 2
    '5e383a6386f77465910ce1f3': 'USEC', // Textile - Part 1
    '5e4d515e86f77438b2195244': 'USEC', // Textile - Part 2
    '6179b5b06e9dd54ac275e409': 'BEAR', // Our Own Land
    '639136d68ba6894d155e77cf': 'BEAR', // Green Corridor
    '6613f3007f6666d56807c929': 'BEAR', // Drip-Out - Part 1
    '6613f307fca4f2f386029409': 'BEAR', // Drip-Out - Part 2
};

const questModeZoneMap = {
    '[PVP ZONE]': ['regular'],
    '[PVE ZONE]': ['pve'],
    '[Season PvP]': ['pvp-season'],
    '[KORD BREACH]': ['pvp-season'],
    '[UNTAR Control]': ['pvp-season'],
    '[EUXWXV Control]': ['pvp-season'],
};

const flareColors = {
    yellow: [
        '624c0b3340357b5f566e8766',
        '62389be94d5d474bf712e709',
    ],
    red: [
        '62178c4d4ecf221597654e3d',
        '62389ba9a63f32501b1b4451',
    ],
};

const conditionFlares = {
    '66740959ccd38d189b9d61cc': 'red', // Airmail
};

export default UpdateQuestsJob;
