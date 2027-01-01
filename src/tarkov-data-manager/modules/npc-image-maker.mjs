import fs from 'node:fs';
import path from 'node:path';

import sharp from 'sharp';

import tarkovDevData from './tarkov-data-tarkov-dev.mjs';
import { uploadAnyImage } from './upload-s3.mjs';

const customImageData = JSON.parse(fs.readFileSync(path.join(import.meta.dirname, '..', 'data', 'npc_images.json')));

const npcImageMaker = {
    requestImage: async(requestData) => {
        const image = await tarkovDevData.fenceFetchImage('/profile-image', {
            method: 'POST',
            body: JSON.stringify(requestData),
        });
        const metadata = await image.metadata();
        if (metadata.width <= 1 || metadata.height <= 1) {
            return;
        }
        return image;
    },
    defaultData: () => {
        return {
            aid: 1234567890,
            customization: {},
            equipment: {
                Id: "000000000000000000000000",
                Items: [
                    {
                        _id: "000000000000000000000000",
                        _tpl: "55d7217a4bdc2d86028b456d"
                    }
                ],
            },
        };
    },
    hasCustomData: (key) => {
        return !!customImageData[key];
    },
    getCustomData: (key) => {
        const customData = customImageData[key];
        if (!customData) {
            return;
        }
        const data = npcImageMaker.defaultData();
        data.customization = customData.customization;
        data.equipment.Items.push(...customData.items);
        return data;
    },
    // converts a bot-render group into profile image request data
    botRenderToImageData: (botRenderGroup) => {
        const requestData = npcImageMaker.defaultData();
        requestData.customization = botRenderGroup.renders[0].data.Customization;
        requestData.equipment = botRenderGroup.renders[0].data.Equipment;
        return requestData;
    },
    // gets image request data for a mob, preferring custom data over bot-render data
    // botInfo is the output of tarkovData.botsInfo()
    getImageData: (mobKey, botInfo, logger = console) => {
        if (npcImageMaker.hasCustomData(mobKey)) {
            try {
                return npcImageMaker.getCustomData(mobKey);
            } catch (error) {
                logger.warn(`Error getting ${mobKey} custom image data: ${error.message}`);
            }
        }
        const botRenderGroup = botInfo?.groups?.find(g => g.role.toLowerCase() === mobKey.toLowerCase());
        if (botRenderGroup) {
            try {
                return npcImageMaker.botRenderToImageData(botRenderGroup);
            } catch (error) {
                logger.warn(`Error getting ${mobKey} image data: ${error.message}`);
            }
        }
    },
    // gets every distinct set of image request data available for a mob
    // custom data first, then each unique bot-render loadout
    getImageDataVariants: (mobKey, botInfo, logger = console) => {
        const variants = [];
        if (npcImageMaker.hasCustomData(mobKey)) {
            try {
                variants.push({source: 'custom', imageData: npcImageMaker.getCustomData(mobKey)});
            } catch (error) {
                logger.warn(`Error getting ${mobKey} custom image data: ${error.message}`);
            }
        }
        const seen = new Set();
        const botRenderGroups = botInfo?.groups?.filter(g => g.role.toLowerCase() === mobKey.toLowerCase()) ?? [];
        for (const group of botRenderGroups) {
            for (const render of group.renders) {
                const imageData = npcImageMaker.defaultData();
                imageData.customization = render.data.Customization;
                imageData.equipment = render.data.Equipment;
                // item ids differ between renders, so compare by appearance and slot/template only
                const items = imageData.equipment?.Items ?? imageData.equipment?.items ?? [];
                const key = JSON.stringify(imageData.customization) + items.map(i => `${i.slotId}:${i._tpl}`).join(',');
                if (seen.has(key)) {
                    continue;
                }
                seen.add(key);
                variants.push({source: 'bot-render', imageData});
            }
        }
        return variants;
    },
    // uploads an image as both poster and portrait webp files
    // returns the uploaded file names
    uploadImages: async (image, normalizedName) => {
        const posterFilename = `${normalizedName}-poster.webp`;
        const portraitFilename = `${normalizedName}-portrait.webp`;
        // the image generator returns png, so convert to match the file extension and content type
        await uploadAnyImage(image.clone().webp({quality: 90}), posterFilename, 'image/webp');
        await uploadAnyImage(image.clone().resize(128, 128).webp({quality: 90}), portraitFilename, 'image/webp');
        return {
            poster: posterFilename,
            portrait: portraitFilename,
        };
    },
    // requests a new image and uploads it as both poster and portrait
    // returns the uploaded file names
    createAndUploadImages: async (imageData, normalizedName) => {
        const image = await npcImageMaker.requestImage(imageData);
        if (!image) {
            throw new Error('Image generator returned an empty image');
        }
        return npcImageMaker.uploadImages(image, normalizedName);
    },
};

export default npcImageMaker;
