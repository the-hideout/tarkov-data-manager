function bucket(name, domain) {
    const prefix = `https://${domain}/`;
    return {
        name,
        domain,
        url: key => prefix + key,
        keyFromUrl: url => typeof url === 'string' && url.startsWith(prefix) ? url.slice(prefix.length).split(/[?#]/, 1)[0] : null,
    };
}

export function getCdnStorage(env) {
    const backend = env.CDN_STORAGE_BACKEND ?? 's3';
    if (backend !== 's3' && backend !== 'r2') {
        throw new Error('CDN_STORAGE_BACKEND must be s3 or r2');
    }

    const useR2 = backend === 'r2';
    const hasCredentials = useR2
        ? Boolean(env.R2_ACCESS_KEY_ID && env.R2_SECRET_ACCESS_KEY)
        : Boolean(env.AWS_ACCESS_KEY_ID && env.AWS_SECRET_ACCESS_KEY);

    return {
        useR2,
        hasCredentials,
        images: bucket(useR2 ? 'tarkov-assets-datasync-test' : env.S3_BUCKET, 'assets.tarkov.dev'),
        playerProfiles: bucket(useR2 ? 'tarkov-players' : 'players.tarkov.dev', 'players.tarkov.dev'),
    };
}
