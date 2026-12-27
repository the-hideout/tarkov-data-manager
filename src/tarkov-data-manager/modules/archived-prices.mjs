// streams the full archived price history for a game mode from the database
// ordering by the primary key (item_id, price_date, ...) avoids a filesort,
// so this is a single index scan
export const getArchivedPrices = async (job, gameMode, currencyLabels) => {
    const archivedPrices = {};
    job.logger.time(`archived-prices-query-${gameMode.name}`);
    const rowCount = await job.streamQuery(`
        SELECT
            item_id, price_date, price_min, price_avg, offer_count_min, offer_count_avg, currency_id
        FROM
            price_archive
        WHERE
            game_mode = ?
        ORDER BY item_id, price_date
    `, [gameMode.value], (row) => {
        archivedPrices[row.item_id] ??= [];
        archivedPrices[row.item_id].push({
            priceMin: row.price_min,
            price: row.price_avg,
            offerCountMin: row.offer_count_min ?? undefined,
            offerCount: row.offer_count_avg ?? undefined,
            timestamp: row.price_date.getTime(),
            currency: currencyLabels[row.currency_id],
        });
    });
    job.logger.timeEnd(`archived-prices-query-${gameMode.name}`);
    job.logger.log(`Retrieved ${rowCount} archived ${gameMode.name} prices for ${Object.keys(archivedPrices).length} items`);
    return archivedPrices;
};

export const getCurrencyLabels = async (job) => {
    const currencies = await job.query('SELECT * FROM currencies');
    return currencies.reduce((labels, current) => {
        labels[current.id] = current.short_name.toUpperCase();
        return labels;
    }, {});
};
