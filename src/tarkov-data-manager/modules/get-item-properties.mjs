import unityRichTextToHtml from './urt-to-html.mjs'

let itemIds = false;
let disabledItemIds = false;
let job = false;
let translationHelper = false;

const topCategories = [
    '54009119af1c881c07000029', // Item
    '566162e44bdc2d3f298b4573', // Compound item
    '5661632d4bdc2d903d8b456b', // Stackable item
    '566168634bdc2d144c8b456c', // Searchable item
];

const setAll = async (options) => {
    if (options.itemIds) {
        itemIds = options.itemIds;
    }
    if (options.disabledItemIds) {
        disabledItemIds = options.disabledItemIds;
    }
    if (options.job) {
        job = options.job;
        if (job.itemMap) {
            itemIds = [...job.itemMap.keys()];
            disabledItemIds = [...job.itemMap.values()].filter(item => item.types.includes('disabled')).map(item => item.id);

        }
    }
    if (options.translationHelper) {
        translationHelper = options.translationHelper;
    }
    if (!translationHelper && job) {
        translationHelper = job.translationHelper;
    }
};

const hasCategory = (item, catId) => {
    if (Array.isArray(catId)) {
        for (const id of catId) {
            if (hasCategory(item, id)) {
                return true;
            }
        }
        return false;
    }
    if (item._id === catId) return true;
    const parent = job.bsgItems[item._parent];
    if (parent) return hasCategory(parent, catId);
    return false;
};

const getFilterConstraints = (item, grid) => {
    const constraints = {
        allowedCategories: [],
        allowedItems: [],
        excludedCategories: [],
        excludedItems: []
    };
    //if (grid._props.filters.length !== 1) job.logger.warn(`${item._props.Name} (${item._id}) contains ${grid._props.filters.length} filter sets`)
    for (const filterSet of grid._props.filters) {
        for (const allowed of filterSet.Filter) {
            if (itemIds.includes(allowed)) {
                if (!disabledItemIds.includes(allowed)) constraints.allowedItems.push(allowed);
                continue;
            }
            if (!job.bsgItems[allowed]) {
                continue;
            }
            if (job.bsgItems[allowed]._type === 'Item') continue;
            constraints.allowedCategories.push(allowed);
        }
        if (!filterSet.ExcludedFilter) continue;
        for (const excluded of filterSet.ExcludedFilter) {
            if (itemIds.includes(excluded)) {
                if (!disabledItemIds.includes(excluded)) constraints.excludedItems.push(excluded);
                continue;
            }
            if (!job.bsgItems[excluded]) {
                continue;
            }
            if (job.bsgItems[excluded]._type === 'Item') continue;
            constraints.excludedCategories.push(excluded);
        }
    }
    return constraints;
};

const getGrids = (item) => {
    let capacity = 0;
    let grids = item._props.Grids.map(grid => {
        capacity += (grid._props.cellsH * grid._props.cellsV);
        return {
            width: grid._props.cellsH,
            height: grid._props.cellsV,
            filters: getFilterConstraints(item, grid)
        };
    });
    return {capacity, grids};
};

const getSlots = (item) => {
    const slotReplacements = [
        {pattern: /_(\d+)$/, replacement: ''},
        {pattern:/_AKMS$/, replacement: ''}, 
        {pattern: /_AXIS$/, replacement: ''},
        {pattern: /^MOD_FLASHLIGHT$/, replacement: 'MOD_TACTICAL'},
        {pattern: /CAMORA/, replacement: 'PATRON_IN_WEAPON'},
    ];
    return item._props.Slots.map(slot => {
        if (slot._props.filters.some(f => f.armorColliders || f.armorPlateColliders)) {
            return false;
        }
        let nameKey = slot._name.toUpperCase();
        for (const rep of slotReplacements) {
            nameKey = nameKey.replace(rep.pattern, rep.replacement);
        }
        const missingTranslations = [];
        const formattedSlot = {
            id: slot._id,
            nameId: slot._name,
            required: slot._required,
            filters: getFilterConstraints(item, slot),
            name: translationHelper.addTranslation(nameKey, (lang, code) => {
                if (lang[nameKey]) {
                    return lang[nameKey].replace(/(?<!^|\s)\p{Lu}/gu, substr => {
                        return substr.toLowerCase();
                    });
                } else {
                    missingTranslations.push(code);
                    return nameKey.replace('MOD_', '').replace('_', ' ').replace(/(?<!^|\s)\p{Lu}/gu, substr => {
                        return substr.toLowerCase();
                    });
                }
            }),
        };
        if (missingTranslations.length > 0) job.logger.warn(`Could not find ${missingTranslations.join(', ')} label for ${nameKey} slot of ${item._id}`);
        return formattedSlot;
    }).filter(Boolean);
};

const getArmorSlots = (item) => {
    return item._props.Slots.map(slot => {
        if (!slot._props.filters.some(f => f.armorColliders || f.armorPlateColliders)) {
            return false;
        }
        const slotName = slot._name;
        const slotInfo = slot._props.filters[0];
        const newSlot = {
            id: slotInfo._id,
            nameId: slotName,
        };
        const zones = [
            ...slotInfo.armorColliders.map(collider => `Collider Type ${collider}`),
            ...slotInfo.armorPlateColliders.map(collider => `Armor Zone ${collider}`),
        ];
        if (slotInfo.locked) {
            const plateId = slotInfo.Plate || slotInfo.Filter[0];
            const plateItem = job.bsgItems[plateId];
            if (!plateItem) {
                console.log('plate not found', slotInfo)
            }
            //newSlot.name = translationHelper.addTranslation(plateItem._props.Name),
            newSlot.bluntThroughput = plateItem._props.BluntThroughput,
            newSlot.class = parseInt(plateItem._props.armorClass),
            newSlot.durability = parseInt(plateItem._props.Durability),
            newSlot.repairCost = parseInt(plateItem._props.RepairCost),
            newSlot.speedPenalty = parseFloat(plateItem._props.speedPenaltyPercent) / 100,
            newSlot.turnPenalty = parseFloat(plateItem._props.mousePenalty) / 100,
            newSlot.ergoPenalty = parseFloat(plateItem._props.weaponErgonomicPenalty) / 100,
            newSlot.armor_material_id = plateItem._props.ArmorMaterial,
            newSlot.zones = translationHelper.addTranslation(zones),
            newSlot.armorType = translationHelper.addTranslation(plateItem._props.ArmorType, (lang) => {
                if (plateItem._props.ArmorType !== 'None') {
                    return lang[plateItem._props.ArmorType];
                }
                return lang['NONE'].replace(/(?<!^|\s)\p{Lu}/gu, substr => {
                    return substr.toLowerCase();
                });
            });
            newSlot.ricochetX = plateItem._props.RicochetParams.x,
            newSlot.ricochetY = plateItem._props.RicochetParams.y,
            newSlot.ricochetZ = plateItem._props.RicochetParams.z,
            newSlot.baseValue = job.credits[plateId];
            newSlot.name = translationHelper.addTranslation(`${plateId} Name`);
        } else {
            newSlot.zones = translationHelper.addTranslation(zones);
            //newSlot.defaultPlate = slotInfo.Plate;
            newSlot.allowedPlates = slotInfo.Filter;
            newSlot.name = translationHelper.addTranslation(slotName);
        }
        return newSlot;
    }).filter(Boolean);
};

const effectMap = {
    RemoveAllBloodLosses: 'Removeallbloodlosses'
};

const getStimEffects = (item) => {
    const stimEffects = [];
    if (item._props.StimulatorBuffs && job.globals.config.Health.Effects.Stimulator.Buffs[item._props.StimulatorBuffs]) {
        const buffs = job.globals.config.Health.Effects.Stimulator.Buffs[item._props.StimulatorBuffs];
        for (const buff of buffs) {
            let effectKey = effectMap[buff.BuffType] || buff.BuffType;
            const effect = {
                chance: buff.Chance,
                delay: buff.Delay,
                duration: buff.Duration,
                value: buff.Value,
                percent: !buff.AbsoluteValue,
                type: buff.SkillName ? translationHelper.addTranslation('Skill') : translationHelper.addTranslation(effectKey),
                skillName: buff.SkillName ? translationHelper.addTranslation(buff.SkillName) : undefined
            };
            stimEffects.push(effect);
        }
    }
    return stimEffects;
};

const getArmorZones = (item) => {
    const armorZones = item._props.armorColliders?.map(collider => `Collider Type ${collider}`) || [];
    armorZones.push(...item._props.armorPlateColliders?.map(collider => `Armor Zone ${collider}`) || []);
    return item._props.Slots.reduce((zones, slot) => {
        for (const filter of slot._props.filters) {
            if (!filter.armorColliders) {
                continue;
            }
            for (const collider of filter.armorColliders) {
                if (!zones.includes(`Collider Type ${collider}`)) {
                    zones.push(`Collider Type ${collider}`);
                }
            }
            for (const collider of filter.armorPlateColliders) {
                if (!zones.includes(`Armor Zone ${collider}`)) {
                    zones.push(`Armor Zone ${collider}`);
                }
            }
        }
        return zones;
    }, armorZones);
};

const getArmorClass = (item) => {
    let armorClass = parseInt(item._props.armorClass);
    if (!item._props.Slots) {
        return armorClass;
    }
    return item._props.Slots.reduce((armorClass, slot) => {
        const plateId = slot._props.filters[0].Plate;
        if (!plateId) {
            return armorClass;
        }
        const plate = job.bsgItems[plateId];
        //console.log(plateId, plate);
        const plateClass = parseInt(plate._props.armorClass);
        return Math.max(armorClass, plateClass);
    }, armorClass);
};

const getArmorDurability = (item) => {
    if (!item._props.Slots?.length) {
        return item._props.Durability ?? 0;
    }
    const armorSlots = item._props.Slots.filter(slot => !!slot._props.filters[0].Plate);
    if (!armorSlots.length) {
        return item._props.Durability ?? 0;
    }
    return armorSlots.reduce((armorDurability, slot) => {
        const plateId = slot._props.filters[0].Plate;
        if (!plateId) {
            return armorDurability;
        }
        const plate = job.bsgItems[plateId];
        //console.log(plateId, plate);
        const plateDurability = parseInt(plate._props.MaxDurability);
        return armorDurability + plateDurability;
    }, 0);
};

const setRicochetValues = (properties, item) => {
    properties.ricochetX = item._props.RicochetParams.x;
    properties.ricochetY = item._props.RicochetParams.y;
    properties.ricochetZ = item._props.RicochetParams.z;
    if(!item._props.Slots) {
        return;
    }
    for (const slot of item._props.Slots) {
        const filter = slot._props.filters[0];
        if (!filter.locked) {
            continue;
        }
        const plate = job.bsgItems[filter.Plate];
        if (!plate?._props.RicochetParams) {
            continue;
        }
        properties.ricochetX = plate._props.RicochetParams.x;
        properties.ricochetY = plate._props.RicochetParams.y;
        properties.ricochetZ = plate._props.RicochetParams.z;
        break;
    }
};

const grenadeMap = {
    'Grenade_new': 'Grenade',
    'Grenade_new2': 'Impact Grenade',
    'Flashbang': 'Flashbang',
    '': 'Smoke',
    'grenade_smoke_m18_green': 'Smoke',
};

const getItemProperties = async (tarkovDevItem) => {
    if (!job.presets) {
        return Promise.reject(new Error('Must set presets before calling getItemProperties'));
    }
    const item = job.bsgItems[tarkovDevItem.id];
    let properties = null;
    if (tarkovDevItem.types?.includes('preset')) {
        const preset = job.presets[tarkovDevItem.id];
        properties = {
            propertiesType: 'ItemPropertiesPreset',
            base_item_id: preset.properties.items[0]._tpl,
            ergonomics: preset.properties.ergonomics,
            recoilVertical: preset.properties.verticalRecoil,
            recoilHorizontal: preset.properties.horizontalRecoil,
            moa: preset.properties.moa,
            default: preset.properties.default,
        };
    } else if (!item) {
        // no properties to get if item not found
        return null;
    } else if (item._parent === '5485a8684bdc2da71d8b4567') {
        // ammo
        properties = {
            propertiesType: 'ItemPropertiesAmmo',
            ballisticCoeficient: item._props.BallisticCoeficient,
            bulletDiameterMilimeters: item._props.BulletDiameterMilimeters,
            bulletMassGrams: item._props.BulletMassGram,
            caliber: item._props.Caliber,
            stackMaxSize: item._props.StackMaxSize,
            tracer: item._props.Tracer,
            tracerColor: item._props.TracerColor,
            ammoType: item._props.ammoType,
            projectileCount: item._props.ProjectileCount,
            damage: item._props.Damage,
            armorDamage: item._props.ArmorDamage,
            fragmentationChance: item._props.FragmentationChance,
            ricochetChance: item._props.RicochetChance,
            penetrationChance: item._props.PenetrationChanceObstacle,
            penetrationPower: item._props.PenetrationPower,
            penetrationPowerDeviation: item._props.PenetrationPowerDiviation,
            accuracy: item._props.ammoAccr,
            accuracyModifier: item._props.ammoAccr / 100,
            recoil: item._props.ammoRec,
            recoilModifier: item._props.ammoRec / 100,
            initialSpeed: item._props.InitialSpeed,
            heavyBleedModifier: item._props.HeavyBleedingDelta,
            lightBleedModifier: item._props.LightBleedingDelta,
            durabilityBurnFactor: item._props.DurabilityBurnModificator,
            heatFactor: item._props.HeatFactor,
            staminaBurnPerDamage: item._props.StaminaBurnPerDamage,
            misfireChance: item._props.MalfMisfireChance,
            failureToFeedChance: item._props.MalfFeedChance,
        };
        if (item._props.IsLightAndSoundShot) {
            properties.ammoType = 'flashbang';
        }
    } else if (hasCategory(item, ['5448e54d4bdc2dcc718b4568', '5448e5284bdc2dcb718b4567'])) {
        // armor vests and tactical rigs
        properties = {
            speedPenalty: parseFloat(item._props.speedPenaltyPercent) / 100,
            turnPenalty: parseFloat(item._props.mousePenalty) / 100,
            ergoPenalty: parseFloat(item._props.weaponErgonomicPenalty) / 100.0,
        };
        if (item._parent === '5448e54d4bdc2dcc718b4568') {
            properties.propertiesType = 'ItemPropertiesArmor';
        } else if (hasCategory(item, '5448e5284bdc2dcb718b4567')) {
            properties.propertiesType = 'ItemPropertiesChestRig';
            properties = {
                ...properties,
                ...getGrids(item),
            };
        }
        const armorClass = getArmorClass(item);
        if (armorClass) {
            properties = {
                ...properties,
                bluntThroughput: item._props.BluntThroughput,
                class: armorClass,
                durability: getArmorDurability(item),
                repairCost: parseInt(item._props.RepairCost),
                armor_material_id: item._props.ArmorMaterial,
                zones: translationHelper.addTranslation(getArmorZones(item)),
                armorType: translationHelper.addTranslation(item._props.ArmorType, (lang) => {
                    if (item._props.ArmorType !== 'None') {
                        return lang[item._props.ArmorType];
                    }
                    return lang['NONE'].replace(/(?<!^|\s)\p{Lu}/gu, substr => {
                        return substr.toLowerCase();
                    });
                }),
                armorSlots: getArmorSlots(item),
            };
        }
    } else if (item._parent === '5448e53e4bdc2d60728b4567') {
        properties = {
            propertiesType: 'ItemPropertiesBackpack',
            speedPenalty: parseFloat(item._props.speedPenaltyPercent) / 100,
            turnPenalty: parseFloat(item._props.mousePenalty) / 100,
            ergoPenalty: parseFloat(item._props.weaponErgonomicPenalty) / 100,
            ...getGrids(item)
        };
    } else if (item._parent === '543be6564bdc2df4348b4568') {
        // grenades
        properties = {
            propertiesType: 'ItemPropertiesGrenade',
            fuse: item._props.explDelay,
            minExplosionDistance: item._props.MinExplosionDistance,
            maxExplosionDistance: item._props.MaxExplosionDistance,
            fragments: item._props.FragmentsCount,
            contusionRadius: item._props.ContusionDistance
        };
        properties.type = grenadeMap[item._props.ExplosionEffectType] ? grenadeMap[item._props.ExplosionEffectType] : item._props.ExplosionEffectType;
    } else if (hasCategory(item, '543be6674bdc2df1348b4569')) {
        // food and drink
        properties = {
            propertiesType: 'ItemPropertiesFoodDrink',
            energy: 0,
            hydration: 0,
            units: item._props.MaxResource,
            stimEffects: getStimEffects(item),
        };
        if (item._props.effects_health.Energy) {
            properties.energy = item._props.effects_health.Energy.value;
        }
        if (item._props.effects_health.Hydration) {
            properties.hydration = item._props.effects_health.Hydration.value;
        }
    } else if (item._parent === '5448e5724bdc2ddf718b4568') {
        properties = {
            propertiesType: 'ItemPropertiesGlasses',
            bluntThroughput: item._props.BluntThroughput,
            class: getArmorClass(item),
            durability: getArmorDurability(item),
            repairCost: parseInt(item._props.RepairCost),
            blindnessProtection: item._props.BlindnessProtection,
            speedPenalty: parseFloat(item._props.speedPenaltyPercent) / 100,
            turnPenalty: parseFloat(item._props.mousePenalty) / 100,
            ergoPenalty: parseFloat(item._props.weaponErgonomicPenalty) / 100,
            armor_material_id: item._props.ArmorMaterial,
        };
    } else if (hasCategory(item, ['5a341c4086f77401f2541505', '57bef4c42459772e8d35a53b', '5a341c4686f77469e155819e'])) {
        // headwear and ArmoredEquipment and FaceCover
        const armorClass = getArmorClass(item);
        if (armorClass) {
            // armored stuff only only
            properties = {
                bluntThroughput: item._props.BluntThroughput,
                class: armorClass,
                durability: getArmorDurability(item),
                repairCost: parseInt(item._props.RepairCost),
                speedPenalty: parseFloat(item._props.speedPenaltyPercent) / 100,
                turnPenalty: parseFloat(item._props.mousePenalty) / 100,
                ergoPenalty: parseFloat(item._props.weaponErgonomicPenalty) /100,
                blindnessProtection: item._props.BlindnessProtection,
                armor_material_id: item._props.ArmorMaterial,
                headZones: translationHelper.addTranslation(getArmorZones(item)),
                armorType: translationHelper.addTranslation(item._props.ArmorType, (lang) => {
                    if (item._props.ArmorType !== 'None') {
                        return lang[item._props.ArmorType];
                    }
                    return lang['NONE'].replace(/(?<!^|\s)\p{Lu}/gu, substr => {
                        return substr.toLowerCase();
                    });
                }),
                slots: getSlots(item),
                armorSlots: getArmorSlots(item),
            };
            setRicochetValues(properties, item);
            if (hasCategory(item, ['5a341c4086f77401f2541505', '5a341c4686f77469e155819e'])) {
                properties.propertiesType = 'ItemPropertiesHelmet';
                properties.deafening = item._props.DeafStrength;
                properties.blocksHeadset = item._props.BlocksEarpiece;
            } else if (hasCategory(item, '57bef4c42459772e8d35a53b')) {
                // armored equipment
                properties.propertiesType = 'ItemPropertiesArmorAttachment';
            } else if (item._parent === '65649eb40bf0ed77b8044453') {
                // built-in inserts
                properties.propertiesType = 'ItemPropertiesArmorAttachment';
            } else if (item._parent === '6ae86bbbcaa9da06590fca6d') {
                // plates
                properties.propertiesType = 'ItemPropertiesArmorAttachment';
            } 
        } else {
            // non-armored headwear (anything under Headwear, e.g. hats), and other non-armored items (e.g. helmet mounts) that have attachment slots
            const slots = item._props.Slots?.length ? getSlots(item) : [];
            if (hasCategory(item, '5a341c4086f77401f2541505') || slots.length > 0) {
                properties = {
                    slots,
                    propertiesType: 'ItemPropertiesHeadwear',
                };
            }
        }
    } else if (hasCategory(item, ['5795f317245977243854e041', '5671435f4bdc2d96058b4569', '5448bf274bdc2dfc2f8b456a'])) {
        properties = {
            propertiesType: 'ItemPropertiesContainer',
            ...getGrids(item)
        };
    } else if (hasCategory(item, '5422acb9af1c889c16000029')) {
        // weapons
        properties = {
            propertiesType: 'ItemPropertiesWeapon',
            caliber: item._props.ammoCaliber,
            ergonomics: item._props.Ergonomics,
            recoilVertical: item._props.RecoilForceUp,
            recoilHorizontal: item._props.RecoilForceBack,
            repairCost: item._props.RepairCost,
            default_ammo_id: itemIds.includes(item._props.defAmmo) && !disabledItemIds.includes(item._props.defAmmo) ? item._props.defAmmo : null,
            fireRate: item._props.bFirerate,
            effectiveDistance: item._props.bEffDist,
            sightingRange: item._props.SightingRange,
            maxDurability: item._props.MaxDurability,
            centerOfImpact: item._props.CenterOfImpact,
            deviationCurve: item._props.DeviationCurve,
            deviationMax: item._props.DeviationMax,
            recoilDispersion: item._props.RecolDispersion,
            recoilAngle: item._props.RecoilAngle,
            cameraRecoil: item._props.CameraRecoil,
            cameraSnap: item._props.CameraSnap,
            convergence: item._props.Convergence,
            allowedAmmo: item._props.Chambers[0]?._props.filters[0].Filter.filter(id => {
                return itemIds.includes(id) && !disabledItemIds.includes(id);
            }) || [],
            slots: getSlots(item),
            defaultPreset: Object.values(job.presets).filter(preset => {
                return preset.properties.default && preset.properties.items[0]._tpl === item._id;
            }).reduce((previousValue, currentValue) => {
                return currentValue.id;
            }, null),
            fireModes: translationHelper.addTranslation(item._props.weapFireType),
            presets: Object.values(job.presets).filter(preset => preset.properties.items[0]._tpl === item._id).map(preset => preset.id),
        };
        if (!properties.allowedAmmo.length) {
            for (const ammoId in job.bsgItems) {
                const ammoItem = job.bsgItems[ammoId];
                if (!ammoItem || disabledItemIds.includes(ammoId)) {
                    // item doesn't exist or is disabled
                    continue;
                }
                if (ammoItem._parent !== '5485a8684bdc2da71d8b4567') {
                    //not ammo
                    continue;
                }
                if (ammoItem._props.Caliber !== item._props.ammoCaliber) {
                    // wrong caliber
                    continue;
                }
                properties.allowedAmmo.push(ammoId);
            }
        }
        const preset = Object.values(job.presets).find(preset => preset.properties.default && preset.properties.items[0]._tpl === item._id);
        properties.defaultWidth = preset?.width ?? null;
        properties.defaultHeight = preset?.height ?? null;
        properties.defaultErgonomics = preset?.ergonomics ?? null;
        properties.defaultRecoilVertical = preset?.verticalRecoil ?? null;
        properties.defaultRecoilHorizontal = preset?.horizontalRecoil ?? null;
        properties.defaultWeight = preset?.weight ?? null;
    } else if (item._parent === '5a2c3a9486f774688b05e574') {
        // night vision
        properties = {
            propertiesType: 'ItemPropertiesNightVision',
            intensity: item._props.Intensity,
            noiseIntensity: item._props.NoiseIntensity,
            noiseScale: item._props.NoiseScale,
            diffuseIntensity: item._props.DiffuseIntensity,
        };
    } else if (item._parent === '5d21f59b6dbe99052b54ef83') {
        // thermal vision
        // capture here otherwise it will be counted as a weapon mod
    } else if (hasCategory(item, '5448fe124bdc2da5018b4567')) {
        properties = {
            propertiesType: 'ItemPropertiesWeaponMod',
            ergonomics: item._props.Ergonomics,
            recoil: item._props.Recoil,
            recoilModifier: item._props.Recoil / 100,
            accuracyModifier: item._props.Accuracy / 100,
            slots: getSlots(item)
        };
        if (hasCategory(item, ['55818add4bdc2d5b648b456f', '55818ae44bdc2dde698b456c', '5448fe7a4bdc2d6f028b456b'])) {
            properties.propertiesType = 'ItemPropertiesScope';
            properties.zoomLevels = item._props.Zooms;
            properties.sightingRange = item._props.SightingRange;
            properties.sightModes = item._props.ModesCount;
        } else if (hasCategory(item, ['5448bc234bdc2d3c308b4569', '610720f290b75a49ff2e5e25'])) {
            properties.propertiesType = 'ItemPropertiesMagazine';
            properties.capacity = item._props.Cartridges[0]._max_count;
            properties.loadModifier = item._props.LoadUnloadModifier / 100;
            properties.ammoCheckModifier = item._props.CheckTimeModifier / 100;
            properties.malfunctionChance = item._props.MalfunctionChance;
            properties.allowedAmmo = item._props.Cartridges[0]._props.filters[0].Filter.filter(id => {
                return itemIds.includes(id) && !disabledItemIds.includes(id);
            });
        } else if (item._parent === '555ef6e44bdc2de9068b457e') {
            properties.propertiesType = 'ItemPropertiesBarrel';            
            properties.centerOfImpact = item._props.CenterOfImpact;
            properties.deviationCurve = item._props.DeviationCurve;
            properties.deviationMax = item._props.DeviationMax;
        }
    } else if (item._parent === '5448f3ac4bdc2dce718b4569') {
        properties = {
            propertiesType: 'ItemPropertiesMedicalItem',
            uses: item._props.MaxHpResource || 1,
            useTime: item._props.medUseTime,
            cures: Object.keys(item._props.effects_damage).map(status => {
                if (status === 'DestroyedPart') return 'LostLimb';
                return status;
            }),
            locale: {},
        };
        if (item._props.effects_damage.DestroyedPart) {
            properties.propertiesType = 'ItemPropertiesSurgicalKit';
            properties.minLimbHealth = item._props.effects_damage.DestroyedPart.healthPenaltyMin / 100;
            properties.maxLimbHealth = item._props.effects_damage.DestroyedPart.healthPenaltyMax / 100;
        }
    } else if (item._parent === '5448f39d4bdc2d0a728b4568') {
        properties = {
            propertiesType: 'ItemPropertiesMedKit',
            hitpoints: item._props.MaxHpResource,
            useTime: item._props.medUseTime,
            maxHealPerUse: item._props.hpResourceRate,
            cures: Object.keys(item._props.effects_damage).filter(status => {
                return status !== 'RadExposure';
            }),
        };
        const hpCosts = ['LightBleeding', 'HeavyBleeding'];
        for (const status of hpCosts) {
            properties[`hpCost${status}`] = null;
            if (properties.cures.includes(status)) {
                properties[`hpCost${status}`] = item._props.effects_damage[status].cost;
            }
        }
    } else if (item._parent === '5448f3a14bdc2d27728b4569') {
        let effects_damage = item._props.effects_damage;
        if (Array.isArray(effects_damage)) {
            // some effects_damage are arrays (544fb3f34bdc2d03748b456a), others are dictionaries
            effects_damage = effects_damage.reduce((effects, current) => {
                effects[current.type] = current;
                return effects;
            }, {});
        }
        properties = {
            propertiesType: 'ItemPropertiesPainkiller',
            uses: item._props.MaxHpResource || 1,
            useTime: item._props.medUseTime,
            cures: Object.keys(effects_damage).filter(status => {
                return status !== 'RadExposure';
            }),
            painkillerDuration: effects_damage.Pain.duration,
            energyImpact: 0,
            hydrationImpact: 0
        };
        if (item._props.effects_health.Energy) {
            properties.energyImpact = item._props.effects_health.Energy.value;
        }
        if (item._props.effects_health.Hydration) {
            properties.hydrationImpact = item._props.effects_health.Hydration.value;
        }
    } else if (item._parent === '5448f3a64bdc2d60728b456a') {
        properties = {
            propertiesType: 'ItemPropertiesStim',
            useTime: item._props.medUseTime,
            cures: Object.keys(item._props.effects_damage).filter(status => {
                return status !== 'RadExposure';
            }),
            stimEffects: getStimEffects(item),
        };
    } else if (hasCategory(item, '543be5e94bdc2df1348b4568')) {
        properties = {
            propertiesType: 'ItemPropertiesKey',
            uses: item._props.MaximumNumberOfUsage
        };
    } else if (hasCategory(item, '5447e1d04bdc2dff2f8b4567')) {
        properties = {
            propertiesType: 'ItemPropertiesMelee',
            slashDamage: item._props.knifeHitSlashDam,
            stabDamage: item._props.knifeHitStabDam,
            hitRadius: item._props.knifeHitRadius
        };
    } else if (hasCategory(item, '5645bcb74bdc2ded0b8b4578')) {
        properties = {
            propertiesType: 'ItemPropertiesHeadphone',
            ambientVolume: item._props.AmbientVolume,
            compressorAttack: item._props.CompressorAttack,
            compressorGain: item._props.CompressorGain,
            compressorRelease: item._props.CompressorRelease,
            compressorThreshold: item._props.CompressorThreshold,
            compressorVolume: item._props.CompressorVolume,
            cutoffFrequency: item._props.CutoffFreq,
            distanceModifier: item._props.RolloffMultiplier,
            distortion: item._props.Distortion,
            dryVolume: item._props.DryVolume,
            highFrequencyGain: item._props.HighFrequenciesGain,
            resonance: item._props.Resonance,
        };
    } else if (item._props.MaxResource) {
        properties = {
            propertiesType: 'ItemPropertiesResource',
            units: item._props.MaxResource,
        }
    }
    if (item?._props?.DurabilityBurnModificator && item._props.DurabilityBurnModificator !== 1) {
        properties.durabilityBurnFactor = item._props.DurabilityBurnModificator;
    }
    if (item?._props?.HeatFactor && item._props.HeatFactor !== 1) {
        properties.heatFactor = item._props.HeatFactor;
    }
    if (item?._props?.CoolFactor && item._props.CoolFactor !== 1) {
        properties.coolingFactor = item._props.CoolFactor;
    }
    if (properties && item?._props?.CalibrationDistances?.length) {
        properties.zeroingDistances = item._props.CalibrationDistances;
    }
    if (properties && ['ItemPropertiesHelmet', 'ItemPropertiesArmorAttachment'].includes(properties.propertiesType)) {
        properties.blocksEyewear = item?._props?.BlocksEyewear;
        properties.blocksHeadwear = item?._props?.BlocksHeadwear;
    }
    const directions = [
        'Left',
        'Right',
        'Up',
        'Down',
    ];
    if (directions.some(dir => item?._props?.[`ExtraSize${dir}`])) {
        properties.increaseSizeForced = item._props.ExtraSizeForceAdd;
        properties.increaseSize = directions.reduce((sizes, dir) => {
            if (item?._props?.[`ExtraSize${dir}`]) {
                sizes[dir.toLocaleLowerCase()] = item?._props?.[`ExtraSize${dir}`];
            }
            return sizes;
        }, {});
    }
    const tape = job?.tapeList.find(t => t.id === tarkovDevItem.id);
    if (tape) {
        properties = {
            propertiesType: 'ItemPropertiesInfoContent',
            content: translationHelper.addTranslation(tape.subtitles.map(sub => sub.id)),
        };
    }
    if (!properties && translationHelper.locales.en[`${tarkovDevItem.id}_Note_Page1_Text1`]) {
        properties = {
            propertiesType: 'ItemPropertiesInfoContent',
            content: [],
        };
        for (const key of Object.keys(translationHelper.locales.en)) {
            if (!key.startsWith(`${tarkovDevItem.id}_Note_`)) {
                continue;
            }
            properties.content.push(translationHelper.addTranslation(key, (lang => {
                let translated = lang[key];
                if (!translated) {
                    translated = translationHelper.locales.en[key];
                }
                if (!translated) {
                    return key;
                }
                return unityRichTextToHtml(translated);
            })));
        }
    }
    return properties;
};

const exportObj = {
    setItemPropertiesOptions: setAll,
    getSpecialItemProperties: getItemProperties,
    topCategories: topCategories
};

export default exportObj;

export const setItemPropertiesOptions = async (options) => {
    return setAll(options);
}

export const getSpecialItemProperties = async (...args) => {
    return getItemProperties(...args);
}
