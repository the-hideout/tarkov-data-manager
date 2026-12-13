import express from 'express';

import dbConnection from '../modules/db-connection.mjs';

const router = express.Router();

router.get('/', (req, res) => {
    res.render('wipes');
});

router.get('/get', async (req, res) => {
    const wipes = await dbConnection.query('SELECT * FROM wipe');
    res.json(wipes);
});

router.post('/', async (req, res) => {
    //add
    const response = {message: 'No changes made.', errors: []};
    if (!req.body.start_date) {
        response.errors.push('Start date cannot be blank');
    }
    if (!req.body.version) {
        response.errors.push('Version cannot be blank');
    }
    if (response.errors.length > 0) {
        res.json(response);
        return;
    }
    try {
        const wipeCheck = await dbConnection.query('SELECT * FROM wipe WHERE start_date=? OR version=?', [req.body.start_date, req.body.version]);
        for (const wipe of wipeCheck) {
            if (wipe.start_date === req.body.start_date) {
                response.errors.push(`Wipe with start date ${req.body.start_date} already exists`);
            }
            if (wipe.version === req.body.version) {
                response.errors.push(`Wipe with version ${req.body.version} already exists`);
            }
        }
        if (wipeCheck.length > 0) {
            res.json(response);
            return;
        }
    } catch (error) {
        response.errors.push(error.message);
        res.json(response);
        return;
    }
    try {
        console.log(`creating wipe: ${req.body.start_date} ${req.body.version}`);
        const result = await dbConnection.query('INSERT INTO wipe (start_date, version) VALUES (?, ?)', [req.body.start_date, req.body.version]);
        let lastPriceId = 0;
        const lastPrice = await dbConnection.query('SELECT id FROM price_data WHERE game_mode = 0 ORDER BY id DESC LIMIT 1');
        if (lastPrice.length > 0) {
            lastPriceId = lastPrice[0].id;
        }
        await dbConnection.query('UPDATE wipe SET cuttoff_price_id=? WHERE id=?', [lastPriceId, result.insertId]);
        response.message = `Created wipe ${req.body.start_date} ${req.body.version}`;
    } catch (error) {
        response.errors.push(error.message);
    }
    res.json(response);
});

router.put('/:id', async (req, res) => {
    const response = {message: 'No changes made.', errors: []};
    try {
        await dbConnection.query('UPDATE wipe SET start_date=?, version=? WHERE id=?', [req.body.start_date, req.body.version, req.params.id]);
        response.message = `Wipe updated to ${req.body.start_date} (${req.body.version})`;
    } catch (error) {
        response.errors.push(error.message);
    }
    res.send(response);
});

router.delete('/:id', async (req, res) => {
    const response = {message: 'No changes made.', errors: []};
    try {
        let deleteResult = await dbConnection.query('DELETE FROM wipe WHERE id=?', [req.params.id]);
        if (deleteResult.affectedRows > 0) {
            console.log(`Deleted wipe ${req.params.id}`);
            response.message = `Wipe deleted`;
        } else {
            response.errors.push(`Wipe ${req.params.id} not found`);
        }
    } catch (error) {
        response.errors.push(error.message);
    }
    res.json(response);
});

export default router;
