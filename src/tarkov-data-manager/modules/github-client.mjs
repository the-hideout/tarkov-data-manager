import ApiClient from './api-client.mjs';
import discordWebhook from './webhook.mjs';
import { parseLfsPointer, downloadLfsObject } from './git-lfs.mjs';

// Fetches files and API data from one GitHub repo, with ApiClient's caching.
//
// options:
//   repo         'owner/name' (required)
//   branches     branch names to try, in order of preference (default ['main'])
//   lfsUrl       the repo's Git LFS endpoint; when set, LFS pointer files are
//                replaced with the objects they point to
//   cacheFolder  as for ApiClient
//   alert        called with {title, message} when a preferred branch is missing
//                (default: Discord webhook alert)
//   apiUrl, rawUrl  override the GitHub hosts (for tests)
//
// Raw files come from raw.githubusercontent.com, not github.com/<repo>/raw/:
// for LFS-tracked files the latter redirects to GitHub's own LFS storage,
// which 404s for repos whose LFS objects live on another server (lfsUrl).
class GithubClient extends ApiClient {
    constructor(options = {}) {
        super(options);
        this.repo = options.repo;
        if (!this.repo) {
            throw new Error('repo parameter missing');
        }
        this.branches = options.branches ?? ['main'];
        this.lfsUrl = options.lfsUrl;
        this.apiUrl = (options.apiUrl ?? 'https://api.github.com').replace(/\/+$/, '');
        this.rawUrl = (options.rawUrl ?? 'https://raw.githubusercontent.com').replace(/\/+$/, '');
        this.alert = options.alert ?? (message => discordWebhook.alert(message));
        this.headers = { ...this.headers };
        if (process.env.GH_API_TOKEN) {
            this.headers['Authorization'] = `Bearer ${process.env.GH_API_TOKEN}`;
        }
        this.branch = undefined;
        this.branchPromise = undefined;
    }

    // A file from the repo, parsed as JSON. pathname is relative to the repo root.
    getFile(pathname, options = {}) {
        return this.get({ ...options, pathname });
    }

    // A GitHub API response for this repo, e.g. getApi('/commits').
    getApi(pathname, options = {}) {
        return this.get({ ...options, pathname, api: true });
    }

    // The GitHub API listing of a folder in the repo, on the resolved branch.
    getFolderContents(pathname, options = {}) {
        return this.getApi(`/contents/${trimSlashes(pathname)}`, options);
    }

    // The first branch in this.branches that exists in the repo.
    // Alerts for each preferred branch that is missing.
    async getBranch(options = {}) {
        if (this.branch && !options.refresh) {
            return this.branch;
        }
        if (this.branchPromise) {
            return this.branchPromise;
        }
        this.branchPromise = (async () => {
            for (const branch of this.branches) {
                if (await this.branchExists(branch)) {
                    this.branch = branch;
                    console.log(`${this.repo} branch`, branch);
                    return branch;
                }
                await this.alert({ title: `${this.repo} repo branch not found`, message: branch });
            }
            throw new Error(`Could not find a valid ${this.repo} repo branch`);
        })().finally(() => {
            this.branchPromise = undefined;
        });
        return this.branchPromise;
    }

    async branchExists(branch) {
        const url = this.buildUrl({
            api: true,
            skipBranch: true,
            pathname: `/branches/${encodeURIComponent(branch)}`,
        });
        try {
            await this.request({ api: true }, url);
            return true;
        } catch (error) {
            if (error.code === 404) {
                return false;
            }
            throw error;
        }
    }

    // A file from the repo as a Buffer, uncached. LFS pointers are resolved
    // when lfsUrl is set. Rejects with error.code set to the HTTP status.
    getBinary(pathname, options = {}) {
        return this.withBranchRetry(options, async () => {
            await this.getBranch();
            const response = await fetch(this.buildUrl({ pathname }), {
                headers: this.headers,
                signal: options.signal ?? AbortSignal.timeout(options.timeout ?? 60000),
            });
            if (!response.ok) {
                const error = new Error(`${response.status} ${response.statusText}`);
                error.code = response.status;
                throw error;
            }
            const content = Buffer.from(await response.arrayBuffer());
            const pointer = this.lfsUrl && content.length <= 1024 && parseLfsPointer(content.toString('utf8'));
            if (pointer) {
                return downloadLfsObject(this.lfsUrl, pointer, { signal: options.signal, encoding: null });
            }
            return content;
        });
    }

    get(options = {}) {
        return this.withBranchRetry(options, opts => super.get(opts));
    }

    // Runs run(options). If it fails with a 404, the branch may have been
    // deleted or replaced: pick the branch again and, if it changed, run once more.
    // Pass branchRetry: false for files that are expected to be missing
    // sometimes, to save the extra API call.
    async withBranchRetry(options, run) {
        try {
            return await run(options);
        } catch (error) {
            if (error.code !== 404 || options.skipBranch || options.branchRetry === false || options.branchRetried) {
                throw error;
            }
            const oldBranch = this.branch;
            const newBranch = await this.getBranch({ refresh: true });
            if (newBranch === oldBranch) {
                throw error;
            }
            return run({ ...options, attempt: 0, branchRetried: true });
        }
    }

    async prepareRequest(options) {
        if (!options.skipBranch) {
            await this.getBranch();
        }
    }

    buildUrl(options = {}) {
        const pathname = trimSlashes(options.pathname ?? '');
        let urlString;
        if (options.api) {
            urlString = `${this.apiUrl}/repos/${this.repo}`;
        } else {
            // the branch is only unresolved when naming a cache file, which ignores it
            urlString = `${this.rawUrl}/${this.repo}/refs/heads/${this.branch ?? '{branch}'}`;
        }
        if (pathname) {
            urlString += `/${pathname}`;
        }
        const url = new URL(urlString);
        for (const pName in options.searchParams ?? {}) {
            url.searchParams.set(pName, options.searchParams[pName]);
        }
        if (options.api && !options.skipBranch && this.branch && !url.searchParams.has('ref')) {
            url.searchParams.set('ref', this.branch);
        }
        return url;
    }

    // The whole repo path, so files with the same name in different
    // folders (e.g. traders/<id>/assort.json) don't share a cache file.
    getCachedName(options = {}) {
        let name = trimSlashes(options.pathname ?? '').replaceAll('/', '_');
        if (options.api) {
            name = `api_${name}`;
        }
        if (!name.endsWith('.json')) {
            name += '.json';
        }
        return name
            .replace(/[\x00-\x1F\x7F]/g, '')
            .replace(/[<>:"\\|?*]/g, '_');
    }

    async parseResponse(response, options) {
        if (options.api) {
            return super.parseResponse(response, options);
        }
        // raw files are served as text/plain
        let text = await response.text();
        const pointer = this.lfsUrl && parseLfsPointer(text);
        if (pointer) {
            text = await downloadLfsObject(this.lfsUrl, pointer, { signal: options.signal });
        }
        return {
            data: JSON.parse(text),
            etag: response.headers.get('etag'),
        };
    }
}

const trimSlashes = (value) => value.replace(/^\/+|\/+$/g, '');

export default GithubClient;
