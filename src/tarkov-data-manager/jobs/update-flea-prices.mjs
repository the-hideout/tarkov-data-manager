import DataJob from '../modules/data-job.mjs';
import spApi from '../modules/tarkov-data-sp.mjs';
import remoteData from '../modules/remote-data.mjs';
import scannerApi from '../modules/scanner-api.mjs';
import gameModes from '../modules/game-modes.mjs';

class UpdateFleaPricesJob extends DataJob {
    constructor(options) {
        super({...options, name: 'update-flea-prices'});
        this.saveFields.push('failedLastRun');
        this.failedLastRun = {};
        for (const gameMode of gameModes) {
            this.failedLastRun[gameMode.name] = new Set();
        }
    }

    async run() {
        const scannerUserName = 'sp-prices';
        const scannerName = 'sp-prices';
        const updateGameModes = [
            'regular',
            'pve',
            'pvp-season',
        ];
        for (const gameModeInfo of gameModes) {
            if (!updateGameModes.includes(gameModeInfo.name)) {
                continue;
            }
            const gameMode = gameModeInfo.name;
            const [
                latestPrices,
                lastPrices,
                currencies,
                items,
                scannerOptions,
            ] = await Promise.all([
                spApi.fleaPrices({gameMode, download: true}).then(fleaData => {
                    this.failedLastRun[gameMode].delete(`flea-data-${gameMode}`);
                    return fleaData;
                }).catch(error => {
                    if (this.failedLastRun[gameMode].has(`flea-data-${gameMode}`)) {
                        return Promise.reject(new Error(`Error retrieving ${gameMode} flea prices: ${error}`));
                    }
                    this.failedLastRun[gameMode].add(`flea-data-${gameMode}`);
                    return [];
                }),
                this.query(`
                    SELECT
                        a.item_id,
                        a.price_min as price,
                        a.price_avg as avg,
                        timestamp,
                        a.game_mode,
                        a.currency_id
                    FROM
                        price_historical a
                    INNER JOIN (
                        SELECT
                            MAX(timestamp) AS max_timestamp,
                            item_id,
                            game_mode,
                            currency_id
                        FROM 
                            price_historical
                        WHERE
                            game_mode=?
                        GROUP BY
                            item_id, game_mode, currency_id
                    ) b
                    ON
                        a.item_id = b.item_id AND a.timestamp = b.max_timestamp AND a.game_mode = b.game_mode AND a.currency_id = b.currency_id
                `, [gameModeInfo.value]).then(results => {
                    return results.reduce((all, current) => {
                        all[current.item_id] ??= {};
                        all[current.item_id][current.currency_id] = current;
                        return all;
                    }, {});
                }),
                this.query(`SELECT * FROM currencies`),
                remoteData.get(),
                scannerApi.getUsers().then(users => {
                    const user = users[scannerUserName];
                    if (!user) {
                        return Promise.reject(new Error(`Scanner user ${scannerUserName} not found`));
                    }
                    return scannerApi.getScanner({user, scannerName}, true).then(scanner => {
                        return {
                            user,
                            scannerName,
                            scanner,
                            sessionMode: gameMode,
                            offersFrom: 2,
                        };
                    });
                }),
            ]);
            this.presets = Object.values(remoteData.getPresets()).reduce((all, current) => {
                all[current.properties.items[0]._tpl] ??= [];
                all[current.properties.items[0]._tpl].push(current);
                return all;
            }, {});
            const insertActions = [];
            const scannedActions = [];
            this.logger.log(`Retrieved ${latestPrices.length} flea prices`);
            let newPrices = 0;
            let newScanned = 0;
            let current = 0;
            for (const itemPrice of latestPrices) {
                const item = items.get(itemPrice.tarkovId);
                if (!item) {
                    // we don't have this item
                    continue;
                }
                const options = {
                    ...scannerOptions,
                    itemId: item.id,
                    itemPrices: [],
                };
                // tracks whether any currency has a sample we haven't processed yet
                let hasNewSample = false;
                for (const currencyName in itemPrice.fleaPrices) {
                    const currency = currencies.find(c => c.short_name.toLowerCase() === currencyName.toLowerCase());
                    if (!currency) {
                        this.logger.warn(`Currency ${currencyName} is not a recognized currency`);
                        continue;
                    }
                    const latestSample = itemPrice.fleaPrices[currencyName]?.latestPriceSample;
                    if (!latestSample) {
                        continue;
                    }
                    const latestPriceDate = new Date(latestSample.sampleTimeEpoch * 1000);
                    // the last price we stored for this currency
                    const lastPriceTimestamp = lastPrices[itemPrice.tarkovId]?.[currency.id]?.timestamp?.getTime() ?? 0;
                    // item.lastScan is shared by all currencies, so only use it to decide whether
                    // a sample without prices has already been processed, not to block inserts
                    const lastProcessedTimestamp = Math.max(lastPriceTimestamp, item.lastScan?.getTime() ?? 0);
                    if (latestPriceDate.getTime() <= lastPriceTimestamp) {
                        // already have this currency's latest prices
                        continue;
                    }
                    let minPrice = latestSample.minPrice;
                    let listingCount = latestSample.listingCount;
                    const latestSupplyPressure = structuredClone(latestSample.latestSupplyPressure ?? []);
                    // we need to add preset prices back into the base weapon
                    const presets = item.types.includes('gun') ? this.presets[item.id] ?? [] : [];
                    for (const preset of presets) {
                        const presetSample = latestPrices.find(p => p.tarkovId === preset.id)?.fleaPrices?.[currencyName]?.latestPriceSample;
                        if (!presetSample) {
                            continue;
                        }
                        // there are prices for this preset in this currency
                        if (!presetSample.minPrice) {
                            continue;
                        }
                        // there is a minimum price
                        if (!minPrice || presetSample.minPrice < minPrice) {
                            minPrice = presetSample.minPrice;
                            // update minimum price
                        }
                        listingCount += presetSample.listingCount;
                        for (const scan of presetSample.latestSupplyPressure ?? []) {
                            const existingScan = latestSupplyPressure.find(s => s.price === scan.price);
                            if (existingScan) {
                                existingScan.offers.push(...scan.offers);
                            } else {
                                latestSupplyPressure.push(structuredClone(scan));
                            }
                        }
                    }
                    if (!minPrice && latestPriceDate.getTime() <= lastProcessedTimestamp) {
                        // no prices, and this sample was already processed
                        continue;
                    }
                    hasNewSample = true;
                    // use the newest sample time across all currencies
                    if (!options.timestamp || options.timestamp < latestPriceDate) {
                        options.timestamp = latestPriceDate;
                    }
                    if (!minPrice) {
                        // no prices for this currency
                        continue;
                    }
                    latestSupplyPressure.sort((a, b) => a.price - b.price);
                    // only record offer counts for currencies we're inserting prices for
                    options.offerCount ??= {};
                    options.offerCount[currency.id] = listingCount;
                    let currencyPriceCount = 0;
                    for (const scanned of latestSupplyPressure) {
                        for (let i = 0; i < scanned.offers.length && currencyPriceCount < 12; i++) {
                            currencyPriceCount++;
                            options.itemPrices.push({
                                seller: 'Player',
                                price: scanned.price,
                                currency: currency.id,
                            });
                        }
                    }
                }
                if (options.itemPrices.length) {
                    newPrices++;
                    //this.logger.log(`${item.name} ${item.id} ${options.itemPrices.length} New prices`);
                    insertActions.push(scannerApi.insertPrices(options).then(response => {
                        return {item, response};
                    }).catch(error => {
                        this.addJobSummary(`${item.name} ${item.id}: ${error.message}`, 'Price Insert Error');
                        this.logger.log(`Error inserting ${item.name} ${item.id} prices: ${error.message}`);
                    }));
                } else if (hasNewSample) {
                    // new sample(s) but no prices, so just set item scanned
                    //this.logger.log(`${item.name} ${item.id} scanned`);
                    newScanned++;
                    options.scanned = true;
                    scannedActions.push(scannerApi.releaseItem(options).catch(error => {
                        this.addJobSummary(`${item.name} ${item.id}: ${error.message}`, 'Set Scanned Error');
                        this.logger.log(`Error setting ${item.name} ${item.id} scanned: ${error.message}`);
                    }));
                } else {
                    current++;
                }
            }
            await Promise.all(insertActions).then(responses => {
                for (const response of responses) {
                    if (!response) {
                        // insert threw; already logged in the catch above
                        continue;
                    }
                    if (response.response.warnings?.length) {
                        this.logger.log(`Warning inserting ${response.item.name} ${response.item.id} prices: ${response.response.warnings.join(', ')}`)
                    }
                    if (!response.response.errors?.length) {
                        //this.logger.log(`${response.item.name} ${JSON.stringify(response.response.data, null, 4)}`)
                        continue;
                    }
                    this.logger.log(`Error inserting ${response.item.name} ${response.item.id} prices: ${response.response.errors.join(', ')}`)
                }
            });
            await Promise.all(scannedActions);
            this.logger.log(`${gameMode}: ${current} items already current, inserted prices for ${newPrices} items, set ${newScanned} additional items as scanned`);
        }
    }

    roundDateToNearestSecond(date) {
        const roundedMilliseconds = Math.round(date.getTime() / 1000) * 1000;
        return new Date(roundedMilliseconds);
    }
}

export default UpdateFleaPricesJob;
