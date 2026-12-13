import fs from 'node:fs';
import path from 'node:path';

import express from 'express';
import formidable from 'formidable';

import { getLocalBucketContents, addFileToBucket, deleteFromBucket, renameFile, copyFile } from '../modules/upload-s3.mjs';
import cloudflare from '../modules/cloudflare.mjs';

const router = express.Router();

router.get('/', (req, res) => {
    res.render('s3-bucket');
});

router.get('/get', async (req, res) => {
    const response = {json: [], errors: []};
    for (const key of getLocalBucketContents()) {
        response.json.push({
            name: key,
            link: `https://${cloudflare.buckets.images.domain}/${key}`,
        });
    }
    res.json(response);
});

router.delete('{/*splat}/:file', async (req, res) => {
    const response = {message: 'No changes made.', errors: []};
    try {
        const fullPath = (req.params.splat ?? []).join('/'); // folder segments before the file name
        const filename = path.posix.join(fullPath, req.params.file);
        await deleteFromBucket(filename);
        response.message = `${req.params.file} deleted from S3`;
    } catch (error) {
        response.errors.push(error.message);
    }
    res.json(response);
});

router.post('{/*splat}/:file', async (req, res) => {
    const response = {message: 'No changes made.', errors: []};
    try {
        const fullPath = (req.params.splat ?? []).join('/'); // folder segments before the file name
        const filename = path.posix.join(fullPath, req.params.file);
        await copyFile(filename, req.body['new-file-name']);
        response.message = `${filename} copied to ${req.body['new-file-name']}`;
    } catch (error) {
        response.errors.push(error.message);
    }
    res.json(response);
});

router.put('{/*splat}/:file', async (req, res) => {
    const response = {message: 'No changes made.', errors: []};
    try {
        const fullPath = (req.params.splat ?? []).join('/'); // folder segments before the file name
        const filename = path.posix.join(fullPath, req.params.file);
        await renameFile(filename, req.body['new-file-name']);
        response.message = `${filename} renamed to ${req.body['new-file-name']}`;
    } catch (error) {
        response.errors.push(error.message);
    }
    res.json(response);
});

router.post('/', async (req, res) => {
    const response = {json: [], errors: []};
    const form = formidable({
        multiples: true,
        uploadDir: path.join(import.meta.dirname, '..', 'cache'),
    });
    const finish = (files) => {
        if (files) {
            let filesArr = files.file;
            for (const index in filesArr) {
                let file = filesArr[index];
                console.log('removing', file.filepath);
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
                let path = fields['path'][0];
                const pathRegex = new RegExp(`^(?:[^\/]+\/)*$`);
                const match = path.match(pathRegex);
                if (!match) {
                    finish(files);
                    return reject(new Error("Invalid path"));
                }
                var names = [];
                let filesArr = files.file;
                for (const index in filesArr) {
                    let file = filesArr[index];
                    var fileName = file.originalFilename;
                    fileName = fileName.split('/').pop();
                    fileName = fileName.split('\\').pop();
                    names.push(fileName);
                    fileName = path + fileName;
                    await addFileToBucket(file.filepath, fileName);
                }
                finish(files);
                response.message = `${names.join(",")} uploaded to S3`;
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
