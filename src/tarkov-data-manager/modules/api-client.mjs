import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';

import sleep from './sleep.js';

// Bind a validator to the exact local JSON, request URL and environment.
// Older caches without metadata get one unconditional refresh.
function cacheKey(url) {
    return crypto.hash('sha256', JSON.stringify([process.env.NODE_ENV ?? 'dev', url.href]));
}

class ApiClient {
    constructor(options = {}) {
        this.cacheFolder = options.cacheFolder;
        this.urlBase = options.urlBase;
        this.urlPattern = options.urlPattern ?? '{urlBase}{pathname}';
        this.headers = options.headers;

        if (typeof options.buildUrl === 'function') {
            this.buildUrlCustom = options.buildUrl;
        }
    }

    cachePath(filename) {
        const pathParts = [
            import.meta.dirname,
            '..',
            'cache',
        ];
        if (this.cacheFolder) {
            pathParts.push(this.cacheFolder);
        }
        if (filename) {
            pathParts.push(filename);
        }
        return path.join(...pathParts);
    }

    ensureCachePath() {
        const path = this.cachePath();
        if (fs.existsSync(path)) {
            return;
        }
        fs.mkdirSync(path, { recursive: true });
    }

    writeToCache(filename, content) {
        this.ensureCachePath();
        const target = this.cachePath(filename);
        const temporary = `${target}.${crypto.randomUUID()}.tmp`;
        try {
            fs.writeFileSync(temporary, content);
            fs.renameSync(temporary, target);
        } finally {
            fs.rmSync(temporary, { force: true });
        }
    }

    getValidator(filename, url) {
        try {
            const metadata = JSON.parse(fs.readFileSync(this.cachePath(`${filename}.etag`)));
            if (metadata?.key !== cacheKey(url) || typeof metadata.etag !== 'string' || !metadata.etag) {
                return;
            }
            const body = fs.readFileSync(this.cachePath(filename));
            if (metadata.hash === crypto.hash('sha256', body)) {
                return { etag: metadata.etag, body };
            }
        } catch (error) {
            if (error.code !== 'ENOENT' && !(error instanceof SyntaxError)) throw error;
        }
    }

    buildUrl(options = {}) {
        if (this.buildUrlCustom) {
            return this.buildUrlCustom(options);
        }
        const urlString = this.urlPattern
            .replace('{urlBase}', this.urlBase)
            .replace('{pathname}', options.pathname ?? '');
        const url = new URL(urlString);
        options.searchParams ??= {};
        for (const pName in options.searchParams) {
            url.searchParams.set(pName, options.searchParams[pName]);
        }
        return url;
    }

    getCachedName(options) {
        const url = this.buildUrl(options);
        const pathname = url.toString().split('/').pop();
        return pathname
            .replace(/[\x00-\x1F\x7F]/g, '')  // Remove control characters
            .replace(/[<>:"/\\|?*]/g, '_')    // Replace illegal characters with underscores
            .replace(/[\s.]+$/, '');          // Strip trailing spaces and periods
    }

    getCached(options) {
        //console.log('getCached');
        return JSON.parse(fs.readFileSync(this.cachePath(options.cachedName)));
    }

    async get(options = {}) {
        options.cachedName ??= this.getCachedName(options);
        //console.log(options.cachedName);
        if (!options.refresh) {
            try {
                return this.getCached(options);
            } catch (error) {
                if (error.code !== 'ENOENT' && 
                    !error.message.includes('Unexpected end of JSON input')
                ) {
                    return Promise.reject(error);
                }
                options.notCached = true;
            }
        }
        await this.prepareRequest(options);
        const url = this.buildUrl(options);
        const cached = this.getValidator(options.cachedName, url);
        const result = await this.request(options, url, cached);
        if (result.notModified) return JSON.parse(cached.body);
        if (result.response) return result.response;

        const content = JSON.stringify(result.data, null, 4);
        this.writeToCache(options.cachedName, content);
        const metadata = `${options.cachedName}.etag`;
        if (result.etag) {
            this.writeToCache(metadata, JSON.stringify({
                key: cacheKey(url),
                hash: crypto.hash('sha256', content),
                etag: result.etag,
            }));
        } else {
            fs.rmSync(this.cachePath(metadata), { force: true });
        }
        return result.data;
    }

    // Runs only when a request is about to be sent (not for cache hits).
    // Subclasses can override it to do async setup the URL depends on.
    async prepareRequest(options) {
    }

    // Turns a successful response into { data, etag } to be cached, or
    // { response } to hand the raw response back to the caller uncached.
    // Errors thrown here are retried like network errors.
    async parseResponse(response, options) {
        if (response.headers.get('content-type')?.includes('application/json')) {
            return { data: await response.json(), etag: response.headers.get('etag') };
        }
        return { response };
    }

    async request(options, requestURL, cached) {
        options.attempt ??= 0;
        options.retryLimit ??= 10;
        const timeout = options.timeout ?? 60000;
        const headers = new Headers({ ...options.headers, ...this.headers });
        headers.delete('If-None-Match');
        if (cached) headers.set('If-None-Match', cached.etag);
        try {
            const response = await fetch(requestURL, {
                method: options.method ?? 'GET',
                headers,
                timeout: {
                    request: 60000,
                },
                signal: AbortSignal.any([
                    options.signal,
                    AbortSignal.timeout(timeout),
                ].filter(Boolean)),
            });
            // Use the snapshot we validated even if another refresh replaced the file.
            if (response.status === 304 && cached) {
                return { notModified: true };
            }
            if (!response.ok) {
                if (response.status === 404) {
                    options.retryLimit = 0;
                }
                const error = new Error(`${response.status} ${response.statusText}`);
                error.code = response.status;
                return Promise.reject(error);
            }
            // awaited so parse failures reach the retry handler below
            return await this.parseResponse(response, options);
        } catch (error) {
            if (options.attempt >= options.retryLimit) {
                return Promise.reject(error);
            }
            options.attempt++;
            await sleep(1000, options.signal);
            return this.request(options, requestURL, cached);
        }
    }
}

export default ApiClient;
