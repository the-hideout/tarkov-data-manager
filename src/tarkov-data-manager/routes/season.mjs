import fs from 'node:fs';
import path from 'node:path';

import express from 'express';
import formidable from 'formidable';
import sharp from 'sharp';

import tarkovData from '../modules/tarkov-data.mjs';
import { getLocalBucketContents, uploadAnyImage } from '../modules/upload-s3.mjs';
import cloudflare from '../modules/cloudflare.mjs';

const router = express.Router();

const getPosterFileName = (seasonId) => `${seasonId}-poster.webp`;

router.get('/', async (req, res) => {
    let season = null;
    let error = null;
    try {
        const [seasonData, locale] = await Promise.all([
            tarkovData.season().then(data => data.season),
            tarkovData.locale('en'),
        ]);
        const posterFileName = getPosterFileName(seasonData.id);
        season = {
            id: seasonData.id,
            name: locale[`${seasonData.id} name`] ?? seasonData.id,
            posterFileName,
            imageLink: getLocalBucketContents().includes(posterFileName) ? `https://${cloudflare.buckets.images.domain}/${posterFileName}` : null,
        };
    } catch (err) {
        error = err.message;
    }
    res.render('season', { season, error });
});

router.post('/poster', async (req, res) => {
    const response = {message: 'No changes made.', errors: []};
    const form = formidable({
        uploadDir: path.join(import.meta.dirname, '..', 'cache'),
    });
    let files;
    try {
        const seasonData = await tarkovData.season().then(data => data.season);
        let fields;
        [fields, files] = await form.parse(req);
        const file = files.file?.[0];
        if (!file) {
            throw new Error('You must select a file to upload');
        }
        const posterFileName = getPosterFileName(seasonData.id);
        const image = sharp(file.filepath).webp({lossless: false, quality: 90});
        await uploadAnyImage(image, posterFileName, 'image/webp');
        response.message = `${posterFileName} uploaded`;
        response.imageLink = `https://${cloudflare.buckets.images.domain}/${posterFileName}`;
    } catch (error) {
        console.log(error);
        response.errors.push(error.message);
    } finally {
        for (const file of files?.file ?? []) {
            fs.rm(file.filepath, error => {
                if (error) console.log(`Error deleting ${file.filepath}`, error);
            });
        }
    }
    res.json(response);
});

export default router;
