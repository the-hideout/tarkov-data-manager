import tarkovDevData from "./tarkov-data-tarkov-dev.mjs";

const emptyData = {
    extracts: [],
    transits: [],
    doors: [],
    zones: [],
    hazards: [],
    locks: [],
    loot_points: [],
    loot_containers: [],
    stationary_weapons: [],
    switches: [],
    quest_items: [],
    spawns: [],
    path_destinations: [],
    padlocks: [],
    un_door_blockers: [],
    north_rotation: 0,
};

const excludedExtracts = {
    Shoreline: [
        {
            name: 'exit_ALL_alpinist_shoreline',
        }
    ],
    TarkovStreets: [
        { // Old Stylobate Building Elevator
            name: 'Exit_E1',
        },
        { // Old Scav Checkpoint
            name: 'Exit_E6',
        },
        { // new Scav Checkpoint
            name:'E6_new',
        },
        { // old Crash Site
            name: 'Exit_E4_new',
            requirements: {
                status: 'Pending',
            }
        }
    ]
};
const excludedZones = {
    RezervBase: [
        'fuel4',
    ],
};

// zones used by quests that are missing from the map data, in the same format as quest_triggers
const missingZones = {
    Woods: [
        { // Ice Cream Cones; the locked bunker, ZB-014
            name: 'bunker2',
            pos: [-443.01, -14.99, 67.67],
            outline: [
                [-436.08, -12.66, 57.07],
                [-450.45, -12.66, 57.07],
                [-450.45, -12.66, 73.06],
                [-436.08, -12.66, 73.06],
            ],
            bottom: -14.96,
            top: -10.36,
        },
    ],
};

const stationaryWeapons = {
    '5d319c3748f0354602135916': '5cdeb229d7f00c000e7ce174', // Utyos
    '5d7296aea4b93651e424b443': '5d52cc5ba4b9367408500062', // AGS-30
};

const extractFactionReplacement = {
    secret: 'pmc',
};

const addLocation = (obj) => {
    // for the new data, we have to negate the x value
    obj.location = {};
    if (obj.pos) {
        obj.location.position = {
            x: obj.pos[0]*-1,
            y: obj.pos[1],
            z: obj.pos[2],
        };
    }
    if (obj.outline) {
        obj.location.outline = obj.outline?.reduce((points, point) => {
            if (!points.some(p => p[0]*-1 === point[0] && p[2] === point[2])) {
                points.push({
                    x: point[0]*-1,
                    y: point[1],
                    z: point[2],
                });
            }
            return points;
        }, []);
    }
    obj.location.top = obj.top;
    obj.location.bottom = obj.bottom;
    if (obj.positions) {
        obj.locations = obj.positions.map(pos => {
            return {
                x: pos[0]*-1,
                y: pos[1],
                z: pos[2],
            };
        });
    }
    return obj;
};

const filterOutline = (obj) => {
    return {
        ...obj,
        outline: obj.outline?.reduce((points, point) => {
            if (!points.some(p => p[0] === point[0] && p[2] === point[2])) {
                points.push(point);
            }
            return points;
        }, []),
    };
};

// the new data uses lowercase switch operations, but we output them capitalized
const capitalize = (value) => {
    return value ? value[0].toUpperCase() + value.slice(1) : value;
};

// door blockers don't reference the door they block, so we use the closest one
const getBlockedDoor = (blocker, doors) => {
    let blockedDoor;
    let closest = 1; // blockers are within 0.4 of their door; the next closest door is over 1.5 away
    for (const door of doors) {
        // a door's pos can be its hinge, so also check the positions of its parts
        for (const pos of [door.pos, ...(door.parts?.map(part => part[1]) ?? [])]) {
            const distance = Math.hypot(pos[0] - blocker.pos[0], pos[1] - blocker.pos[1], pos[2] - blocker.pos[2]);
            if (distance < closest) {
                closest = distance;
                blockedDoor = door;
            }
        }
    }
    return blockedDoor;
};

const skipMaps = [
    'develop',
];

const mapDetailsTools = {
    getAllMapDetails: async (locations, items, en, options = {}) => {
        const duplicateMaps = {
            'factory4_day': Object.values(locations.locations).find(m => m.Id === 'factory4_night'),
            'laboratory': Object.values(locations.locations).find(m => m.Id === 'laboratory_dark'),
            'Sandbox': Object.values(locations.locations).find(m => m.Id === 'Sandbox_high'),
        };
        const mapDetails = {};
        const requests = [];
        const returnData = {};
        for (const id in locations.locations) {
            if (!en[`${id} Name`]) {
                continue;
            }
            returnData[id] = {};
            const map = locations.locations[id];
            requests.push(mapDetailsTools.getMapDetails(map, items, options).then(data => {
                mapDetails[id] = data;
            }));
        }
        await Promise.all(requests);
        for (const id in returnData) {
            if (!mapDetails[id]) {
                continue;
            }
            for (const field in mapDetails[id]) {
                returnData[id][field] = mapDetails[id][field];
            }
            for (const dataType in emptyData) {
                returnData[id][dataType] ??= structuredClone(emptyData[dataType]);
            }
        }

        // some maps have no data of their own, so copy it from their counterpart
        // must happen after all maps are populated so the copy isn't overwritten
        for (const id of Object.keys(returnData)) {
            const targetMap = duplicateMaps[locations.locations[id].Id];
            if (!targetMap) {
                continue;
            }
            returnData[targetMap._Id] = structuredClone(returnData[id]);
        }
        return returnData;
    },

    getMapDetails: async (map, items, options = {}) => {
        let mapData;
        try {
            mapData = await tarkovDevData.mapData(map.Id, options);
        } catch (error) {
            if (error.message === '404 Not Found') {
                if (!map.Enabled && !map.Locked) {
                    console.warn(`No map details data for ${map.Id} ${map._Id}`);
                }
                return structuredClone(emptyData);
            }
            return Promise.reject(error);
        }
        const returnData = structuredClone(emptyData);
        returnData.extracts = mapData.exfils.reduce((extracts, extract) => {
            /*if (extract.location.size.x <= 1 && extract.location.size.y <= 1 && extract.location.size.z <= 1) {
                return extracts;
            }*/
            const excludeTest = excludedExtracts[map.Id]?.find(e => e.name === extract.name);
            if (excludeTest) {
                if (!excludeTest.requirements) {
                    return extracts;
                }
                /*let matched = true;
                for (const property in excludeTest.requirements) {
                    if (excludeTest.requirements[property] !== extract[property]) {
                        matched = false;
                        break;
                    }
                }
                if (matched) {
                    return extracts;
                }*/
            }
            let duplicateExtract = extracts.find(e => {
                if (e.name !== extract.name) {
                    return false;
                }
                if (e.pos[0] !== extract.pos[0] || e.pos[2] !== extract.pos[2]) {
                    return false;
                }
                return true;
            });
            if (duplicateExtract) {
                if (duplicateExtract.faction === 'pmc') {
                    duplicateExtract.faction = 'shared';
                    return extracts;
                }
                extracts = extracts.filter(e => e !== duplicateExtract);
                extract.faction = 'shared';
            }
            extract.faction = extractFactionReplacement[extract.faction] ?? extract.faction;
            extracts.push(extract);
            return extracts;
        }, []).map(extract => {
            switch (extract.faction){
                case 'scav':
                    extract.exfilType = 'ScavExfiltrationPoint';
                    break;
                case 'shared':
                    extract.exfilType = 'SharedExfiltrationPoint';
                    break;
                default:
                    extract.exfilType = 'ExfiltrationPoint';
            }
            // the first switch is the main one
            extract.exfilSwitchIds = extract.switch_ids ?? [];
            extract.exfilSwitchId = extract.exfilSwitchIds[0] ?? null;

            return extract;
        }).map(extract => addLocation(extract));

        returnData.transits = mapData.transit_points.map(transit => addLocation(transit));

        returnData.doors = mapData.doors.map(door => addLocation(door));

        const extraZones = structuredClone(missingZones[map.Id] ?? [])
            .filter(zone => !mapData.quest_triggers.some(z => z.name === zone.name));
        returnData.zones = [...mapData.quest_triggers, ...extraZones]
            .filter(z => !excludedZones[map.Id]?.includes(z.id))
            .map(zone => {
                addLocation(zone);
                zone.id = zone.name;
                return zone;
            });

        returnData.hazards = [
            ...mapData.minefields.map(hazard => {
                return {
                    ...hazard,
                    hazardType: 'Minefield',
                };
            }),
            ...mapData.mines_directional.map(hazard => {
                return {
                    ...hazard,
                    hazardType: 'Minefield',
                };
            }),
            ...mapData.sniper_zones.map(hazard => {
                return {
                    ...hazard,
                    hazardType: 'SniperFiringZone',
                };
            }),
            ...mapData.damage_zones?.map(hazard => {
                return {
                    ...hazard,
                    hazardType: hazard.kind,
                };
            }) ?? [],
            ...mapData.traps?.map(hazard => {
                return {
                    ...hazard,
                    hazardType: hazard.kind,
                };
            }) ?? [],
        ].map(hazard => addLocation(hazard));
        
        returnData.locks = mapData.doors.map(door => {
            if (!door.key_id) {
                return;
            }
            return {
                ...door,
                key: door.key_id,
                lockType: door.kind,
            };
            /*return {
                ...door,
                needsPower: returnData.no_power?.some(pow => {
                    if (pow.location.position.x !== l.location.position.x) {
                        return false;
                    }
                    if (pow.location.position.y !== l.location.position.y) {
                        return false;
                    }
                    if (pow.location.position.z !== l.location.position.z) {
                        return false;
                    }
                    return true;
                }),
            }*/
        }).filter(Boolean).map(lock => addLocation(lock));
        const lockedContainers = mapData.containers.filter(container => container.key_id && container.active);
        returnData.locks.push(...lockedContainers.map(container => addLocation({
            ...structuredClone(container),
            key: container.key_id,
            lockType: 'container',
        })));
        for (const sw of mapData.interaction_switches ?? []) {
            if (sw.state !== 'locked' || mapData.un_door_blockers?.some(blocker => blocker.id === sw.id)) {
                continue; // door blockers are handled separately
            }
            // the required item's id is only found in the switch's actions
            const key = sw.actions?.find(action => /^[0-9a-f]{24}$/.test(action));
            if (!key) {
                continue;
            }
            returnData.locks.push(addLocation({
                ...structuredClone(sw),
                key,
                lockType: 'switch',
            }));
        }
        returnData.padlocks = mapData.padlocks?.map(padlock => addLocation(structuredClone(padlock))) ?? [];
        returnData.un_door_blockers = mapData.un_door_blockers?.map(blocker => {
            const blockedDoor = getBlockedDoor(blocker, mapData.doors.filter(door => door.kind === 'door'));
            if (!blockedDoor) {
                console.warn(`Could not find door for door blocker ${blocker.id} on ${map.Id}`);
            }
            return addLocation({
                ...structuredClone(blocker),
                blocked_door: blockedDoor ? {
                    id: blockedDoor.id,
                    name: blockedDoor.name,
                    key_id: blockedDoor.key_id,
                } : null,
            });
        });
        /*returnData.modes = {
            'pvp-season': {
                locks: mapData.un_door_blockers?.map(raw => {
                    const blocker = addLocation(structuredClone(raw));
                    return {
                        id: blocker.id,
                        lockType: 'doorBlocker',
                        key: blocker.key_id,
                        needsPower: false,
                        ...blocker.location,
                    };
                }) ?? [],
            },
        };*/
        returnData.loot_points = mapData.loose_points.map(point => addLocation(point));
        returnData.loot_containers = mapData.containers.map(container => addLocation(container));
        returnData.stationary_weapons = mapData.stationary?.map(stationary => {
            const tplId = stationaryWeapons[stationary.weapon_id];
            if (!tplId) {
                console.warn(`Unknown stationary weapon id ${stationary.weapon_id}`);
                return false;
            }
            stationary.weaponItemId = tplId;
            addLocation(stationary);
            return stationary;
        }).filter(Boolean) ?? [];

        returnData.switches = mapData.interaction_switches?.map(sw => addLocation({
            ...sw,
            hasCollider: sw.has_collider,
            doorId: sw.door ?? null,
            extractId: sw.exfil ?? null,
            previousSwitchId: sw.previous_switch ?? null,
            interactionType: capitalize(sw.interaction),
            nextSwitches: sw.next_switches?.map(next => ({
                operation: capitalize(next.operation),
                targetSwitchId: next.id,
            })) ?? [],
        })) ?? [];
        returnData.quest_items = mapData.quest_items?.map(questItem => addLocation(structuredClone(questItem))).filter(Boolean).map(point => addLocation(point));
        returnData.spawns = mapData.spawn_points.map(spawn => addLocation(spawn));
        returnData.path_destinations = mapData.vehicle_waypoints?.map(waypoint => addLocation({
            ...waypoint,
            id: waypoint.name,
        })) || [];
        returnData.north_rotation = mapData.north_rotation ?? 0;
        return returnData;
    },
};

export default mapDetailsTools;