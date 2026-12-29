import crypto from 'node:crypto';

// Pointer files are tiny; anything bigger is real content.
const maxPointerLength = 1024;
const pointerRegEx = /^version https:\/\/git-lfs\.github\.com\/spec\/v1\r?\noid sha256:(?<oid>[0-9a-f]{64})\r?\nsize (?<size>\d+)\s*$/;

// Returns { oid, size } if text is a Git LFS pointer file, otherwise undefined.
export const parseLfsPointer = (text) => {
    if (typeof text !== 'string' || text.length > maxPointerLength) {
        return;
    }
    const match = text.match(pointerRegEx);
    if (!match) {
        return;
    }
    return {
        oid: match.groups.oid,
        size: Number(match.groups.size),
    };
};

const lfsError = (message, code) => {
    const error = new Error(`Git LFS: ${message}`);
    if (code) {
        error.code = code;
    }
    return error;
};

// Downloads the object a pointer refers to from an LFS server, using the batch API.
// lfsUrl is the repo's LFS endpoint, e.g. https://lfs.example.com/owner/repo/
// Resolves to the object's contents as text, or as a Buffer when options.encoding
// is null, after checking its size and sha256.
export const downloadLfsObject = async (lfsUrl, pointer, options = {}) => {
    const { oid, size } = pointer;
    const signal = options.signal ?? AbortSignal.timeout(options.timeout ?? 60000);
    const batchUrl = new URL('objects/batch', lfsUrl.endsWith('/') ? lfsUrl : `${lfsUrl}/`);
    const batchResponse = await fetch(batchUrl, {
        method: 'POST',
        headers: {
            ...options.headers,
            'Content-Type': 'application/json',
        },
        body: JSON.stringify({
            operation: 'download',
            objects: [{ oid, size }],
        }),
        signal,
    });
    if (!batchResponse.ok) {
        throw lfsError(`batch request failed: ${batchResponse.status} ${batchResponse.statusText}`, batchResponse.status);
    }
    const batch = await batchResponse.json();
    const object = batch.objects?.find(o => o.oid === oid);
    if (!object) {
        throw lfsError(`object ${oid} missing from batch response`);
    }
    if (object.error) {
        throw lfsError(`object ${oid}: ${object.error.message ?? 'unknown error'}`, object.error.code);
    }
    const download = object.actions?.download;
    if (!download?.href) {
        throw lfsError(`object ${oid} has no download action`);
    }
    const objectResponse = await fetch(download.href, {
        // some servers send header: null
        headers: download.header ?? undefined,
        signal,
    });
    if (!objectResponse.ok) {
        throw lfsError(`download of ${oid} failed: ${objectResponse.status} ${objectResponse.statusText}`, objectResponse.status);
    }
    const content = Buffer.from(await objectResponse.arrayBuffer());
    if (content.length !== size) {
        throw lfsError(`object ${oid} is ${content.length} bytes, expected ${size}`);
    }
    if (crypto.hash('sha256', content) !== oid) {
        throw lfsError(`object ${oid} failed its sha256 check`);
    }
    if (options.encoding === null) {
        return content;
    }
    return content.toString(options.encoding ?? 'utf8');
};

export default {
    parseLfsPointer,
    downloadLfsObject,
};
