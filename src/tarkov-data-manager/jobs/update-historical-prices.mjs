import DataJob from '../modules/data-job.mjs';
import { getArchivedPrices, getCurrencyLabels } from '../modules/archived-prices.mjs';

const historicalPriceDays = 30;

class UpdateHistoricalPricesJob extends DataJob {
    constructor(options) {
        super({...options, name: 'update-historical-prices'});
        this.kvName = 'historical_price_data';
        this.idSuffixLength = 1;
        this.apiType = 'historicalPricePoint';
    }

    async run() {
        this.kvData = {};
        const priceWindow = new Date(new Date().setDate(new Date().getDate() - historicalPriceDays));
        const currencyLabels = await getCurrencyLabels(this);
        for (const gameMode of this.gameModes) {
            this.kvData[gameMode.name] = {};
            this.archivedPrices = await getArchivedPrices(this, gameMode, currencyLabels);

            const itemPriceData = {};
            this.logger.time(`historical-prices-query-${gameMode.name}`);
            const rowCount = await this.streamQuery(`
                SELECT
                    item_id, timestamp, price_min, price_avg, offer_count, currency_id
                FROM
                    price_historical
                WHERE
                    timestamp > ? AND
                    game_mode = ?
                ORDER BY item_id, timestamp
            `, [priceWindow, gameMode.value], (row) => {
                itemPriceData[row.item_id] ??= [];
                itemPriceData[row.item_id].push({
                    priceMin: row.price_min,
                    price: Math.round(row.price_avg),
                    offerCount: row.offer_count,
                    timestamp: row.timestamp.getTime(),
                    currency: currencyLabels[row.currency_id],
                });
            });
            this.logger.timeEnd(`historical-prices-query-${gameMode.name}`);
            this.logger.log(`Retrieved ${rowCount} ${gameMode.name} prices after ${priceWindow} for ${Object.keys(itemPriceData).length} items`);
    
            this.kvData[gameMode.name][this.apiType] = itemPriceData;
            await this.cloudflarePut(this.kvData[gameMode.name], this.kvName, gameMode.name);
            await this.updateStaticApi(this.kvData[gameMode.name], gameMode.name).catch(error => {
                this.logger.error(`Error updating JSON API: ${error}`);
            });
            this.logger.log(`Uploaded ${gameMode.name} historical prices`);
        }
        this.logger.success('Done with historical prices');
        return this.kvData;
    }

    async updateStaticApi(data, gameMode) {
        const itemIds = [...new Set([...Object.keys(data.historicalPricePoint), ...Object.keys(this.archivedPrices)])];
        const puts = [];
        const purgeUrls = [];
        for (const id of itemIds) {
            puts.push(this.r2Put(`${gameMode}/prices/${id}`, {
                data: [
                    ...this.archivedPrices[id] ?? [],
                    ...data.historicalPricePoint[id] ?? [],
                ],
                translations: []
            }, {skipPurge: true}).then(url => {
                if (!url) {
                    return;
                }
                purgeUrls.push(url);
            }));
            if (puts.length >= 100) {
                await Promise.all(puts);
                puts.length = 0;
            }
        }
        await Promise.all(puts);
        await this.purgeCachePrefix(purgeUrls);
    }
}

export default UpdateHistoricalPricesJob;
