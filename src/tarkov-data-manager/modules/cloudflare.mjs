//import zlib from 'zlib';

import Cloudflare from 'cloudflare';
import { S3Client, PutObjectCommand } from "@aws-sdk/client-s3";

import sleep from './sleep.js';

const BASE_URL = 'https://api.cloudflare.com/client/v4/';

const client = new Cloudflare({
    apiToken: process.env.CLOUDFLARE_TOKEN,
});

const namespace = process.env.NODE_ENV === 'production' ? '2e6feba88a9e4097b6d2209191ed4ae5' : '17fd725f04984e408d4a70b37c817171';
const accountId = '424ad63426a1ae47d559873f929eb9fc';
//namespace = '2e6feba88a9e4097b6d2209191ed4ae5'; // force production

const useR2 = process.env.CDN_STORAGE_BACKEND === 'r2';

const buckets = {
    jsonApi: {
        name: process.env.NODE_ENV === 'production' ? 'api' : 'api-dev',
        domain: process.env.NODE_ENV === 'production' ? 'json.tarkov.dev' : 'json-dev.tarkov.dev',
    },
    images: {
        name: 'tarkov-assets-datasync-test',
        domain: 'assets.tarkov.dev',
    },
    playerProfiles: {
        name: useR2 ? 'tarkov-players' : 'players.tarkov.dev',
        domain: 'players.tarkov.dev',
    },
};

const s3Client = new S3Client({
    region: "auto",
    endpoint: `https://${accountId}.r2.cloudflarestorage.com`,
    credentials: {
        accessKeyId: process.env.R2_ACCESS_KEY_ID,
        secretAccessKey: process.env.R2_SECRET_ACCESS_KEY,
    },
});

const doRequest = async (options = {}) => {
    if (!options.path) {
        return Promise.reject(new Error('Must specify path for cloudflare request'));
    }
    const method = options.method ?? 'GET';
    const path = options.path;
    const body = options.body;
    options.attempt ??= 0;
    options.retryLimit ??= 3;
    const timeout = options.timeout ?? 20000;

    if (!process.env.CLOUDFLARE_TOKEN) {
        return {
           result: null,
           success: false,
           errors: [`Cloudflare token not set; skipping ${method} ${path}`],
           messages: []
        };
    }

    //let namespace = process.env.NODE_ENV === 'production' ? '2e6feba88a9e4097b6d2209191ed4ae5' : '17fd725f04984e408d4a70b37c817171';
    //namespace = '2e6feba88a9e4097b6d2209191ed4ae5'; // force production

    const fullCloudflarePath = `accounts/424ad63426a1ae47d559873f929eb9fc/storage/kv/namespaces/${namespace}/${path}`;

    if (body){
        if (options.metadata) {
            const form = new FormData();
            form.append('value', body);
            form.append('metadata', JSON.stringify(options.metadata));
            requestOptions.body = form;
        } else {
            requestOptions.body = body;
        }
    }

    try {
        const response = await fetch(`${BASE_URL}${fullCloudflarePath}`, {
            method: method,
            headers: {
                'authorization': `Bearer ${process.env.CLOUDFLARE_TOKEN}`,
                ...options.headers,
            },
            signal: AbortSignal.any([
                options.signal,
                AbortSignal.timeout(timeout),
            ].filter(Boolean)),
        });
        if (!response.ok) {
            throw new Error(`${response.status} ${response.statusText}`);
        }
        return response.json();
    } catch (error) {
        if (options.attempt >= options.retryLimit) {
            return {
                success: false,
                errors: [error],
                messages: [],
            };
        }
        options.attempt++;
        await sleep(1000, options.signal);
        return doRequest(options);
    }
};

export const getKeys = async () => {
    return doRequest({path: 'keys'});
};

const getOldKeys = async () => {
    if (!process.env.CLOUDFLARE_TOKEN) {
        return {
           result: null,
           success: false,
           errors: [`Cloudflare token not set; skipping GET of old keys`],
           messages: []
        };
    }
    const requestOptions = {
        method: 'GET',
        headers: {
            'authorization': `Bearer ${process.env.CLOUDFLARE_TOKEN}`,
        },
    };
    const fullCloudflarePath = `accounts/424ad63426a1ae47d559873f929eb9fc/storage/kv/namespaces/2973a2dd070e4a348d87084171efe11a/keys`;
    let response;
    try {
        response = await fetch(`${BASE_URL}${fullCloudflarePath}`, requestOptions);
    } catch (requestError){
        console.log(requestError);
    }

    return response.json();
};

const deleteValue = async (key) => {
    if (!process.env.CLOUDFLARE_TOKEN) {
        return {
           result: null,
           success: false,
           errors: [`Cloudflare token not set; skipping DELETE of ${key}`],
           messages: []
        };
    }
    const requestOptions = {
        method: 'DELETE',
        headers: {
            'authorization': `Bearer ${process.env.CLOUDFLARE_TOKEN}`,
        },
    };
    const fullCloudflarePath = `accounts/424ad63426a1ae47d559873f929eb9fc/storage/kv/namespaces/2973a2dd070e4a348d87084171efe11a/values/${key}`;
    let response;
    try {
        response = await fetch(`${BASE_URL}${fullCloudflarePath}`, requestOptions);
    } catch (requestError){
        console.log(requestError);
    }

    return response.json();
};

const deleteValues = async (keys) => {
    if (!process.env.CLOUDFLARE_TOKEN) {
        return {
           result: null,
           success: false,
           errors: [`Cloudflare token not set; skipping DELETE ${keys.length} kv pairs`],
           messages: []
        };
    }
    if (!keys || !Array.isArray(keys) || keys.length > 10000) {
        return {
            result: null,
            success: false,
            errors: [`Must supply an array of keys (10,000 maximum) to delete`],
            messages: []
         };
    }
    const requestOptions = {
        method: 'DELETE',
        headers: {
            'authorization': `Bearer ${process.env.CLOUDFLARE_TOKEN}`,
        },
        body: JSON.stringify(keys)
    };
    const fullCloudflarePath = `accounts/424ad63426a1ae47d559873f929eb9fc/storage/kv/namespaces/2973a2dd070e4a348d87084171efe11a/bulk`;
    let response;
    try {
        response = await fetch(`${BASE_URL}${fullCloudflarePath}`, requestOptions);
    } catch (requestError){
        console.log(requestError);
    }

    return response.json();
};

const chunkArray = (myArray, chunkSize) => {
    const chunks = [];

    for (let i = 0; i < myArray.length; i += chunkSize) {
        const chunk = myArray.slice(i, i + chunkSize);
        chunks.push(chunk);
    }

    return chunks;
};

export const purgeCache = async (urls) => {
    if (typeof urls === 'string') {
        urls = [urls];
    }
    const requestOptions = {
        method: 'POST',
        headers: {
            'authorization': `Bearer ${process.env.CLOUDFLARE_TOKEN}`,
        },
        body: JSON.stringify({
            files: urls
        }),
    };
    return fetch(`${BASE_URL}zones/a17204c79af55fcf05e4975f66e2490e/purge_cache`, requestOptions).then(r => r.json()).then(response => {
        if (response.success === false && response.errors) {
            //console.log(`Error purging ${urls.join(', ')}: ${response.errors.map(err => err.message).join(', ')}`);
            return Promise.reject(new Error(`${response.errors[0].message} (${response.errors[0].code}) purging ${urls.join(', ')}: `));
        }
        return response;
    });
};

const cloudflare = {
    put: async (key, value, options = {}) => {
        const encoding = 'base64';
        if (typeof value === 'object') {
            value = JSON.stringify(value);
        } 
        //return doRequest('PUT', 'values', key, zlib.gzipSync(value).toString(encoding), false, {compression: 'gzip', encoding: encoding}).then(response => {
        //return doRequest({method: 'PUT', path: `values/${key}`, body: value, ...options});
        return client.kv.namespaces.values.update(key, {
            account_id: accountId,
            namespace_id: namespace,
            value,
        }).then(error => {
            //console.log('put response', response);
            const result = {
                result: {},
                success: true,
                errors: [],
                messages: [],
            };
            if (error) {
                return error;
            }
            return result;
        }).catch(error => {
            //console.log('put error', error);
            return Promise.reject(error);
        });
    },
    putBulk: (kvPairs, options = {}) => {
        let requestBody = kvPairs;
        if (Array.isArray(requestBody)) {
            requestBody = JSON.stringify(requestBody);
        } else if (typeof requestBody === 'object') {
            requestBody = JSON.stringify(Object.keys(kvPairs).map(key => {
                return {
                    key,
                    value: kvPairs[key],
                };
            }));
        }
        return doRequest({method: 'PUT', path: 'bulk', body: requestBody, ...options});
    },
    getKeys: getKeys,
    purgeCache: purgeCache,
    purgeCachePrefix: async (urlPrefixes) => {
        if (typeof urlPrefixes === 'string') {
            urlPrefixes = [urlPrefixes];
        }
        if (!urlPrefixes.length) {
            return;
        }
        urlPrefixes = urlPrefixes.map(prefix => {
            return prefix.replace('http://', '').replace('https://', '');
        });
        const prefixChunks = chunkArray(urlPrefixes, 100);
        const responses = [];
        for (const prefixes of prefixChunks) {
            const requestOptions = {
                method: 'POST',
                headers: {
                    'authorization': `Bearer ${process.env.CLOUDFLARE_TOKEN}`,
                },
                body: JSON.stringify({
                    prefixes: prefixes
                }),
            };
            const purgeResposne = await fetch(`${BASE_URL}zones/a17204c79af55fcf05e4975f66e2490e/purge_cache`, requestOptions).then(r => r.json()).then(response => {
                if (response.success === false && response.errors) {
                    //console.log(`Error purging ${urls.join(', ')}: ${response.errors.map(err => err.message).join(', ')}`);
                    return Promise.reject(new Error(`${response.errors[0].message} (${response.errors[0].code}) purging ${urlPrefixes.join(', ')}: `));
                }
                return response;
            });
            responses.push(purgeResposne);
        }
        return responses;
    },
    //getOldKeys: getOldKeys,
    //delete: deleteValue,
    //deleteBulk: deleteValues
    d1Query: async (query, params, options = {}) => {
        if (!process.env.CLOUDFLARE_TOKEN) {
            return Promise.reject(new Error('Cannot query; CLOUDFLARE_TOKEN is not set'));
        }
        const response = await client.d1.database.query('6b25079c-ab80-41ba-bbe8-ed0f2913f87e', {
            account_id: accountId,
            sql: query,
            params,
        }).then((res) => Array.isArray(res.result) ? res.result[0] : res.result).catch(error => {
            if (error instanceof Cloudflare.APIError && error.status === 504) {
                return error;
            }
            return Promise.reject(error);
        });
        /*const response = await fetch(`${BASE_URL}accounts/424ad63426a1ae47d559873f929eb9fc/d1/database/6b25079c-ab80-41ba-bbe8-ed0f2913f87e/query`, {
            method: 'POST',
            headers: {
                'authorization': `Bearer ${process.env.CLOUDFLARE_TOKEN}`,
                'Content-Type': 'application/json',
            },
            body: JSON.stringify({
                params: params ?? [],
                sql: query,
            }),
        });*/
        if (!response.success) {
            if (options.maxRetries) {
                if (!options.attempt) {
                    options.attempt = 0;
                }
                if (!options.retryDelay) {
                    options.retryDelay = 1000;
                }
                if (options.attempt <= options.maxRetries) {
                    options.attempt++;
                    if (options.logger) {
                        //options.logger.warn(`D1 Query returned ${response.errors?.map(err => err.message).joint(', ') ?? 'error'} on attempt ${options.attempt} of ${options.maxRetries + 1}; retrying in ${options.retryDelay}ms`);
                        options.logger.warn(`D1 Query returned ${JSON.stringify(response)} on attempt ${options.attempt} of ${options.maxRetries + 1}; retrying in ${options.retryDelay}ms`);
                    }
                    await sleep(options.retryDelay, options.signal);
                    return cloudflare.d1Query(query, params, options);
                }
            }
            //return Promise.reject(new Error(`${response.status} ${response.statusText}`));
            return Promise.reject(new Error(`${JSON.stringify(response)}`));
        }
        /*const result = await response.json();
        if (!result.success && result.errors) {
            return Promise.reject(new Error(`${result.errors[0].message} (${result.errors[0].code})`));
        }*/
        return response;
    },
    r2Put: (uploadParams) => {
        if (!uploadParams.Bucket) {
            return Promise.reject(new Error('Bucket parameter missing'));
        }
        if (!uploadParams.Key) {
            return Promise.reject(new Error('Key parameter missing'));
        }
        if (!uploadParams.Body) {
            return Promise.reject(new Error('Body parameter missing'));
        }
        uploadParams.ContentType ??= 'text/html';
        return s3Client.send(new PutObjectCommand(uploadParams));
    },
    buckets,
    s3Client,
};

export const { put } = cloudflare;

export default cloudflare;
