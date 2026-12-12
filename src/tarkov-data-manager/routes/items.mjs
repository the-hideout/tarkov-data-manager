import fs from 'node:fs';
import path from 'node:path';
import vm from 'node:vm';

import express from 'express';
import formidable from 'formidable';
import AdmZip from 'adm-zip';

import remoteData from '../modules/remote-data.mjs';
import tarkovDevData from '../modules/tarkov-data-tarkov-dev.mjs';
import { uploadToS3, getImages } from '../modules/upload-s3.mjs';
import { createAndUploadFromSource, regenerateFromExisting } from '../modules/image-create.mjs';

// the item type lists are shared with the browser in public/common.js
const { AVAILABLE_TYPES, CUSTOM_HANDLERS } = vm.runInNewContext(
    `${fs.readFileSync(path.join(import.meta.dirname, '..', 'public', 'common.js'), 'utf8')}\n({ AVAILABLE_TYPES, CUSTOM_HANDLERS });`
);

const router = express.Router();

router.get('/', (req, res) => {
    res.render('items', {
        itemTypes: AVAILABLE_TYPES,
        specialFilters: CUSTOM_HANDLERS,
    });
});

router.post('/update-types/:id', async (request, response) => {
    //console.log(request.body, request.params.id);
    const res = {errors: [], message: ''};
    try {
        if (request.body.active) {
            await remoteData.addType(request.params.id, request.body.type);
        } else {
            await remoteData.removeType(request.params.id, request.body.type);
        }
        res.message = 'ok';
    } catch (error) {
        res.errors.push(error.message);
    }

    response.send(res);
});

router.post('/regenerate-images/:id', async (req, res) => {
    const response = {success: false, message: 'Error regenerating images', errors: []};
    try {
        const results = await regenerateFromExisting(req.params.id);
        response.message = `Regenerated ${results.images.join(', ')} from ${results.source}`;
        response.success = true;
    } catch (error) {
        if (Array.isArray(error)) {
            response.errors = error.map(err => err.message || err);
        } else {
            response.errors.push(error.message || error);
        }
    }
    res.send(response);
});

router.post('/refresh-images/:id', async (req, res) => {
    const response = {success: false, message: 'Error refreshing images', errors: []};
    try {
        const items = await remoteData.get();
        const item = items.get(req.params.id);
        if (!item) {
            throw new Error(`Item ${req.params.id} not found`);
        }
        let newImage;
        if (item.types.includes('preset')) {
            newImage = await tarkovDevData.fenceFetchImage('/preset-image', {
                method: 'POST',
                body: JSON.stringify({
                    id: item.id,
                    items: item.properties.items,
                }),
            });
        } else if (item.types.includes('replica')) {
            newImage = await tarkovDevData.fenceFetchImage(`/item-image/${item.properties.source}`);
        } else {
            newImage = await tarkovDevData.fenceFetchImage(`/item-image/${item.id}`);
        }
        
        await createAndUploadFromSource(newImage, item.id);
        response.message = `Refreshed ${item.id} images from EFT`;
        response.success = true;
    } catch (error) {
        if (Array.isArray(error)) {
            response.errors = error.map(err => err.message || err);
        } else {
            response.errors.push(error.message || error);
        }
    }
    res.send(response);
});

router.get('/download-images/:id', async (req, res) => {
    const response = await getImages(req.params.id);
    const zip = new AdmZip();
    for (const image of response.images) {
        zip.addFile(image.filename, image.buffer);
    }
    if (response.errors.length > 0) {
        zip.addFile('errors.json', response.errors.join('\n'));
    }
    res.type('zip');
    res.send(zip.toBuffer());
});

router.post('/edit/:id', async (req, res) => {
    const allItemData = await remoteData.get();
    const currentItemData = allItemData.get(req.params.id);
    let updated = false;
    const response = {success: false, message: 'No changes made.', errors: []};
    const form = formidable({
        multiples: true,
        allowEmptyFiles: true,
        minFileSize: 0,
        uploadDir: path.join(import.meta.dirname, '..', 'cache'),
    });
    const finish = (files) => {
        if (files) {
            for (const key in files.file) {
                let file = files.file[key][0];
                //console.log('removing', file.filepath);
                fs.rm(file.filepath, error => {
                    if (error) console.log(`Error deleting ${file.filepath}`, error);
                });
            }
        }
    };

    try {
        await new Promise((resolve, reject) => {
            form.parse(req, async (err, fields, files) => {
                if (err) {
                    finish(files);
                    return reject(err);
                }
                let sourceUpload = false;
                for (const index in files) {
                    if (index === 'source-upload' && files[index][0].size !== 0) {
                        sourceUpload = true;
                        break;
                    }
                }
                for (const index in files) {
                    let file = files[index][0];
                    if (file.size === 0) continue;
                    if (sourceUpload && index !== 'source-upload') {
                        continue;
                    }
                    try {
                        if (index === 'source-upload') {
                            await createAndUploadFromSource(file.filepath, req.params.id);
                            updated = true;
                            break;
                        }
                        const imageType = index.replace('-upload', '');
                        await uploadToS3(file.filepath, imageType, req.params.id);
                        updated = true;
                    } catch (error){
                        finish(files);
                        return reject(error);
                    }
                }

                let wikiLink = fields['wiki-link'][0];
                if(wikiLink && wikiLink !== 'null' && currentItemData.wiki_link !== wikiLink){
                    await remoteData.setProperty(req.params.id, 'wiki_link', wikiLink);
                    updated = true;
                }
            
                let matchIndex = fields['match-index'][0];
                if (matchIndex && matchIndex !== 'null' && currentItemData.match_index != matchIndex) {
                    await remoteData.setProperty(req.params.id, 'match_index', matchIndex);
                    updated = true;
                }
            
                if (updated) {
                    response.success = true;
                    response.message = `${currentItemData.name} updated.`;
                }
                finish(files);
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
    
    return res.send(response);
});
router.get('/get', async (req, res) => {
    //const t = timer('getting-items');
    const myData = await remoteData.get();
    const items = [];
    const attributes = [
        'id', 
        'name', 
        'shortname', 
        'types', 
        'normalized_name',
        'wiki_link',
        'icon_link',
        'grid_image_link',
        'base_image_link',
        'image_link',
        'image_512_link',
        'image_8x_link',
        'match_index',
        'avg24hPrice',
        'lastLowPrice'
    ];
    for (const [key, item] of myData) {
        const newItem = {};
        for (let i = 0; i < attributes.length; i++) {
            const attribute = attributes[i];
            newItem[attribute] = item[attribute];
        }
        items.push(newItem);
    }
    //t.end();
    res.json(items);
});

export default router;
