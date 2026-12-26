import fs from 'node:fs';
import path from 'node:path';

import express from 'express';
import formidable from 'formidable';

const validJsonDirs = [
    'cache',
    'dumps',
];

const router = express.Router();

router.get('/', (req, res) => {
    res.render('json', { jsonDirs: validJsonDirs });
});

router.get('/:dir', async (req, res) => {
    const response = {json: [], errors: []};
    const dir = req.params.dir;
    if (!validJsonDirs.includes(dir)) {
        response.errors.push(`${dir} is not a valid JSON directory`);
        return res.json(response);
    }
    const jsonFiles = fs.readdirSync(`./${dir}`).filter(file => file.endsWith('.json'));

    for (const file of jsonFiles) {
        var stats = fs.statSync(`./${dir}/${file}`);
        response.json.push({
            name: file,
            size: stats.size,
            modified: stats.mtime,
        });
    }
    response.json = response.json.sort((a, b) => a.name.localeCompare(b.name));
    res.json(response);
});

router.get('/:dir/:file', async (req, res) => {
    const dir = req.params.dir;
    let file = req.params.file;
    file = file.split('/').pop();
    file = file.split('\\').pop();
    if (!validJsonDirs.includes(dir) || !file.endsWith('.json')) {
        return res.status(404).send('Not found');
    }
    try {
        const jsonFile = fs.readFileSync(`./${dir}/${file}`);
        res.send(jsonFile);
    } catch (error) {
        return res.status(404).send(error.message);
    }
});

router.delete('/:dir/:file', async (req, res) => {
    const dir = req.params.dir;
    let file = req.params.file;
    file = file.split('/').pop();
    file = file.split('\\').pop();
    const response = {message: `${file} deleted`, errors: []};
    if (!validJsonDirs.includes(dir) || !file.endsWith('.json')) {
        response.message = 'Error deleting '+file;
        response.errors.push(`${dir} is not a valid directory`);
        return res.json(response);
    }
    try {
        fs.unlinkSync(`./${dir}/${file}`);
        res.send(response);
    } catch (error) {
        response.message = 'Error deleting '+file;
        response.errors.push(error.message);
        return res.json(response);
    }
});

router.post('/:dir', async (req, res) => {
    const response = {json: [], errors: []};
    const dir = req.params.dir;
    if (!validJsonDirs.includes(dir)) {
        response.errors.push(`${dir} is not a valid JSON directory`);
        return res.json(response);
    }
    const form = formidable({
        multiples: true,
        uploadDir: path.join(import.meta.dirname, '..', 'cache'),
    });
    const finish = (files) => {
        if (files) {
            let filesArr = files.file;
            for (const index in filesArr) {
                let file = filesArr[index];
                //console.log('removing', file.filepath);
                fs.rm(file.filepath, error => {
                    if (error) console.log(`Error deleting ${file.filepath}`, error);
                });
            }
        }
    };

    try {
        await new Promise((resolve, reject) => {
            form.parse(req, async (error, fields, files) => {
                if (error) {
                    finish(files);
                    return reject(error);
                }
                let filesArr = files.file;
                let file = filesArr[0];
                let fileName = file.originalFilename;
                fileName = fileName.split('/').pop();
                fileName = fileName.split('\\').pop();
                if (!fileName.endsWith('.json')) {
                    finish(files);
                    return reject(new Error(`File name must end in .json`));
                }
                if (!/^[A-Za-z0-9_.-]+$/.test(fileName) || fileName.startsWith('.')) {
                    finish(files);
                    return reject(new Error('File names can only contain letters, numbers, dots (.), dashes (-) and underscores (_)'));
                }
                fs.renameSync(file.filepath, `./${dir}/${fileName}`);
                files.file = files.file.filter(f => f !== file);
                response.message = `${fileName} uploaded`;
                resolve();
            });
        });
    } catch (error) {
        if (Array.isArray(error)) {
            for (const err of error) {
                console.log(err);
                response.errors.push(err.message);
            }
        } else {
            console.log(error);
            response.errors.push(error.message);
        }
    }
    res.json(response);
});

export default router;
