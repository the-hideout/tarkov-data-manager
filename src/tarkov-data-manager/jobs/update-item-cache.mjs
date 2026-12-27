import fs from 'node:fs/promises';
import path from 'node:path';

import sharp from 'sharp';

import DataJob from '../modules/data-job.mjs';
import dataMaps from '../modules/data-map.js';
import remoteData from '../modules/remote-data.mjs';
import tarkovData from '../modules/tarkov-data.mjs';
import { dashToCamelCase, camelCaseToTitleCase } from '../modules/string-functions.mjs';
import { setItemPropertiesOptions, getSpecialItemProperties } from '../modules/get-item-properties.mjs';
import TranslationHelper from '../modules/translation-helper.mjs';
import { getLocalBucketContents, uploadAnyImage } from '../modules/upload-s3.mjs';
import presetData from '../modules/preset-data.mjs';
import { presetLocales } from '../modules/preset-locales.mjs';
import itemWeight from '../modules/item-weight.mjs';
import cloudflare from '../modules/cloudflare.mjs';

const excludeTypes = [
    'onlyFlea',
    'noHandbook',
    'noTranslation',
];

class UpdateItemCacheJob extends DataJob {
    constructor(options) {
        super({...options, name: 'update-item-cache', loadLocales: true});
        this.kvName = 'item_data';
        this.loadLocales = false;
    }

    run = async () => {
        this.logger.log('Loading price and other data...');
        this.logger.time('items-with-prices');
        [
            this.bsgItems,
            this.credits,
            this.locales,
            this.globals,
            this.itemMap,
            this.handbook,
            this.traders,
            this.tapeList,
            this.s3Images,
            this.presetTranslations,
            this.endpointsData,
            this.currencies,
        ] = await Promise.all([
            tarkovData.items(), 
            tarkovData.credits({gameMode: 'regular'}),
            tarkovData.locales(),
            tarkovData.globals(),
            remoteData.getWithPrices(true, this.logger).finally(() => {
                this.logger.timeEnd('items-with-prices');
            }),
            tarkovData.handbook(),
            tarkovData.traders({gameMode: 'regular'}),
            tarkovData.tapeList(),
            getLocalBucketContents(),
            this.query('SELECT * FROM preset_locale').then(records => {
                const translations = {};
                for (const record of records) {
                    translations[record.locale] ??= {};
                    translations[record.locale][record.key] = record.localization;
                }
                return translations;
            }),
            fs.readFile(path.join(import.meta.dirname, '..', 'data', 'json_api_endpoints.json')).then(json => JSON.parse(json)),
            this.query('SELECT * FROM currencies'),
        ]);
        const itemData = {};
        const itemTypesSet = new Set();
        this.bsgCategories = {};
        this.handbookCategories = {};
        this.itemsLocale = {
            locale: {},
        };
        this.kvData = {
            Item: itemData,
            locale: {},
            ItemCategory: this.bsgCategories,
            HandbookCategory: this.handbookCategories,
        }
        this.translationHelper = new TranslationHelper({
            locales: this.locales,
            logger: this.logger,
            target: this.itemsLocale.locale,
        });
        this.presets = remoteData.getPresets();

        await setItemPropertiesOptions({
            job: this,
            translationHelper: this.translationHelper,
        });

        let fleaCurrency = this.getFleaCurrency();
        console.log('regular', fleaCurrency);
        
        this.logger.log('Processing items...');
        for (const [key, value] of this.itemMap.entries()) {
            if (value.types.includes('disabled') || value.types.includes('quest')){
                continue;
            }
            // remove this if enabling replicas
            if (value.types.includes('replica')) {
                continue;
            }
            if (!this.bsgItems[key] && !value.types.includes('preset')) {
                continue;
            }

            itemData[key] = {
                id: value.id,
                name: `${key} Name`,
                shortName: `${key} ShortName`,
                normalizedName: value.normalized_name,
                description: value.description,
                updated: value.updated,
                width: value.width,
                height: value.height,
                weight: 0,
                lastOfferCount: value.last_offer_count,
                types: value.types.map(type => dashToCamelCase(type)).filter(type => !excludeTypes.includes(type)),
                wikiLink: value.wiki_link,
                link: `https://tarkov.dev/item/${value.normalized_name}`,
                iconLink: value.icon_link || 'https://assets.tarkov.dev/unknown-item-icon.jpg',
                gridImageLink: value.grid_image_link || 'https://assets.tarkov.dev/unknown-item-grid-image.jpg',
                baseImageLink: value.base_image_link || 'https://assets.tarkov.dev/unknown-item-base-image.webp',
                inspectImageLink: value.image_link || 'https://assets.tarkov.dev/unknown-item-inspect.webp',
                image512pxLink: value.image_512_link || 'https://assets.tarkov.dev/unknown-item-512.webp',
                image8xLink: value.image_8x_link || 'https://assets.tarkov.dev/unknown-item-512.webp',
                containsItems: [],
                discardLimit: -1,
                basePrice: 0,
                categories: [],
                handbookCategories: [],
            };

            for (const fieldName in value.prices.regular[fleaCurrency]) {
                itemData[key][fieldName] = value.prices.regular[fleaCurrency][fieldName];
            }

            if (itemData[key].updated < value.lastScan) {
                itemData[key].updated = value.lastScan;
            }

            // clean up unused fields
            for (const fieldName in itemData[key]) {
                if (fieldName.includes('_')) {
                    Reflect.deleteProperty(itemData[key], fieldName);
                }
            }
            Reflect.deleteProperty(itemData[key], 'disabled');
            Reflect.deleteProperty(itemData[key], 'properties');

            this.setBaseValue(itemData[key], value);

            // add item properties
            itemData[key].properties = await getSpecialItemProperties(itemData[key]);
            itemData[key].minLevelForFlea = this.getMinFleaLevel(key);
            if (this.bsgItems[key]) {
                this.addPropertiesToItem(itemData[key]);
                itemData[key].bsgCategoryId = this.bsgItems[key]._parent;
                itemData[key].discardLimit = this.bsgItems[key]._props.DiscardLimit;
                itemData[key].backgroundColor = this.bsgItems[key]._props.BackgroundColor;
                if (value.types.includes('gun')) {
                    const preset = Object.values(this.presets).find(preset => preset.properties.default && preset.properties.items[0]._tpl === key);
                    if (preset) {
                        itemData[key].containsItems = presetData.flatItemsToContainedItems(preset.properties.items, key);
                    }
                }
                // add ammo box contents
                if (itemData[key].bsgCategoryId === '543be5cb4bdc2deb348b4568') {
                    const ammoContents = this.bsgItems[key]._props.StackSlots[0];
                    const count = ammoContents._max_count;
                    const round = ammoContents._props.filters[0].Filter[0];
                    itemData[key].containsItems.push({
                        item: round,
                        count: count,
                        attributes: []
                    });
                    const roundItem = this.bsgItems[round];
                    if (!roundItem._props.CanSellOnRagfair && !itemData[key].types.includes('noFlea')) {
                        itemData[key].types.push('noFlea');
                    }
                }
            } else if (this.presets[key]) {
                const preset = this.presets[key];
                itemData[key].weight = value.properties.weight;
                itemData[key].bsgCategoryId = value.properties.bsgCategoryId;
                itemData[key].backgroundColor = value.properties.backgroundColor;
                const presetBaseId = preset.properties.items[0]._tpl;
                if ((itemData[presetBaseId]?.types.includes('noFlea') || itemData[presetBaseId]?.types.includes('no-flea')) && !itemData[key].types.includes('noFlea')) {
                    itemData[key].types.push('noFlea');
                }
                itemData[key].containsItems = presetData.flatItemsToContainedItems(preset.properties.items);
            } else if (!itemData[key].types.includes('disabled')) {
                this.logger.log(`Item ${this.getTranslation(itemData[key].name)} (${key}) is neither an item nor a preset`);
                delete itemData[key];
                continue;
            }
            if (itemData[key].properties && !itemData[key].properties.propertiesType) {
                this.logger.warn(`${this.getTranslation(itemData[key].name)} ${key} lacks propertiesType`);
                itemData[key].properties = null;
            }

            // translations
            if (this.hasTranslation(`${key} Name`)) { 
                itemData[key].name = this.addTranslation(`${key} Name`);
                itemData[key].shortName = this.addTranslation(`${key} ShortName`);
                itemData[key].description = this.addTranslation(`${key} Description`);
            } else if (value.types.includes('replica')) {
                itemData[key].name = this.addTranslation(`${key} Name`, (lang) => {
                    const tKey = `${value.properties.source} Name`;
                    if (!lang[tKey]) {
                        return;
                    }
                    const any = lang["Currency/Any"];
                    if (!any) {
                        return;
                    }
                    return `${lang[tKey]} (${any}%)`;
                });
                itemData[key].shortName = this.addTranslation(`${key} ShortName`, (lang) => {
                    const tKey = `${value.properties.source} ShortName`;
                    if (!lang[tKey]) {
                        return;
                    }
                    const any = lang["Currency/Any"];
                    if (!any) {
                        return;
                    }
                    return `${lang[tKey]} (${any}%)`;
                });
                itemData[key].description = this.addTranslation(`${value.properties.source} Description`);
            }

            // add template categories
            this.addCategory(itemData[key].bsgCategoryId);
            const cat = this.bsgCategories[itemData[key].bsgCategoryId];
            if (cat) {
                itemData[key].categories.push(itemData[key].bsgCategoryId);
                let parent = this.bsgCategories[cat.parent_id];
                while (parent) {
                    itemData[key].categories.push(parent.id);
                    parent = this.bsgCategories[parent.parent_id];
                }
            }

            // add handbook categories
            const handbookItemId = itemData[key].types.includes('preset') ? itemData[key].properties.base_item_id : key;
            const handbookItem = this.handbook.Items.find(hbi => hbi.Id === handbookItemId);
            if (!handbookItem) {
                //this.logger.warn(`Item ${this.locales.en[itemData[key].name] || this.itemsLocale.locale.en[itemData[key].name]} ${key} has no handbook entry`);
            } else {
                await this.addHandbookCategory(handbookItem.ParentId);
                let parent = this.handbookCategories[handbookItem.ParentId];
                while (parent) {
                    itemData[key].handbookCategories.push(parent.id);
                    parent = this.handbookCategories[parent.parent_id];
                }
            }

            itemData[key].types.forEach(itemType => {
                itemTypesSet.add(itemType);
            });
        }

        this.logger.time('Merge preset translations');
        // Older preset_locale rows can still contain stale component names.
        this.mergeTranslations(presetLocales(this.presetTranslations, Object.keys(this.presets)));
        this.logger.timeEnd('Merge preset translations');

        this.setTraderPrices(itemData);

        //add flea prices from base items to default presets
        for (const item of Object.values(itemData)) {
            if (!item.types.includes('preset')) {
                continue;
            }
            const baseItem = itemData[itemData[item.id].properties.base_item_id];
            if (!baseItem) {
                this.addJobSummary(`${item.id}; base: ${itemData[item.id].properties.base_item_id}`, 'No base item found for preset');
                continue;
            }
            if (itemData[baseItem.id].properties?.defaultPreset !== item.id) {
                continue;
            }
            item.updated = baseItem.updated;
            if (baseItem.updated < baseItem.lastScan) {
                item.updated = baseItem.lastScan;
            }
            item.lastLowPrice = baseItem.lastLowPrice;
            item.avg24hPrice = baseItem.avg24hPrice;
            item.low24hPrice = baseItem.low24hPrice;
            item.high24hPrice = baseItem.high24hPrice;
            item.changeLast48h = baseItem.changeLast48h;
            item.changeLast48hPercent = baseItem.changeLast48hPercent;
            item.lastOfferCount = baseItem.lastOfferCount;
        }

        // populate child ids for tempalte categories
        Object.values(this.bsgCategories).forEach(cat => {
            this.bsgCategories[cat.parent_id]?.child_ids.push(cat.id);
        });
        
        // populate child ids for handbook categories
        Object.values(this.handbookCategories).forEach(cat => {
            if (this.handbookCategories[cat.parent_id]?.child_ids.includes(cat.id)) {
                return;
            }
            this.handbookCategories[cat.parent_id]?.child_ids.push(cat.id);
        });

        const slotIds = [];

        for (const id in this.bsgItems) {
            if (!this.bsgItems[id] || !this.bsgItems[id]._props.Slots) {
                continue;
            }
            this.bsgItems[id]._props.Slots.forEach(slot => {
                slotIds.push(slot._id);
            });
        }

        for (const id in itemData) {
            const item = itemData[id];

            if (item.types.includes('replica')) {
                const replica = this.itemMap.get(item.id);
                item.categories = itemData[replica.properties.source].categories;
                item.handbookCategories = itemData[replica.properties.source].handbookCategories;
                item.properties = itemData[replica.properties.source].properties;
            }

            // validate contained items
            item.containsItems = item.containsItems.reduce((allContents, contained) => {
                if (itemData[contained.item]) {
                    allContents.push(contained);
                } else {
                    this.logger.warn(`Item ${this.locales.en[`${id} Name`]} ${id} has non-existant contained item ${contained.item}`);
                }
                return allContents;
            }, []);

            item.conflictingItems = [];
            item.conflictingSlotIds = [];
            item.conflictingCategories = [];
            if (item.types.includes('preset')) {
                continue;
            }
            if (item.types.includes('replica')) {
                continue;
            }
            this.bsgItems[id]._props.ConflictingItems.forEach(conId => {                
                if (itemData[conId]) {
                    item.conflictingItems.push(conId);
                } else if (slotIds.includes(conId)) {
                    item.conflictingSlotIds.push(conId);
                } else if (this.bsgCategories[conId]) {
                    item.conflictingCategories.push(conId);
                } else if (this.bsgItems[id]) {
                    //this.logger.log(`${conId} is probably disabled`);
                } else {
                    this.logger.log(`${this.locales.en[item.name]} ${item.id} could not categorize conflicting item id ${conId}`);
                }
            });
        }

        this.kvData.FleaMarket = this.getFleaMarketSettings();
        this.kvData.ArmorMaterial = Object.keys(this.globals.config.ArmorMaterials).reduce((allArmor, armorTypeId) => {
            const armorType = this.globals.config.ArmorMaterials[armorTypeId];
            allArmor[armorTypeId] = {
                id: armorTypeId,
                name: this.translationHelper.addTranslation('Mat'+armorTypeId),
            };
            for (const key in armorType) {
                allArmor[armorTypeId][key.charAt(0).toLocaleLowerCase()+key.slice(1)] = armorType[key];
            }
            return allArmor;
        }, {});
        this.kvData.PlayerLevel = this.globals.config.exp.level.exp_table.map((level, index) => {
            const playerLevel = index + 1;
            const levelGroup = Math.trunc(playerLevel / 5) + 1;
            return {
                level: playerLevel,
                exp: level.exp,
                levelBadgeImageLink: `https://assets.tarkov.dev/player-level-group-${levelGroup}.png`,
            };
        });
        this.kvData.Mastering = this.globals.config.Mastering.map(m => {
            return {
                id: m.Name,
                weapons: m.Templates.filter(id => !!itemData[id]),
                level2: m.Level2,
                level3: m.Level3,
            };
        });
        this.kvData.Skill = Object.keys(this.globals.config.SkillsSettings).reduce((allSkills, skillKey) => {
            const skillData = this.globals.config.SkillsSettings[skillKey];
            if (typeof skillData !== 'object') {
                return allSkills;
            }
            if (disabledSkills.includes(skillKey)) {
                return allSkills;
            }
            if (!this.translationHelper.hasTranslation(skillKey, true)) {
                return allSkills;
            }
            allSkills.push({
                id: skillKey,
                name: this.translationHelper.addTranslation(skillKey),
                normalizedName: this.normalizeName(this.getTranslation(skillKey)),
                wikiLink: this.getWikiLink(this.translationHelper.getTranslation(skillKey)),
            });
            return allSkills;
        }, []);
        this.kvData.SpecialItems = this.getSpecialItems();

        for (const skill of this.kvData.Skill) {
            await this.setSkillImageLink(skill);
        }

        this.kvData.FleaMarket = this.getFleaMarketSettings();
        this.logger.log('Uploading items data to cloudflare...');
        await this.fillTranslations(this.itemsLocale.locale);
        await this.cloudflarePut();
        await this.cloudflarePut(this.itemsLocale, `${this.kvName}_locale`);
        await this.updateStaticApi(this.kvData, 'regular');
        this.endpointsData.data.languages = Object.keys(this.itemsLocale.locale).sort();
        await this.r2Put(`endpoints`, this.endpointsData);

        //this.logger.log('Uploading handbook data to cloudflare...');
        //handbookData.locale = await this.translationHelper.fillTranslations();
        //await this.cloudflarePut(handbookData, 'handbook_data');

        this.currencyFleaData = this.currencies.reduce((all, currency) => {
            all[currency.short_name.toUpperCase()] = currency.item_id;
            return all;
        }, {});
        await this.updateFleaPrices('regular');
        for (const gameMode of this.gameModes) {
            if (gameMode.name === 'regular') {
                continue;
            }
            [
                this.credits,
                this.traders,
                this.globals,
                this.bsgItems,
                this.handbook,
            ] = await Promise.all([
                tarkovData.credits({gameMode: gameMode.name}),
                tarkovData.traders({gameMode: gameMode.name}),
                tarkovData.globals({gameMode: gameMode.name}),
                tarkovData.items({gameMode: gameMode.name}),
                tarkovData.handbook({gameMode: gameMode.name}),
            ]);
            this.logger.log(`Preparing ${gameMode.name} mode items data...`);
            fleaCurrency = this.getFleaCurrency();
            
            const modeData = {
                ...this.kvData,
            };
            modeData.Item = {};
            for (const id in this.kvData.Item) {
                const item = this.kvData.Item[id];
                this.setBaseValue(item);
                modeData.Item[id] = {
                    ...item,
                    //traderPrices: item.traderPrices.filter(tp => tp.trader !== '6617beeaa9cfa777ca915b7c'),
                };
                const dbItem = this.itemMap.get(id);
                for (const fieldName in dbItem.prices.regular[fleaCurrency]) {
                    modeData.Item[id][fieldName] = null;
                    modeData.Item[id][fieldName] = dbItem.prices[gameMode.name][fleaCurrency][fieldName];
                }
                modeData.Item[id].updated = dbItem.updated;
                if (modeData.Item[id].updated < dbItem.prices[gameMode.name][fleaCurrency].lastScan) {
                    modeData.Item[id].updated = dbItem.prices[gameMode.name][fleaCurrency].lastScan;
                }
                modeData.Item[id].properties = await getSpecialItemProperties(item);
                item.minLevelForFlea = this.getMinFleaLevel(id);
            }

            // add base item prices to default presets
            for (const item of Object.values(modeData.Item)) {
                if (!item.types.includes('preset')) {
                    continue;
                }
                const baseItem = modeData.Item[modeData.Item[item.id].properties.base_item_id];
                if (modeData.Item[baseItem.id].properties?.defaultPreset !== item.id) {
                    continue;
                }
                const dbItem = this.itemMap.get(item.id);
                if (!dbItem) {
                    continue;
                }
                for (const fieldName in dbItem.prices[gameMode.name][fleaCurrency]) {
                    item[fieldName] = dbItem.prices[gameMode.name][fleaCurrency][fieldName];
                }
            }
            this.setTraderPrices(modeData.Item);
            modeData.FleaMarket = this.getFleaMarketSettings();
            modeData.SpecialItems = this.getSpecialItems();
            this.logger.log(`Uploading ${gameMode.name} items data to cloudflare...`);
            await this.cloudflarePut(modeData, `${this.kvName}_${gameMode.name}`);
            await this.cloudflarePut(this.itemsLocale, `${this.kvName}_locale_${gameMode.name}`);
            await this.updateStaticApi(modeData, gameMode.name);
            await this.updateFleaPrices(gameMode.name);

            //this.logger.log(`Uploading ${gameMode.name} handbook data to cloudflare...`);
            //handbookData.locale = await this.translationHelper.fillTranslations();
            //await this.cloudflarePut(handbookData, `handbook_data_${gameMode.name}`);
        }

        return this.kvData;
    }

    addCategory(id) {
        if (!id || this.bsgCategories[id]) {
            return;
        }
        this.bsgCategories[id] = {
            id: id,
            parent_id: this.bsgItems[id]._parent,
            child_ids: [],
            name: this.translationHelper.addTranslation(`${id} Name`, (lang, langCode) => {
                if (lang[`${id} Name`]) {
                    return lang[`${id} Name`];
                } else {
                    if (langCode === 'en') {
                        this.logger.warn(`${id} ${this.bsgItems[id]._name} category missing translation`);
                    }
                    if (langCode !== 'en' && this.hasTranslation(`${id} Name`)) {
                        return this.locales.en[`${id} Name`];
                    }
                    return camelCaseToTitleCase(this.bsgItems[id]._name);
                }
            }),
        };
        this.bsgCategories[id].normalizedName = this.normalizeName(this.getTranslation(this.bsgCategories[id].name));
    
        this.addCategory(this.bsgCategories[id].parent_id);
    }

    async addHandbookCategory(id) {
        if (!id || this.handbookCategories[id]) {
            return;
        }
        const category = this.handbook.Categories.find(cat => cat.Id === id);
        this.handbookCategories[id] = {
            id: id,
            name: this.translationHelper.addTranslation(id),
            normalizedName: this.normalizeName(this.locales.en[id]),
            parent_id: null,
            child_ids: [],
            imageLink: await this.getHandbookCategoryImageLink(category),
            minLevelForFlea: category.RagfairLevelToTrade,
        };
    
        const parentId = category.ParentId;
        this.handbookCategories[id].parent_id = parentId;
        this.addHandbookCategory(parentId);
    }

    getTraderMultiplier(traderId) {
        for (const trader of this.traders) {
            if (trader._id === traderId) {
                const buyCoef = parseInt(trader.loyaltyLevels[0].buy_price_coef);
                return buyCoef ? (100 - buyCoef) / 100 : 0.0001;
            }
        }
        throw error (`Trader with id ${traderId} not found in traders data`);
    }

    addPropertiesToItem(item) {
        if (item.types.includes('preset')) return;
        if(!this.bsgItems[item.id]?._props){
            return;
        }
    
        for(const propertyKey in mappingProperties){
            if (propertyKey in this.bsgItems[item.id]?._props == false) {
                continue;
            }
            let propertyValue = this.bsgItems[item.id]._props[propertyKey];
    
            if(typeof propertyValue === 'undefined'){
                continue;
            }
    
            // Skip falsy strings
            // Should be fixed for actual booleans
            if(typeof propertyValue === 'string' && propertyValue === '') {
                continue;
            }
    
            item[mappingProperties[propertyKey]] = propertyValue;
        }
        if (typeof item.weight === 'number') {
            item.weight = itemWeight(this.bsgItems, item.id);
        }
    
        item.hasGrid = false;
        const grid = getGrid(this.bsgItems[item.id]);
        if (grid && grid.totalSize > 0){
            item.hasGrid = true;
        }
    }

    getSingleItemBaseValue(id) {
        return this.credits[id] ?? this.handbook.Items.find(hb => hb.Id === id)?.Price ?? 0;
    }

    setBaseValue(item, replica) {
        const ignoreMissingBaseValueCategories = [
            '62f109593b54472778797866', // RandomLootContainer
        ];
        const ignoreMissingBaseValue = (i) => {
            if (ignoreMissingBaseValueCategories.includes(this.bsgItems[i.id]?._parent)) {
                return true;
            }
            const restrictions = this.globals.config.RestrictionsInRaid.find(r => r.TemplateId === i.id);
            if (restrictions?.MaxInLobby === 0 && restrictions?.MaxInRaid === 0) {
                return true;
            }
            return false;
        };
        if (this.presets[item.id]) {
            item.basePrice = this.presets[item.id].properties.baseValue;
            return;
        }
        if (item.types.includes('replica')) {
            if (!replica?.properties?.source) {
                return;
            }
            item.basePrice = this.getSingleItemBaseValue(replica.properties.source);
            return;
        }
        item.basePrice = this.getSingleItemBaseValue(item.id);
        // add base value for built-in armor pieces
        this.bsgItems[item.id]?._props.Slots?.forEach(slot => {
            slot._props?.filters?.forEach(filter => {
                if (!filter.Plate || !filter.locked) {
                    return;
                }
                item.basePrice += this.getSingleItemBaseValue(filter.Plate);
            });
        });
        /*if (item.types.includes('ammoBox') && this.bsgItems[item.id]) {
            for (const stackSlot of this.bsgItems[item.id]._props.StackSlots) {
                item.basePrice += this.getSingleItemBaseValue(stackSlot._props.filters[0].Filter[0]) * stackSlot._max_count;
            }
        }*/
        if (!item.basePrice && this.bsgItems[item.id] && !ignoreMissingBaseValue(item)) {
            this.logger.warn(`Unknown base value for ${this.getTranslation(item.name)} ${item.id}`);
        }
    }

    setTraderPrices(itemData) {
        this.logger.time('Add trader prices');
        for (const id in itemData) {
            if (itemData[id].types.includes('preset') && id !== remoteData.dogtagIds().any) {
                itemData[id].traderPrices = itemData[id].containsItems.reduce((traderPrices, part) => {
                    const partPrices = this.getTraderPrices(itemData[part.item]);
                    for (const partPrice of partPrices) {
                        const totalPrice = traderPrices.find(price => price.trader === partPrice.trader);
                        if (totalPrice) {
                            totalPrice.price += (partPrice.price * part.count);
                            totalPrice.priceRUB += (partPrice.priceRUB * part.count);
                            continue;
                        }
                        traderPrices.push(partPrice);
                    }
                    return traderPrices;
                }, []);
            } else {
                itemData[id].traderPrices = this.getTraderPrices(itemData[id]);
            }
            
            const ignoreCategories = [
                '543be5dd4bdc2deb348b4569', // currency
                '5448bf274bdc2dfc2f8b456a', // secure container
                '62f109593b54472778797866', // random loot container
            ];
            if (itemData[id].traderPrices.length === 0 && !ignoreCategories.includes(itemData[id].bsgCategoryId)) {
                //this.logger.warn(`No trader sell prices mapped for ${this.locales.en[itemData[id].name]} (${id}) with category id ${itemData[id].bsgCategoryId}`);
            }
        }
        this.logger.timeEnd('Add trader prices');
    }

    getTraderPrices(item) {
        const traderPrices = [];
        if (!item) {
            return traderPrices;
        }
        const currenciesNow = {
            'RUB': 1,
            'USD': this.getSingleItemBaseValue('5696686a4bdc2da3298b456a'),
            'EUR': this.getSingleItemBaseValue('569668774bdc2da2298b4568'),
            //'USD': Math.round(this.getSingleItemBaseValue('5696686a4bdc2da3298b456a') * 1.1045104510451),
            //'EUR': Math.round(this.getSingleItemBaseValue('569668774bdc2da2298b4568') * 1.1530984204131)
        };
        const currencyId = dataMaps.currencyIsoId;

        for (const trader of this.traders) {
            const traderId = trader._id;
            if (trader.items_buy_prohibited.id_list.includes(item.id)) {
                continue;
            }
            if (trader.items_buy_prohibited.category.some(bannedCatId => item.categories.includes(bannedCatId))) {
                continue;
            }
            if (!trader.items_buy.id_list.includes(item.id) && !trader.items_buy.category.some(buyCatId => item.categories.includes(buyCatId))) {
                continue;
            }
            let currency = trader.currency;
            let priceRUB = Math.floor(this.getTraderMultiplier(traderId) * item.basePrice);
            let priceCUR = priceRUB;
            if (currency !== 'RUB') {
                // for if we ever switch the price field to a float
                //priceCUR = Math.round((priceRUB / currenciesNow[currency]) * 100) / 100;
                priceCUR = priceRUB / currenciesNow[currency];
                if (priceCUR > 0) {
                    priceCUR = Math.round(priceCUR);
                } else {
                    priceCUR = 0;
                }
            }
            const tradername = this.locales.en[`${traderId} Nickname`];
            traderPrices.push({
                name: tradername,
                price: priceCUR,
                currency: currency,
                currencyItem: currencyId[currency],
                priceRUB: priceRUB,
                trader: traderId,
                source: this.normalizeName(tradername),
            });
        }
        return traderPrices;
    }

    getFleaMarketSettings() {
        return {
            name: this.addTranslation('FleaMarket', (lang) => {
                return lang['RAG FAIR'].replace(/(?<!^|\s)\p{Lu}/gu, substr => {
                    return substr.toLowerCase();
                });
            }),
            allowedCurrencies: this.globals.config.RagFair.AllowedCurrencies,
            normalizedName: 'flea-market',
            minPlayerLevel: this.globals.config.RagFair.minUserLevel,
            enabled: (
                this.globals.config.RagFair.enabled && 
                this.globals.config.RagFair.minUserLevel < 80 && 
                new Date().getTime() > (this.globals.config.RagFair.RagfairTurnOnTimestamp * 1000)
            ),
            sellOfferFeeRate: (this.globals.config.RagFair.communityItemTax / 100),
            sellRequirementFeeRate: (this.globals.config.RagFair.communityRequirementTax / 100),
            foundInRaidRequired: this.globals.config.RagFair.isOnlyFoundInRaidAllowed,
            reputationLevels: this.globals.config.RagFair.maxActiveOfferCount.reduce((levels, offerCount) => {
                if (levels.length > 0 && levels[levels.length-1].offers === offerCount.count) {
                    levels[levels.length-1].maxRep = offerCount.to;
                    return levels;
                }
                levels.push({
                    offers: offerCount.count,
                    offersSpecialEditions: offerCount.countForSpecialEditions,
                    minRep: offerCount.from,
                    maxRep: offerCount.to
                });
                return levels;
            }, []),
        };
    }

    getSpecialItems() {
        const specialItems = [];
        const pockets = this.bsgItems['627a4e6b255f7527fb05a0f6'];
        if (!pockets) {
            console.log('pockets not found');
            return specialItems;
        }
        const specialItemSlot = pockets._props.Slots[0];
        if (!specialItemSlot) {
            console.log('special item slot not found');
            return specialItems;
        }
        for (const id of specialItemSlot._props.filters[0].Filter) {
            let item = this.itemMap.get(id);
            if (!item) {
                item = Object.values(this.kvData.Item).find(i => i.categories.includes(id));
                if (item) {
                    item = this.itemMap.get(item.id);
                }
            }
            if (!item) {
                console.log(`item ${id} not found`);
                continue;
            }
            //console.log(item.name);
            specialItems.push(id);
        }
        return specialItems;
    }

    async setSkillImageLink(skill) {
        const s3FileName = `skill-${skill.id}-icon.webp`;
        const s3ImageLink = `https://${cloudflare.buckets.images.domain}/${s3FileName}`;
        if (this.s3Images.includes(s3FileName)) {
            skill.imageLink = s3ImageLink;
            return;
        }
        const imageResponse = await this.fenceFetch(`/skill-image/${skill.id}`);
        if (!imageResponse.ok) {
            return;
        }
        const image = sharp(await imageResponse.arrayBuffer()).webp({lossless: true});
        const metadata = await image.metadata();
        if (metadata.width <= 1 || metadata.height <= 1) {
            return;
        }
        console.log(`Downloaded ${skill.id} skill image`);
        await uploadAnyImage(image, s3FileName, 'image/webp');
        skill.imageLink = s3ImageLink;
    }

    async getHandbookCategoryImageLink(category) {
        const s3FileName = `handbook-category-${category.Id}-icon.webp`;
        const s3ImageLink = `https://${cloudflare.buckets.images.domain}/${s3FileName}`;
        if (this.s3Images.includes(s3FileName)) {
            return s3ImageLink;
        }
        if (!category.Icon.endsWith('.png')) {
            return null;
        }
        const imageResponse = await this.fencePassthrough(`https://s3-prod.escapefromtarkov.com/regular${category.Icon}`);
        if (!imageResponse.ok) {
            return null;
        }
        let image = sharp(await imageResponse.arrayBuffer());
        const metadata = await image.metadata();
        if (metadata.width <= 1 || metadata.height <= 1) {
            return null;
        }
        if (handbookCategoryBackgroundColors[category.ParentId]) {
            const icon = image;
            image = sharp({create: {
                width: Math.max(22, metadata.width),
                height: Math.max(22, metadata.height),
                channels: 4,
                background: handbookCategoryBackgroundColors[category.ParentId],
            }}).composite([{
                input: await icon.toBuffer(),
            }]);
        }
        image.webp({lossless: true});
        console.log(`Downloaded ${category.Id} category image`);
        await uploadAnyImage(image, s3FileName, 'image/webp');
        return s3ImageLink;
    }

    getMinFleaLevel(id) {
        let item = this.bsgItems[id];
        if (!item && this.presets[id]) {
            item = this.bsgItems[this.presets[id].properties.items[0]._tpl];
        }
        if (!item) {
            return 0;
        }
        const itemLevel = item._props.RagfairLevelToTrade ?? 0;
        if (itemLevel !== 0) {
            return itemLevel;
        }
        const itemEntry = this.handbook.Items.find(entry => entry.Id === item._id);
        if (!itemEntry) {
            return itemLevel;
        }
        const category = this.handbook.Categories.find(c => c.Id === itemEntry.ParentId);
        if (!category) {
            return itemLevel;
        }
        const getHighestHandbookLevel = (cat) => {
            const catLevel = cat.RagfairLevelToTrade ?? 0;
            if (!cat.ParentId) {
                return catLevel;
            }
            return Math.max(catLevel, getHighestHandbookLevel(this.handbook.Categories.find(c => c.Id === cat.ParentId)));
        };
        return Math.max(itemLevel, getHighestHandbookLevel(category));
    }

    getFleaCurrency() {
        if (!this.globals.config.RagFair.AllowedCurrencies.length) {
            return 'rub';
        }
        return this.globals.config.RagFair.AllowedCurrencies[0].toLowerCase();
    }

    async updateStaticApi(data, gameMode) {
        const cashPrices = await this.jobOutput('update-trader-offers', {gameMode});
        const barters = await this.jobOutput('update-trader-offers', {gameMode, kvName: 'barter_data'});
        const apiData = {items: structuredClone(data.Item)};
        for (const id in apiData.items) {
            const item = apiData.items[id];
            for (const ci of item.containsItems) {
                ci.attributes = this.objectifyAttributes(ci.attributes);
            }
            item.buyFromTrader = [];
            for (const offer of cashPrices[id] ?? []) {
                item.buyFromTrader.push({
                    trader: offer.vendor.trader,
                    price: offer.price,
                    priceRUB: offer.priceRUB,
                    currency: offer.currency,
                    currencyItem: offer.currencyItem,
                    minTraderLevel: offer.vendor.traderLevel,
                    taskUnlock: offer.quest_unlock_id,
                    restockAmount: offer.vendor.restockAmount,
                    buyLimit: offer.vendor.buyLimit
                });
            }
            item.sellToTrader = item.traderPrices.map(sell => {
                return {
                    trader: sell.trader,
                    price: sell.price,
                    priceRUB: sell.priceRUB,
                    currency: sell.currency,
                    currencyItem: sell.currencyItem,
                };
            });
            delete item.traderPrices;
            delete item.accuracy;
            delete item.bsgCategoryId;
            if (!item.properties) {
                continue;
            }
            if (item.properties.armor_material_id) {
                item.properties.armorMaterial = item.properties.armor_material_id;
                delete item.properties.armor_material_id;
            }
            if (item.properties.base_item_id) {
                item.properties.baseItem = item.properties.base_item_id;
                delete item.properties.base_item_id;
            }
            for (const slot of item.properties.armorSlots ?? []) {
                slot.armorMaterial = slot.armor_material_id;
                delete slot.armor_material_id;
            }
            for (const effect of item.properties.stimEffects ?? []) {
                if (!effect.skillName) {
                    continue;
                }
                effect.skill = effect.skillName;
                delete effect.skillName;
            }
            if (item.properties.hasOwnProperty('default_ammo_id')) {
                item.properties.defaultAmmo = item.properties.default_ammo_id;
                delete item.properties.default_ammo_id;
            }
            if (item.properties.headZones) {
                item.properties.zones = item.properties.headZones;
                delete item.properties.headZones;
            }
            if (item.properties.armorMaterial) {
                item.properties.material = item.properties.armorMaterial;
                delete item.properties.armorMaterial;
            }
            delete item.properties.accuracy;
            delete item.properties.recoil;
        }
        apiData.itemCategories = structuredClone(data.ItemCategory);
        for (const id in apiData.itemCategories) {
            const cat = apiData.itemCategories[id];
            cat.parent = cat.parent_id;
            delete cat.parent_id;
            cat.children = cat.child_ids;
            delete cat.child_ids;
        }
        apiData.handbookCategories = structuredClone(data.HandbookCategory);
        for (const id in apiData.handbookCategories) {
            const cat = apiData.handbookCategories[id];
            cat.parent = cat.parent_id;
            delete cat.parent_id;
            cat.children = cat.child_ids;
            delete cat.child_ids;
        }
        apiData.fleaMarket = structuredClone(data.FleaMarket);
        apiData.armorMaterials = structuredClone(data.ArmorMaterial);
        apiData.playerLevels = structuredClone(data.PlayerLevel);
        apiData.mastering = structuredClone(data.Mastering);
        apiData.skills = structuredClone(data.Skill);
        apiData.specialItems = structuredClone(data.SpecialItems);
        apiData.settings = {
            scavCooldownSeconds: this.globals.config.SavagePlayCooldown,
            globalMaxTraders: this.globals.config.MaxLoyaltyLevelForAll,
        };

        let gpValue = 0;
        for (const barter of barters) {
            if (barter.requiredItems.length !== 1) {
                continue;
            }
            const reqItem = apiData.items[barter.requiredItems[0].item];
            if (reqItem.id !== '5d235b4d86f7742e017bc88a') {
                continue;
            }
            const coinCount = barter.requiredItems[0].count;
            const rewardItem = apiData.items[barter.rewardItems[0].item];
            if (!rewardItem) {
                continue;
            }
            if (rewardItem.types.includes('noFlea')) {
                continue;
            }
            const lastOfferCount = rewardItem.lastOfferCount ?? 0;
            if (lastOfferCount < 10) {
                continue;
            }
            const rewardCount = barter.rewardItems[0].count;
            const unitCost = coinCount / rewardCount;
            const rewardValue = Math.min(rewardItem.lastLowPrice, rewardItem.avg24hPrice);
            if (!rewardValue) {
                continue;
            }
            const coinValue = rewardValue / unitCost;
            gpValue = Math.max(gpValue, coinValue);
        }
        apiData.settings.gpCoinValue = Math.round(gpValue);

        await this.r2Put(`${gameMode}/items`,
            {data: apiData, translations: [
                '$.data.items.*.name',
                '$.data.items.*.shortName',
                '$.data.items.*.description',
                '$.data.items.*.properties.slots[*].name',
                '$.data.items.*.properties.zones[*]',
                '$.data.items.*.properties.armorType',
                '$.data.items.*.properties.armorSlots[*].name',
                '$.data.items.*.properties.armorSlots[*].zones[*]',
                '$.data.items.*.properties.armorSlots[*].armorType',
                '$.data.items.*.properties.stimEffects[*].type',
                '$.data.items.*.properties.fireModes[*]',
                '$.data.items.*.properties.content[*]',
                '$.data.fleaMarket.*.name',
                '$.data.armorMaterial.*.name',
                '$.data.skills.*.name',
                '$.data.itemCategories.*.name',
                '$.data.handbookCategories.*.name',
            ]},
        );
        //await this.r2Put(`lang`, {data: Object.keys(this.itemsLocale.locale).sort(), translations: []});
    }

    async updateFleaPrices(gameMode) {
        const fleaPriceData = {
            data: {
                currencies: structuredClone(this.currencyFleaData),
                prices: {},
            },
            translations: [],
        };
        for (const [itemId, item] of this.itemMap.entries()) {
            fleaPriceData.data.prices[itemId] = {};
            for (const currencyLower in item.prices[gameMode]) {
                if (!item.prices[gameMode]?.[currencyLower]?.lastLowPrice) {
                    continue;
                }
                if (this.globals.config.RagFair.AllowedCurrencies.length !== 0 && !this.globals.config.RagFair.AllowedCurrencies.includes(currencyLower.toUpperCase())) {
                    continue;
                }
                fleaPriceData.data.prices[itemId][currencyLower.toUpperCase()] = item.prices[gameMode][currencyLower];
            }
            if (!Object.keys(fleaPriceData.data.prices[itemId]).length) {
                delete fleaPriceData.data.prices[itemId];
            }
        }
        await this.r2Put(`${gameMode}/prices`, fleaPriceData).catch(error => {
            this.logger.log(`Error updating ${gameMode} flea-prices: ${error}`);
        });
    }
}

const catNameToEnum = (sentence) => {
    return sentence.replace(/(?:^\w|[A-Z]|\b\w|\s+)/g,
    function(word, i) {
       if (+word === 0)
          return '';
       return i === 0 ? word :
       word.toUpperCase();
    }).replace(/[^a-zA-Z0-9]+/g, '');
};


const mappingProperties = {
    // 'BlindnessProtection',
    // 'speedPenaltyPercent',
    // 'mousePenalty',
    // 'weaponErgonomicPenalty',
    // 'armorZone',
    // 'ArmorMaterial',
    // 'headSegments',
    'BlocksEarpiece': 'blocksHeadphones',
    // 'DeafStrength',
    'MaxDurability': 'maxDurability',
    'armorClass': 'armorClass',
    'Accuracy': 'accuracyModifier',
    'Recoil': 'recoilModifier',
    'Ergonomics': 'ergonomicsModifier',
    'Weight': 'weight',
    'Width': 'width',
    'Height': 'height',
    'StackMaxSize': 'stackMaxSize',
    'Tracer': 'tracer',
    'TracerColor': 'tracerColor',
    'ammoType': 'ammoType',
    'ProjectileCount': 'projectileCount',
    'Damage': 'damage',
    'ArmorDamage': 'armorDamage',
    'FragmentationChance': 'fragmentationChance',
    'RicochetChance': 'ricochetChance',
    'PenetrationChance': 'penetrationChance',
    'PenetrationPower': 'penetrationPower',
    'ammoAccr': 'accuracy',
    'ammoRec': 'recoil',
    'InitialSpee': 'initialSpeed',
    'Velocity': 'velocity',
    'Loudness': 'loudness',
};

const getGrid = (item) => {
    if(!item._props.Grids){
        return false;
    }

    const gridData = {
        pockets: [],
        totalSize: 0,
    };

    for(const grid of item._props.Grids){
        gridData.totalSize = gridData.totalSize + grid._props.cellsH * grid._props.cellsV;
        gridData.pockets.push({
            height: grid._props.cellsH,
            width: grid._props.cellsV
        });
    }

    return gridData;
};

const disabledSkills = [
    'AdvancedModding',
    'Barter',
    'Freetrading',
    'Memory',
    'ProneMovement',
    'RecoilControl',
    'Sniping',
    'WeaponModding',
];


const handbookCategoryBackgroundColors = {
    '5b5f71b386f774093f2ecf11': { // Functional mods
        r: 255 * 0.1569,
        g: 255 * 0.3059,
        b: 255 * 0.3922,
        alpha: 1,
    },
    '5b5f750686f774093e6cb503': { // Gear mods
        r: 255 * 0.121,
        g: 255 * 0.301,
        b: 255 * 0.164,
        alpha: 1,
    },
    '5b5f75b986f77447ec5d7710': { // Vital parts
        r: 255 * 0.301,
        g: 255 * 0.205,
        b: 255 * 0.152,
        alpha: 1,
    },
};

export default UpdateItemCacheJob;
