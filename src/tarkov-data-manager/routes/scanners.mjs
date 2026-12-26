import express from 'express';
import bodyParser from 'body-parser';

import dbConnection from '../modules/db-connection.mjs';
import scannerApi from '../modules/scanner-api.mjs';

const urlencodedParser = bodyParser.urlencoded({ extended: false });

// JSON for embedding in an inline <script>; escaping < keeps a value from closing the tag
const toScriptJson = (value) => JSON.stringify(value).replace(/</g, '\\u003c');

const router = express.Router();

router.get('/', (req, res) => {
    const scannerFlags = [];
    for (const flagName in scannerApi.scannerFlags) {
        const flagValue = scannerApi.scannerFlags[flagName];
        if (!flagValue) continue;
        scannerFlags.push({
            name: flagName,
            value: flagValue,
            label: flagName.replace(/[A-Z]/g, capLetter => ' ' + capLetter.toLowerCase()),
        });
    }
    res.render('scanners', {
        scannerFlags,
        //wsPasswordJson: toScriptJson(process.env.WS_PASSWORD ?? ''),
        userFlagsJson: toScriptJson(scannerApi.userFlags),
    });
});

router.get('/get-users', async (req, res) => {
    const results = await Promise.all([dbConnection.query(`SELECT * FROM scanner_user`), dbConnection.query(`SELECT * FROM scanner`)]);
    const users = results[0].map(user => {
        const scanners = [];
        for (const scanner of results[1]) {
            if (scanner.scanner_user_id === user.id) scanners.push(scanner);
        }
        return {
            ...user,
            scanners: scanners
        }
    });
    res.json(users);
});

router.post('/add-user', urlencodedParser, async (req, res) => {
    const response = {message: 'No changes made.', errors: []};
    if (!req.body.username) {
        response.errors.push('Username cannot be blank');
    }
    if (!req.body.password) {
        response.errors.push('Password cannot be blank');
    }
    if (response.errors.length > 0) {
        res.send(response);
        return;
    }
    try {
        const userCheck = await scannerApi.getUserByName(req.body.username);
        if (userCheck) {
            response.errors.push(`User ${req.body.username} already exists`);
            res.send(response);
            return;
        }
    } catch (error) {
        response.errors.push(error.message);
        res.send(response);
        return;
    }
    try {
        const user_disabled = req.body.user_disabled ? 1 : 0;
        await scannerApi.addUser(req.body.username, req.body.password, user_disabled);
        response.message = `Created user ${req.body.username}`;
    } catch (error) {
        response.errors.push(error.message);
    }
    console.log('sending response', response);
    res.send(response);
});

router.post('/edit-user', urlencodedParser, async (req, res) => {
    const response = {message: 'No changes made.', errors: []};
    try {
        const id = req.body.user_id;
        const userCheck = await scannerApi.getUser(id);
        if (!userCheck) {
            response.errors.push(`User not found`);
            res.send(response);
            return;
        }
        const updates = {};
        if (req.body.username && req.body.username !== userCheck.username) {
            updates.username = req.body.username;
        }
        if (req.body.password && req.body.password !== userCheck.password) {
            updates.password = req.body.password;
        }
        const disabled = req.body.user_disabled || 0;
        if (disabled != userCheck.disabled) {
            updates.disabled = disabled;
        }
        await scannerApi.editUser(userCheck.id, updates);
    } catch (error) {
        response.errors.push(error.message);
    }
    res.send(response);
});

router.post('/delete-user', urlencodedParser, async (req, res) => {
    const response = {message: 'No changes made.', errors: []};
    try {
        let deleted = await scannerApi.deleteUser(req.body.username);
        if (deleted) {
            response.message = `User ${req.body.username} deleted`;
        } else {
            response.errors.push(`User ${req.body.username} not found`);
        }
    } catch (error) {
        response.errors.push(error.message);
    }
    res.send(response);
});

router.post('/user-flags', urlencodedParser, async (req, res) => {
    const response = {message: 'No changes made.', errors: []};
    try {
        await scannerApi.setUserFlags(req.body.id, req.body.flags);
        response.message = `Set flags to ${req.body.flags}`;
    } catch (error) {
        response.errors.push(error.message);
    }
    res.send(response);
});

router.post('/scanner-flags', urlencodedParser, async (req, res) => {
    const response = {message: 'No changes made.', errors: []};
    try {
        await scannerApi.setScannerFlags(req.body.id, req.body.flags);
        response.message = `Set flags to ${req.body.flags}`;
    } catch (error) {
        response.errors.push(error.message);
    }
    res.send(response);
});

export default router;
