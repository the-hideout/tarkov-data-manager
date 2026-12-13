import express from 'express';

import dbConnection from '../modules/db-connection.mjs';
import webhookApi from '../modules/webhook-api.mjs';

const router = express.Router();

router.get('/', (req, res) => {
    res.render('webhooks');
});

router.get('/get', async (req, res) => {
    const webhooks = await dbConnection.query('SELECT * FROM webhooks');
    res.json(webhooks);
});

router.post('/', async (req, res) => {
    //add
    const response = {message: 'No changes made.', errors: []};
    if (!req.body.name) {
        response.errors.push('Name cannot be blank');
    }
    if (!req.body.url) {
        response.errors.push('URL cannot be blank');
    }
    if (response.errors.length > 0) {
        res.json(response);
        return;
    }
    const WEBHOOK_BASE = 'https://discord.com/api/webhooks/';
    let webhookUrl = req.body.url.replace(WEBHOOK_BASE, '');
    const pattern = /^\d+\/[a-zA-Z0-9-_]+$/;
    if (!webhookUrl.match(pattern)) {
        response.errors.push('Not a valid webhook url');
        res.json(response);
        return;
    }
    try {
        const hookCheck = await dbConnection.query('SELECT * FROM webhooks WHERE name=? OR url=?', [req.body.name, webhookUrl]);
        for (let i = 0; i < hookCheck.length; i++) {
            if (hookCheck[i].name === req.body.name) {
                response.errors.push(`Webhook with name ${req.body.name} already exists`);
            }
            if (hookCheck[i].url === webhookUrl) {
                response.errors.push(`Webhook with url ${webhookUrl} already exists`);
            }
        }
        if (hookCheck.length > 0) {
            res.json(response);
            return;
        }
    } catch (error) {
        response.errors.push(error.message);
        res.json(response);
        return;
    }
    try {
        console.log(`creating webhook: ${req.body.name} ${webhookUrl}`);
        await dbConnection.query('INSERT INTO webhooks (name, url) VALUES (?, ?)', [req.body.name, webhookUrl]);
        webhookApi.refresh();
        response.message = `Created webhook ${req.body.name}`;
    } catch (error) {
        response.errors.push(error.message);
    }
    console.log('sending response', response);
    res.json(response);
});

router.put('/:id', async (req, res) => {
    //edit
    const response = {message: 'No changes made.', errors: []};
    try {
        let hookCheck = await dbConnection.query('SELECT * from webhooks WHERE id=?', [req.params.id]);
        if (hookCheck.length == 0) {
            response.errors.push(`Webhook not found`);
            res.json(response);
            return;
        }
        const WEBHOOK_BASE = 'https://discord.com/api/webhooks/';
        let webhookUrl = req.body.url.replace(WEBHOOK_BASE, '');
        const pattern = /^\d+\/[a-zA-Z0-9-_]+$/;
        if (!webhookUrl.match(pattern)) {
            response.errors.push('Not a valid webhook url');
            res.json(response);
            return;
        }
        const oldValues = hookCheck[0];
        hookCheck = await dbConnection.query('SELECT * from webhooks WHERE id<>? AND (name=? OR url=?)', [req.params.id, req.body.name, webhookUrl]);
        for (let i = 0; i < hookCheck.length; i++) {
            if (hookCheck[i].name === req.body.name) {
                response.errors.push(`Webhook with name ${req.body.name} already exists`);
            }
            if (hookCheck[i].url === webhookUrl) {
                response.errors.push(`Webhook with url ${webhookUrl} already exists`);
            }
        }
        if (hookCheck.length > 0) {
            res.json(response);
            return;
        }
        const updates = {};
        if (req.body.name && req.body.name !== oldValues.name) {
            updates.name = req.body.name;
        }
        if (webhookUrl !== oldValues.url) {
            updates.url = webhookUrl;
        }
        const updateFields = [];
        const updateValues = [];
        for (const field in updates) {
            updateFields.push(field);
            updateValues.push(updates[field]);
        }
        if (updateFields.length > 0) {
            updateValues.push(req.params.id);
            await dbConnection.query(`UPDATE webhooks SET ${updateFields.map(field => {
                return `${field} = ?`;
            }).join(', ')} WHERE id=?`, updateValues);
            webhookApi.refresh();
            response.message = `Updated ${updateFields.join(', ')}`;
            console.log(`Edited webhook ${req.params.id}: ${updateFields.join(', ')}`)
        }
    } catch (error) {
        response.errors.push(error.message);
    }
    res.json(response);
});

router.delete('/:id', async (req, res) => {
    const response = {message: 'No changes made.', errors: []};
    try {
        let deleteResult = await dbConnection.query('DELETE FROM webhooks WHERE id=?', [req.params.id]);
        if (deleteResult.affectedRows > 0) {
            console.log(`Deleted webhook ${req.params.id}`);
            response.message = `Webhook deleted`;
            webhookApi.refresh();
        } else {
            response.errors.push(`Webhook ${req.params.id} not found`);
        }
    } catch (error) {
        response.errors.push(error.message);
    }
    res.json(response);
});

export default router;
