import mysql from 'mysql2';

let pool;

let connectedCount = 0;
let acquiredConnections = 0;

let activeQueries = 0;

const createPool = () => {
    if (pool) {
        return;
    }
    pool = mysql.createPool({
        host     : process.env.DATABASE_HOST,
        user     : process.env.DB_USER,
        password : process.env.DB_PASS,
        database : process.env.DATABASE_NAME,
        waitForConnections: true,
        connectionLimit: 10,
        queueLimit: 0,
        ssl: {
            rejectUnauthorized: false // allow self-signed certs
        },
        timezone: 'Z', // database uses Zulu (utc) time
    });

    pool.on('acquire', function (connection) {
        //console.log('Connection %d acquired', connection.threadId);
        connectedCount++;
        acquiredConnections++;
        /*connection.timeout = setTimeout(() => {
            //console.log('Destroying %d', connection.threadId);
            connection.destroy();
            acquiredConnections--;
        }, 240000);*/
    });
    
    /*pool.on('connection', function (connection) {
        console.log('Connected', connection.threadId);
    });
    
    pool.on('enqueue', function () {
        console.log('Waiting for available connection slot');
    });*/
    
    pool.on('release', function (connection) {
        //clearTimeout(connection.timeout);
        //console.log('Connection %d released', connection.threadId);
        acquiredConnections--;
    });
};

const waitForConnections = () => {
    if (connectedCount >= 5) {
        return Promise.resolve();
    }
    return new Promise(resolve => {
        const connectedInterval = setInterval(() => {
            if (connectedCount >= 5) {
                clearInterval(connectedInterval);
                resolve();
            }
        }, 1000);
    });
};

const waitForQueries = () => {
    if (activeQueries === 0) {
        return;
    }
    return new Promise((resolve, reject) => {
        const checkInterval = setInterval(() => {
            if (activeQueries === 0) {
                clearInterval(checkInterval);
                resolve();
            }
        }, 500);
    });
};

const dbConnection = {
    end: async () => {
        if (!pool || pool._closed) {
            return Promise.resolve();
        }
        await waitForQueries();
        return new Promise((resolve, reject) => {
            pool.end(error => {
                if (error) {
                    reject(error);
                    return;
                }
                resolve();
            });
        });
    },
    query: async (sql, values, options = {}) => {
        if (!pool) {
            createPool();
        }
        activeQueries++;
        if (typeof values === 'object' && !Array.isArray(values)) {
            options = values;
            values = undefined;
        }
        let abortListener;
        return new Promise((resolve, reject) => {
            abortListener = () => {
                reject(new Error('Query aborted'));
            };
            options?.signal?.addEventListener('abort', abortListener, { once: true });
            try {
                pool.query({sql, values, timeout: options?.timeout}, (error, results) => {
                    if (error) {
                        return reject(error);
                    }
                    resolve(results);
                });
            } catch (error) {
                reject(error);
            }
        }).finally(() => {
            options.signal?.removeEventListener('abort', abortListener);
            activeQueries--;
        });
    },
    batchQuery: async (sql, values = [], batchCallback, options = {}) => {
        activeQueries++;
        try {
            const batchSize = dbConnection.maxQueryRows;
            let offset = 0;
            const results = [];
            const queryStart = new Date();
            if (values && !Array.isArray(values)) {
                batchCallback = values;
                values = [];
            }
            if (!options && typeof batchCallback !== 'function') {
                options = batchCallback;
                batchCallback = undefined;
            }
            let timeout = options.timeout;
            while (true) {
                const batchValues = [...values, offset, batchSize];
                let batchTimeout;
                if (timeout) {
                    batchTimeout = timeout - (new Date() - queryStart);
                    if (batchTimeout <= 0) {
                        throw new Error('Query inactivity timeout');
                    }
                }
                if (options.signal?.aborted) {
                    throw new Error('Query aborted');
                }
                const batchResults = await dbConnection.query(`${sql} LIMIT ?, ?`, batchValues, {timeout: batchTimeout, signal: options.signal});
                batchResults.forEach(r => results.push(r));
                if (batchCallback) {
                    batchCallback(batchResults, offset);
                }
                if (batchResults.length < batchSize) {
                    break;
                }
                offset += batchSize;
            }
            return results;
        } catch (error) {
            throw error;
        } finally {
            activeQueries--;
        }
    },
    // streams query results row by row to rowCallback without buffering the full result set
    streamQuery: async (sql, values, rowCallback, options = {}) => {
        if (!pool) {
            createPool();
        }
        if (typeof values === 'function') {
            options = rowCallback ?? {};
            rowCallback = values;
            values = [];
        }
        activeQueries++;
        let connection;
        let abortListener;
        try {
            connection = await pool.promise().getConnection().then(c => c.connection);
            let rowCount = 0;
            await new Promise((resolve, reject) => {
                const stream = connection.query({sql, values, timeout: options.timeout}).stream({highWaterMark: 1000});
                abortListener = () => {
                    stream.destroy();
                    connection.destroy();
                    connection = undefined;
                    reject(new Error('Query aborted'));
                };
                if (options.signal?.aborted) {
                    return abortListener();
                }
                options.signal?.addEventListener('abort', abortListener, { once: true });
                stream.on('data', row => {
                    rowCount++;
                    try {
                        rowCallback(row);
                    } catch (error) {
                        stream.destroy(error);
                    }
                });
                stream.on('error', reject);
                stream.on('end', resolve);
            });
            return rowCount;
        } finally {
            options.signal?.removeEventListener('abort', abortListener);
            connection?.release();
            activeQueries--;
        }
    },
    maxQueryRows: 1000000,
    connectionsInUse: () => {
        return acquiredConnections;
    },
};

export const { maxQueryRows, connectionsInUse, query, batchQuery, streamQuery, end } = dbConnection;

export default dbConnection;
