import fs from 'node:fs';
import path from 'node:path';

import express from 'express';
import chalk from 'chalk';
import { DateTime } from 'luxon';

import jobs from '../jobs/index.mjs';
import dbConnection from '../modules/db-connection.mjs';

const logsDir = path.join(import.meta.dirname, '..', 'logs');

const router = express.Router();

router.get('/', (req, res) => {
    res.render('crons', {
        runningJobs: jobs.schedules().filter(j => j.running).map(j => {
            return {
                name: j.name,
                started: DateTime.fromJSDate(j.startDate).toRelative(),
            };
        }),
        usedConnections: dbConnection.connectionsInUse(),
    });
});

router.get('/get', async (req, res) => {
    res.json(jobs.schedules());
});

router.get('/get/:name', async (req, res) => {
    try {
        const logMessages = JSON.parse(fs.readFileSync(path.join(logsDir, req.params.name+'.log'), {encoding: 'utf8'}));
        res.json(logMessages);
        return;
    } catch (error) {
        console.log(chalk.red(`Error retrieving ${req.params.name} job log`), error);
    }
    res.json([]);
});

router.get('/get-current/:name', async (req, res) => {
    try {
        let logMessages = jobs.currentLog(req.params.name);
        if (logMessages) {
            return res.json(logMessages);
        }
        logMessages = JSON.parse(fs.readFileSync(path.join(logsDir, req.params.name+'.log'), {encoding: 'utf8'}));
        res.json(logMessages);
        return;
    } catch (error) {
        console.log(chalk.red(`Error retrieving ${req.params.name} job log`), error);
    }
    res.json([]);
});

router.post('/set', async (req, res) => {
    const response = {
        success: true,
        message: `${req.body.jobName} job updated to ${req.body.schedule}`,
        errors: []
    };
    try {
        jobs.setSchedule(req.body.jobName, req.body.schedule);
    } catch (error) {
        console.log(chalk.red(`Error setting ${req.body.jobName} job schedule`), error);
        response.success = false;
        response.message = `Error setting ${req.body.jobName} job schedule`;
        response.errors.push(error.toString());
    }
    res.json(response);
});

router.get('/run/:name', async (req, res) => {
    const response = {
        success: true,
        message: `${req.params.name} job started`,
        errors: []
    };
    try {
        const startDate = new Date();
        await jobs.runJob(req.params.name);
        response.message = `${req.params.name} job finished in ${new Date - startDate} ms`;
    } catch (error) {
        console.log(chalk.red(`Error running ${req.params.name} job`), error);
        response.success = false;
        response.message = `Error running ${req.params.name} job`;
        response.errors.push(error.toString());
    }
    res.json(response);
});

router.get('/stop/:name', async (req, res) => {
    const response = {
        success: true,
        message: `${req.params.name} job stopped`,
        errors: []
    };
    try {
        const startDate = new Date();
        await jobs.abortJob(req.params.name);
        response.message = `${req.params.name} job stopped after ${new Date - startDate} ms`;
    } catch (error) {
        console.log(chalk.red(`Error stopping ${req.params.name} job`), error);
        response.success = false;
        response.message = `Error stopping ${req.params.name} job`;
        response.errors.push(error.toString());
    }
    res.json(response);
});

export default router;
