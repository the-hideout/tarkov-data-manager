import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';

import express from 'express';
import sharp from 'sharp';

import tarkovData from '../modules/tarkov-data.mjs';
import npcImageMaker from '../modules/npc-image-maker.mjs';
import { getLocalBucketContents } from '../modules/upload-s3.mjs';
import cloudflare from '../modules/cloudflare.mjs';
import gameModes from '../modules/game-modes.mjs';

const router = express.Router();

const imageExtensions = ['webp', 'png', 'jpg'];

const getGameMode = (requested) => {
    return gameModes.find(gm => gm.name === requested)?.name ?? 'regular';
};

// reads the most recent update-maps job output for the given game mode
// we read the dump directly rather than using jobOutput, which would run the whole job if the dump is missing
const getMapData = (gameMode) => {
    const suffix = gameMode === 'regular' ? '' : `_${gameMode}`;
    const filePath = path.join(import.meta.dirname, '..', 'dumps', `map_data${suffix}.json`);
    try {
        return JSON.parse(fs.readFileSync(filePath));
    } catch (error) {
        if (error.code === 'ENOENT') {
            throw new Error(`No map data found for ${gameMode}; run the update-maps job first`);
        }
        throw error;
    }
};

const findImage = (normalizedName, imageSize, bucketContents) => {
    for (const ext of imageExtensions) {
        const fileName = `${normalizedName}-${imageSize}.${ext}`;
        if (bucketContents.includes(fileName)) {
            return `https://${cloudflare.buckets.images.domain}/${fileName}`;
        }
    }
    return null;
};

router.get('/', async (req, res) => {
    const gameMode = getGameMode(req.query.gameMode);
    let enemies = [];
    let error = null;
    try {
        const mapData = getMapData(gameMode);
        const locale = mapData.locale?.en ?? {};
        const bucketContents = getLocalBucketContents();
        const enemyMap = new Map();
        const getEnemy = (id) => {
            if (!enemyMap.has(id)) {
                const mob = mapData.MobInfo[id];
                const normalizedName = mob?.normalizedName ?? id;
                enemyMap.set(id, {
                    id,
                    name: locale[mob?.name] ?? id,
                    normalizedName,
                    portraitLink: findImage(normalizedName, 'portrait', bucketContents),
                    posterLink: findImage(normalizedName, 'poster', bucketContents),
                    canGenerate: !!mob,
                    isBoss: false,
                    escortOf: new Set(),
                    maps: new Set(),
                });
            }
            return enemyMap.get(id);
        };
        for (const map of mapData.Map) {
            const mapName = locale[map.name] ?? map.normalizedName;
            for (const spawn of map.bosses) {
                const boss = getEnemy(spawn.id);
                boss.isBoss = true;
                boss.maps.add(mapName);
                for (const escort of [...(spawn.escorts ?? []), ...(spawn.supports ?? [])]) {
                    const escortId = escort.id ?? escort.boss;
                    if (!escortId) {
                        continue;
                    }
                    const enemy = getEnemy(escortId);
                    enemy.escortOf.add(boss.name);
                    enemy.maps.add(mapName);
                }
            }
        }
        // bosses first, then enemies that only spawn as escorts/supports
        enemies = [...enemyMap.values()].map(enemy => {
            return {
                ...enemy,
                escortOf: [...enemy.escortOf].sort(),
                maps: [...enemy.maps].sort(),
            };
        }).sort((a, b) => {
            if (a.isBoss !== b.isBoss) {
                return a.isBoss ? -1 : 1;
            }
            return a.name.localeCompare(b.name) || a.id.localeCompare(b.id);
        });
    } catch (err) {
        error = err.message;
    }
    res.render('bosses', {
        enemies,
        error,
        gameMode,
        gameModes: gameModes.map(gm => gm.name),
    });
});

const getMob = (bossId, gameMode) => {
    const mob = getMapData(gameMode).MobInfo[bossId];
    if (!mob) {
        throw new Error(`Boss ${bossId} not found in ${gameMode} map data`);
    }
    return mob;
};

// item ids and names for the gear editor; cached because building it reads the full item templates
let itemListCache = null;
const ITEM_LIST_TTL = 1000 * 60 * 60;

router.get('/items', async (req, res) => {
    try {
        if (!itemListCache || Date.now() - itemListCache.created > ITEM_LIST_TTL) {
            const [items, locale] = await Promise.all([
                tarkovData.items(),
                tarkovData.locale('en'),
            ]);
            const list = Object.values(items).filter(item => item._type === 'Item').map(item => {
                return {
                    id: item._id,
                    name: locale[`${item._id} Name`] ?? item._name,
                };
            }).sort((a, b) => a.name.localeCompare(b.name));
            itemListCache = {created: Date.now(), list};
        }
        res.json(itemListCache.list);
    } catch (error) {
        console.log(error);
        res.status(500).json({errors: [error.message]});
    }
});

router.get('/:id/image-data', async (req, res) => {
    const response = {errors: []};
    try {
        const gameMode = getGameMode(req.query.gameMode);
        const mob = getMob(req.params.id, gameMode);
        const botInfo = await tarkovData.botsInfo();
        response.variants = npcImageMaker.getImageDataVariants(mob.id, botInfo);
        if (response.variants.length === 0) {
            throw new Error(`No image data available for ${mob.id}`);
        }
        response.posterLink = findImage(mob.normalizedName, 'poster', getLocalBucketContents());
    } catch (error) {
        console.log(error);
        response.errors.push(error.message);
    }
    res.json(response);
});

// generated preview images waiting to be saved, keyed by a random token
// the image is kept server-side so that saving uploads exactly what was previewed
const previews = new Map();
const PREVIEW_TTL = 1000 * 60 * 30;

setInterval(() => {
    const now = Date.now();
    for (const [token, preview] of previews) {
        if (now - preview.created > PREVIEW_TTL) {
            previews.delete(token);
        }
    }
}, 1000 * 60 * 5).unref();

const validateImageData = (imageData) => {
    if (!imageData || typeof imageData !== 'object') {
        throw new Error('Image data must be an object');
    }
    if (!imageData.customization || typeof imageData.customization !== 'object' || Array.isArray(imageData.customization)) {
        throw new Error('Image data must include a customization object');
    }
    const equipment = imageData.equipment;
    if (!equipment || typeof equipment !== 'object') {
        throw new Error('Image data must include an equipment object');
    }
    if (typeof equipment.Id !== 'string') {
        throw new Error('Equipment must have an Id');
    }
    const items = equipment.Items ?? equipment.items;
    if (!Array.isArray(items)) {
        throw new Error('Equipment must have an items array');
    }
    for (const item of items) {
        if (typeof item?._id !== 'string' || typeof item._tpl !== 'string' || !item._tpl) {
            throw new Error('Every equipment item must have an _id and _tpl');
        }
    }
    return {
        ...npcImageMaker.defaultData(),
        customization: imageData.customization,
        equipment,
    };
};

router.post('/:id/image/preview', async (req, res) => {
    const response = {errors: []};
    try {
        const imageData = validateImageData(req.body?.imageData);
        const image = await npcImageMaker.requestImage(imageData);
        if (!image) {
            throw new Error('Image generator returned an empty image');
        }
        const buffer = await image.png().toBuffer();
        // one pending preview per boss is enough
        for (const [token, preview] of previews) {
            if (preview.bossId === req.params.id) {
                previews.delete(token);
            }
        }
        const token = crypto.randomUUID();
        previews.set(token, {bossId: req.params.id, buffer, created: Date.now()});
        response.token = token;
        response.image = `data:image/png;base64,${buffer.toString('base64')}`;
    } catch (error) {
        console.log(error);
        response.errors.push(error.message);
    }
    res.json(response);
});

router.post('/:id/image/save', async (req, res) => {
    const response = {message: 'No changes made.', errors: []};
    try {
        const preview = previews.get(req.body?.token);
        if (!preview || preview.bossId !== req.params.id) {
            throw new Error('Generated image not found or expired; generate it again');
        }
        const mob = getMob(req.params.id, getGameMode(req.body?.gameMode));
        const uploaded = await npcImageMaker.uploadImages(sharp(preview.buffer), mob.normalizedName);
        previews.delete(req.body.token);
        // cache-bust so the browser shows the new image immediately
        const cacheBuster = `?t=${Date.now()}`;
        response.message = `Saved ${uploaded.poster} and ${uploaded.portrait}`;
        response.posterLink = `https://${cloudflare.buckets.images.domain}/${uploaded.poster}${cacheBuster}`;
        response.portraitLink = `https://${cloudflare.buckets.images.domain}/${uploaded.portrait}${cacheBuster}`;
    } catch (error) {
        console.log(error);
        response.errors.push(error.message);
    }
    res.json(response);
});

export default router;
