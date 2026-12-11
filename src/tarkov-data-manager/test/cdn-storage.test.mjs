import assert from 'node:assert/strict';
import test from 'node:test';

import { getCdnStorage } from '../modules/cdn-storage.mjs';

const aws = { AWS_ACCESS_KEY_ID: 'test', AWS_SECRET_ACCESS_KEY: 'test', S3_BUCKET: 'assets.tarkov.dev' };
const r2 = { CDN_STORAGE_BACKEND: 'r2', R2_ACCESS_KEY_ID: 'test', R2_SECRET_ACCESS_KEY: 'test' };

test('S3 stays the default and R2 works without AWS credentials', () => {
    const s3 = getCdnStorage(aws);
    assert.equal(s3.useR2, false);
    assert.equal(s3.hasCredentials, true);
    assert.equal(s3.images.name, 'assets.tarkov.dev');
    assert.equal(s3.playerProfiles.name, 'players.tarkov.dev');

    const storage = getCdnStorage(r2);
    assert.equal(storage.useR2, true);
    assert.equal(storage.hasCredentials, true);
    assert.equal(storage.images.name, 'tarkov-assets-datasync-test');
    assert.equal(storage.playerProfiles.name, 'tarkov-players');
});

test('only credentials for the selected backend count', () => {
    assert.equal(getCdnStorage({ ...aws, CDN_STORAGE_BACKEND: 'r2' }).hasCredentials, false);
    assert.equal(getCdnStorage({ ...r2, CDN_STORAGE_BACKEND: 's3' }).hasCredentials, false);
    assert.equal(getCdnStorage({ ...r2, R2_SECRET_ACCESS_KEY: '' }).hasCredentials, false);
    assert.throws(() => getCdnStorage({ CDN_STORAGE_BACKEND: 'typo' }), /CDN_STORAGE_BACKEND/);
});

test('public links and preset keys stay the same across backends', () => {
    for (const env of [aws, r2]) {
        const { images, playerProfiles } = getCdnStorage(env);
        assert.equal(images.url('item.webp'), 'https://assets.tarkov.dev/item.webp');
        assert.equal(playerProfiles.url('profile/index.json'), 'https://players.tarkov.dev/profile/index.json');
        assert.equal(images.keyFromUrl('https://assets.tarkov.dev/item.webp'), 'item.webp');
        assert.equal(images.keyFromUrl('https://assets.tarkov.dev/item.webp?v=2'), 'item.webp');
        assert.equal(images.keyFromUrl('https://other.example/item.webp'), null);
        assert.equal(images.keyFromUrl(undefined), null);
    }
});
