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
                for (const currencyName in itemPrice.fleaPrices) {
                    const currency = currencies.find(c => c.short_name === currencyName);
                    if (!currency) {
                        this.logger.warn(`Currency ${currencyName} is not a recognized currency`);
                        continue;
                    }
                    let currencyPriceCount = 0;
                    const lastPrice = lastPrices[itemPrice.tarkovId]?.[currency.id];
                    const lastPriceTimestamp = Math.max(
                        lastPrice?.timestamp?.getTime() ?? 0,
                        item.lastScan?.getTime() ?? 0,
                    );
                    const lastPriceDate = new Date(lastPriceTimestamp);
                    const latestPriceDate = new Date(itemPrice.fleaPrices[currency.short_name].latestPriceSample.sampleTimeEpoch * 1000);
                    if (lastPriceDate < latestPriceDate) {
                        let minPrice = itemPrice.fleaPrices[currency.short_name].latestPriceSample.minPrice;
                        options.offerCount ??= {};
                        options.offerCount[currency.id] = itemPrice.fleaPrices[currency.short_name].latestPriceSample.listingCount;
                        const latestSupplyPressure = structuredClone(itemPrice.fleaPrices[currency.short_name].latestPriceSample.latestSupplyPressure);
                        // we need to add preset prices back into the base weapon
                        const presets = item.types.includes('gun') ? this.presets[item.id] ?? [] : [];
                        for (const preset of presets) {
                            const presetPrice = latestPrices.find(p => p.tarkovId === preset.id);
                            if (!presetPrice) {
                                continue;
                            }
                            // there are prices for this preset
                            if (!presetPrice.latestPriceSample.minPrice) {
                                continue;
                            }
                            // there is a minimum price
                            if (presetPrice.latestPriceSample.minPrice < minPrice) {
                                minPrice = presetPrice.latestPriceSample.minPrice;
                                // update minimum price
                            }
                            options.offerCount[currency.id] += presetPrice.latestPriceSample.listingCount;
                            for (const scan of presetPrice.latestPriceSample.latestSupplyPressure) {
                                const existingScan = latestSupplyPressure.find(s => s.price === scan.price);
                                if (existingScan) {
                                    existingScan.offers.push(...scan.offers);
                                } else {
                                    latestSupplyPressure.push(scan);
                                }
                            }
                        }
                        latestSupplyPressure.sort((a, b) => a.price - b.price);
                        options.timestamp = latestPriceDate;
                        if (minPrice) {
                            // insert new prices
                            newPrices++;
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
                        } else {
                            // no new prices for this currency
                            continue;
                        }
                    } else if (lastPriceDate.getTime() === latestPriceDate.getTime()) {
                        current++;
                    } else {
                        //this.logger.log(`${item.name} ${item.id} current price older than last price: last price: ${lastPriceDate} current price: ${latestPriceDate}`);
                    }
                }
                if (options.itemPrices.length) {
                    //options.itemPrices = options.itemPrices.slice(0, 12);
                    //this.logger.log(`${item.name} ${item.id} ${options.itemPrices.length} New prices: ${itemPrice.latestPriceSample.minPrice}, ${itemPrice.latestPriceSample.robustAvgPrice}`);
                    insertActions.push(scannerApi.insertPrices(options).then(response => {
                        return {item, response};
                    }).catch(error => {
                        this.addJobSummary(`${item.name} ${item.id}: ${error.message}`, 'Price Insert Error');
                        this.logger.log(`Error inserting ${item.name} ${item.id} prices: ${error.message}`);
                    }));
                } else {
                    // set item scanned
                    //this.logger.log(`${item.name} ${item.id} scanned`);
                    newScanned++;
                    options.scanned = true;
                    scannedActions.push(scannerApi.releaseItem(options).catch(error => {
                        this.addJobSummary(`${item.name} ${item.id}: ${error.message}`, 'Set Scanned Error');
                        this.logger.log(`Error setting ${item.name} ${item.id} scanned: ${error.message}`);
                    }));
                }
            }
            await Promise.all(insertActions).then(responses => {
                for (const response of responses) {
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
            await Promise.all(insertActions);
            this.logger.log(`${gameMode}: ${current} items already current, inserted ${newPrices} new prices, set ${newScanned} additional items as scanned`);
        }
    }

    roundDateToNearestSecond(date) {
        const roundedMilliseconds = Math.round(date.getTime() / 1000) * 1000;
        return new Date(roundedMilliseconds);
    }
}

export default UpdateFleaPricesJob;
