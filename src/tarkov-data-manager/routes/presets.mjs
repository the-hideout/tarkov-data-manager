import express from 'express';

import dbConnection from '../modules/db-connection.mjs';
import tarkovData from '../modules/tarkov-data.mjs';
import remoteData from '../modules/remote-data.mjs';
import presetData from '../modules/preset-data.mjs';
import { regenerateFromExisting } from '../modules/image-create.mjs';

const router = express.Router();

router.get('/', (req, res) => {
    res.render('presets');
});

router.get('/get', async (req, res) => {
    const [presets, en, items] = await Promise.all([
        dbConnection.query('SELECT * FROM manual_preset'),
        tarkovData.locale('en'),
        remoteData.get(),
    ]);
    for (const preset of presets) {
        const baseItemId = preset.items[0]._tpl;
        const append = en[preset.append_name] ?? preset.append_name;
        preset.name = `${en[`${baseItemId} Name`]} ${append}`;
        preset.shortName = `${en[`${baseItemId} ShortName`]} ${append}`;
        preset.itemNames = preset.items.map(item => {
            return {
                id: item._tpl,
                name: en[`${item._tpl} Name`],
                shortName: en[`${item._tpl} ShortName`],
            };
        });
        preset.image_8x_link = items.get(preset.id)?.image_8x_link;
        preset.image_512_link = items.get(preset.id)?.image_512_link;
        preset.image_link = items.get(preset.id)?.image_link ?? null;
        preset.base_image_link = items.get(preset.id)?.base_image_link;
        preset.grid_image_link = items.get(preset.id)?.grid_image_link;
        preset.icon_link = items.get(preset.id)?.icon_link;
    }
    res.json(presets);
});

router.get('/get/game', async (req, res) => {
    const [gamePresets, en, items] = await Promise.all([
        presetData.getGamePresets(),
        tarkovData.locale('en'),
        remoteData.get(),
    ]);
    const presets = [];
    for (const [presetId, p] of items) {
        if (!gamePresets[presetId]) {
            continue;
        }
        if (p.types.includes('disabled')) {
            continue;
        }
        const preset = {
            id: p.id,
            name: p.name,
            shortName: p.short_name,
            items: p.properties.items,
            itemNames: p.properties.items.map(item => {
                return {
                    id: item._tpl,
                    name: en[`${item._tpl} Name`],
                    shortName: en[`${item._tpl} ShortName`],
                };
            }),
            image_8x_link: p.image_8x_link,
            image_512_link: p.image_512_link,
            image_link: p.image_link,
            base_image_link: p.base_image_link,
            grid_image_link: p.grid_image_link,
            icon_link: p.icon_link,
        };
        presets.push(preset);
    }
    res.json(presets);
});

router.patch('/:id', async (req, res) => {
    const response = {message: 'No changes made.', errors: []};
    try {
        const preset = await dbConnection.query('SELECT * FROM manual_preset WHERE id = ?', [req.params.id]).then(results => results[0]);
        if (preset.append_name !== req.body.append_name) {
            await dbConnection.query('UPDATE manual_preset SET append_name = ? WHERE id = ?', [req.body.append_name, req.params.id]);
            const [en, items] = await Promise.all([tarkovData.locale('en'), remoteData.get()]);
            const baseItem = items.get(preset.items[0]._tpl);
            await remoteData.setProperties(req.params.id, {
                name: `${baseItem.name} ${en[req.body.append_name]}`,
                short_name: `${baseItem.short_name} ${en[req.body.append_name]}`,
            });
            response.message = 'Preset updated';
            try {
                await regenerateFromExisting(req.params.id);
            } catch (error) {
                console.log(error);
                if (Array.isArray(error)) {
                    response.errors = error.map(err => err.message || err);
                } else {
                    response.errors.push(error.message || error);
                }
            }
        }
    } catch (error) {
        response.errors.push(error.message);
    }
    res.send(response);
});

router.put('/:id', async (req, res) => {
    const response = {message: 'No changes made.', errors: []};
    try {
        await presetData.mergePreset(req.params.id, req.body.id);
        response.message = `Preset ${req.params.id} merged into ${req.body.id}`;
    } catch (error) {
        response.errors.push(error.message);
    }
    res.send(response);
});

router.delete('/:id', async (req, res) => {
    const response = {message: 'No changes made.', errors: []};
    try {
        await presetData.deletePreset(req.params.id);
        response.message = `Preset ${req.params.id} deleted`;
    } catch (error) {
        response.errors.push(error.message);
    }
    res.send(response);
});

router.get('/normalize-id/:id', async (req, res) => {
    const response = {message: 'No changes made.', errors: []};
    try {
        //await presetData.deletePreset(req.params.id);
        if (req.params.id.startsWith('707265736574')) {
            throw new Error(`Preset id ${req.params.id} is already normalized`);
        }
        const presets = remoteData.getPresets();
        const preset = presets[req.params.id];
        if (!preset) {
            throw new Error(`Preset ${req.params.id} not found`);
        }
        const newId = await presetData.getNextPresetId();
        await presetData.changePresetId(req.params.id, newId);
        response.message = `Preset ${req.params.id} changed to ${newId}`;
    } catch (error) {
        response.errors.push(error.message);
    }
    res.send(response);
});

export default router;
