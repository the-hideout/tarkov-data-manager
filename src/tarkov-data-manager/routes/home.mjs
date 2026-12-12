import express from 'express';

import remoteData from '../modules/remote-data.mjs';
import tarkovDevData from '../modules/tarkov-data-tarkov-dev.mjs';

const imageFields = [
    'image_8x_link',
    'image_512_link',
    'image_link',
    'base_image_link',
    'grid_image_link',
    'icon_link',
];

const router = express.Router();

router.get('/', async (req, res) => {
    const scannersStatus = await tarkovDevData.scannersStatus();
    let itemCount = 0;
    let untaggedCount = 0;
    let missingImageItemCount = 0;
    let missingImageCount = 0;
    let missingWikiCount = 0;
    const myData = await remoteData.get();
    for (const item of myData.values()) {
        itemCount++;
        if (item.types.length === 0) {
            untaggedCount++;
        }
        if (item.types.includes('disabled')) {
            continue;
        }
        if (!item.wiki_link && !item.types.includes('quest')) {
            missingWikiCount++;
        }
        const missingImages = imageFields.filter(field => !item[field]).length;
        if (missingImages > 0) {
            missingImageItemCount++;
            missingImageCount += missingImages;
        }
    }
    res.render('home', {
        activeScanners: Object.keys(scannersStatus).length,
        itemCount,
        untaggedCount,
        missingImageItemCount,
        missingImageCount,
        missingWikiCount,
        nodeEnv: process.env.NODE_ENV,
    });
});

export default router;
