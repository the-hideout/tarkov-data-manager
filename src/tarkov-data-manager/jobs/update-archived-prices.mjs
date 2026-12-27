import DataJob from '../modules/data-job.mjs';
import { getArchivedPrices, getCurrencyLabels } from '../modules/archived-prices.mjs';

class UpdateArchivedPricesJob extends DataJob {
    constructor(options) {
        super({...options, name: 'update-archived-prices'});
        this.kvName = 'archived_price_data';
        this.idSuffixLength = 1;
        this.apiType = 'ArchivedPrices';
    }

    async run() {
        this.kvData = {};
        const currencyLabels = await getCurrencyLabels(this);
        for (const gameMode of this.gameModes) {
            this.kvData[gameMode.name] = {};
            this.kvData[gameMode.name][this.apiType] = await getArchivedPrices(this, gameMode, currencyLabels);
            await this.cloudflarePut(this.kvData[gameMode.name], this.kvName, gameMode.name);
            this.logger.log(`Uploaded ${gameMode.name} prices`);
        }

        this.logger.success('Done with archived prices');
        // Possibility to POST to a Discord webhook here with cron status details
        return this.kvData;
    }
}

export default UpdateArchivedPricesJob;
