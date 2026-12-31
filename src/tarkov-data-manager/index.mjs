import path from 'node:path';
import crypto from 'node:crypto';

import express from 'express';
import session from 'cookie-session';

import './modules/configure-env.mjs';
import jobs from './jobs/index.mjs';
import dbConnection from './modules/db-connection.mjs';
import scannerHttpApi from './modules/scanner-http-api.mjs';
import webhookApi from './modules/webhook-api.mjs';
import publicApi from './modules/public-api.mjs';
import homeRouter from './routes/home.mjs';
import webhooksRouter from './routes/webhooks.mjs';
import wipesRouter from './routes/wipes.mjs';
import presetsRouter from './routes/presets.mjs';
import cronsRouter from './routes/crons.mjs';
import jsonRouter from './routes/json.mjs';
import s3BucketRouter from './routes/s3-bucket.mjs';
import scannersRouter from './routes/scanners.mjs';
import itemsRouter from './routes/items.mjs';
import seasonRouter from './routes/season.mjs';
import bossesRouter from './routes/bosses.mjs';

const app = express();
const port = process.env.PORT || 4000;

const viewsDir = path.join(import.meta.dirname, 'views');
app.set('view engine', 'ejs');
app.set('views', viewsDir);

// the request path without any query string; used to highlight the active nav item
const getCurrentPath = (req) => req.originalUrl.split('?')[0];

function maybe(fn) {
    return function(req, res, next) {
        if (req.path === '/auth' && req.method === 'POST') {
            next();

            return true;
        }

        if(req.path.substring(0, 6) === '/data/'){
            next();

            return true;
        }

        if (req.path.startsWith('/api/scanner')) {
            next();

            return true;
        }

        if (req.path.startsWith('/api/webhooks')) {
            next();

            return true;
        }

        if (req.path.startsWith('/api/queue')) {
            next();

            return true;
        }

        if (req.path.startsWith('/api/goons')) {
            next();

            return true;
        }

        fn(req, res, next);
    }
};

const users = {
    "admin": process.env.AUTH_PASSWORD
};

const SESSION_VERSION = '3';

// cookie-session takes its cookie options at the top level (not nested under `cookie` like express-session)
const sess = {
    secret: process.env.AUTH_SECRET,
    httpOnly: true,
    sameSite: 'strict',
    maxAge: 1000 * 60 * 60 * 24 * 14, // 14 days
    // in production, refuse to send the session cookie over plain http
    secure: app.get('env') === 'production',
};

// needed so req.protocol reflects the proxy's X-Forwarded-Proto (required for secure cookies)
app.set('trust proxy', true);

const LOGIN_MAX_FAILURES = 5;
const LOGIN_WINDOW_MS = 1000 * 60 * 15;
const loginFailures = new Map();

const getLoginClientKey = (req) => {
    return req.headers['cf-connecting-ip'] || req.ip;
};

const isLoginRateLimited = (key) => {
    const entry = loginFailures.get(key);
    if (!entry) {
        return false;
    }
    if (Date.now() - entry.first > LOGIN_WINDOW_MS) {
        loginFailures.delete(key);
        return false;
    }
    return entry.count >= LOGIN_MAX_FAILURES;
};

const recordLoginFailure = (key) => {
    const entry = loginFailures.get(key);
    if (!entry || Date.now() - entry.first > LOGIN_WINDOW_MS) {
        loginFailures.set(key, {count: 1, first: Date.now()});
        return;
    }
    entry.count++;
};

setInterval(() => {
    const now = Date.now();
    for (const [key, entry] of loginFailures) {
        if (now - entry.first > LOGIN_WINDOW_MS) {
            loginFailures.delete(key);
        }
    }
}, LOGIN_WINDOW_MS).unref();

const passwordsMatch = (expected, provided) => {
    if (typeof expected !== 'string' || typeof provided !== 'string' || !expected) {
        return false;
    }
    // hash to equal-length buffers so timingSafeEqual doesn't leak length
    const a = crypto.createHash('sha256').update(expected).digest();
    const b = crypto.createHash('sha256').update(provided).digest();
    return crypto.timingSafeEqual(a, b);
};

app.use(express.static('public'));
// everything past static files is session-dependent; keep it out of shared caches (e.g. Cloudflare)
app.use((req, res, next) => {
    res.set('Cache-Control', 'private, no-store');
    next();
});
app.use(session(sess));
app.use(express.json({limit: '100mb'}), express.raw({type: 'image/*', limit: '50mb'}));
app.use(express.urlencoded({extended: true}));
app.use((req, res, next) => {
    res.locals.currentPath = getCurrentPath(req);
    next();
});
app.use(maybe((req, res, next) => {
    if (req.session.loggedin && req.session.sessionversion === SESSION_VERSION) {
        next();
    } else {
        res.render('login');
    }
}));

function capitalizeFirstLetter(string) {
    return string.charAt(0).toUpperCase() + string.slice(1);
}

app.post('/auth', async (req, res) => {
    const response = {success: false, message: 'Invalid username/password.'};
    const clientKey = getLoginClientKey(req);
    if (isLoginRateLimited(clientKey)) {
        response.message = 'Too many failed login attempts. Try again later.';
        return res.status(429).send(response);
    }
    let username = req.body.username;
    let password = req.body.password;
    if (username && password) {
        if (Object.hasOwn(users, username) && passwordsMatch(users[username], password)) {
            loginFailures.delete(clientKey);
            req.session.loggedin = true;
            req.session.username = username;
            req.session.sessionversion = SESSION_VERSION;
            response.success = true;
            response.message = 'Login successful!';
        }
    }
    if (!response.success) {
        recordLoginFailure(clientKey);
    }
    res.send(response);
});

app.get('/logout', (req, res) => {
    req.session = null;
    res.redirect('/');
});

app.use('/', homeRouter);

app.use('/items', itemsRouter);

app.use('/scanners', scannersRouter);

app.use('/webhooks', webhooksRouter);

app.use('/crons', cronsRouter);

app.use('/json', jsonRouter);

app.use('/s3-bucket', s3BucketRouter);

app.use('/wipes', wipesRouter);

app.use('/presets', presetsRouter);

app.use('/season', seasonRouter);

app.use('/bosses', bossesRouter);

/*app.all('/api/scanner/:resource', async (req, res) => {
    scannerHttpApi.request(req, res, req.params.resource);
});*/

app.post('/api/webhooks/:hooksource/:webhookid/:webhookkey', async (req, res) => {
    webhookApi.handle(req, res, req.params.hooksource, req.params.webhookid+'/'+req.params.webhookkey);
});

app.post('/api/queue', async (req, res) => {
    publicApi.queue(req, res);
});

app.post('/api/goons', async (req, res) => {
    publicApi.goons(req, res);
});

const server = app.listen(port, () => {
    console.log(`Tarkov Data Manager listening at http://localhost:${port}`)
});

(async () => {
    jobs.start();

    const triggerShutdown = async () => {
        try {
            await new Promise(resolve => {
                server.close(error => {
                    if (error) {
                        console.log('error closing HTTP server');
                        console.log(error);
                    }
                    resolve();
                });
            });
            await jobs.stop().catch(error => {
                console.log('error stopping scheduled jobs');
                console.log(error);
            });
            await dbConnection.end().catch(error => {
                console.log('error closing database connection pool');
                console.log(error);
            });
        } catch (error) {
            console.log(error);
        }
        console.log('Shutdown complete');
        process.exit();
    };
    //gracefully shutdown on Ctrl+C
    process.on( 'SIGINT', triggerShutdown);
    //gracefully shutdown on Ctrl+Break
    process.on( 'SIGBREAK', triggerShutdown);
    //try to gracefully shutdown on terminal closed
    process.on( 'SIGHUP', triggerShutdown);
})();
