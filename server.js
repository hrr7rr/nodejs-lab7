import express from 'express';
import dotenv from 'dotenv';
import pgPromise from 'pg-promise';
import { Command } from 'commander';
import multer from 'multer';
import { randomUUID } from 'node:crypto';
import {
    mkdir,
    writeFile,
    unlink,
    readFile
} from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { fileTypeFromBuffer } from 'file-type';
import swaggerUi from 'swagger-ui-express';
import YAML from 'yaml';

dotenv.config();

const program = new Command();

program
    .requiredOption('--host <host>', 'Server address')
    .requiredOption('--port <port>', 'Server port')
    .requiredOption('--dir <directory>', 'Photo directory');

program.parse(process.argv);

const options = program.opts();

const host = options.host;
const port = Number(options.port);
const photoDir = path.resolve(options.dir);

if (!Number.isInteger(port) || port < 1 || port > 65535) {
    console.error('Invalid server port');
    process.exit(1);
}

await mkdir(photoDir, { recursive: true });

const pgp = pgPromise();
const db = pgp(process.env.DATABASE_URL);

const app = express();

const __dirname = path.dirname(
    fileURLToPath(import.meta.url)
);

const jsonParser = express.json({
    limit: '100kb'
});

const formParser = express.urlencoded({
    extended: false,
    limit: '100kb'
});

const upload = multer({
    storage: multer.memoryStorage(),
    limits: {
        fileSize: 5 * 1024 * 1024,
        fields: 10,
        files: 1
    }
});

// Допоміжні функції
function httpError(status, message) {
    const error = new Error(message);
    error.status = status;
    return error;
}

function requireType(type) {
    return (req, res, next) => {
        const contentType = req.get('Content-Type')
            ?.split(';')[0].trim().toLowerCase();

        if (contentType !== type) {
            return next(
                httpError(415, `Expected ${type}`)
            );
        }

        next();
    };
}

function validateId(value) {
    const id = Number(value);

    if (
        !/^[1-9]\d*$/.test(String(value)) ||
        !Number.isInteger(id) ||
        id > 2147483647
    ) {
        throw httpError(400, 'Invalid item ID');
    }

    return id;
}

function validateName(value) {
    if (
        typeof value !== 'string' ||
        value.trim().length === 0 ||
        value.trim().length > 255
    ) {
        throw httpError(400, 'Invalid inventory name');
    }

    return value.trim();
}

function validateDescription(value) {
    if (typeof value !== 'string') {
        throw httpError(400, 'Invalid description');
    }

    return value;
}

function formatItem(item) {
    return {
        id: item.id,
        inventory_name: item.inventory_name,
        description: item.description,
        photo_url: item.photo_filename
            ? `/api/items/${item.id}/photo`
            : null
    };
}

async function getItem(id) {
    const item = await db.oneOrNone(
        'SELECT * FROM items WHERE id = $1',
        [id]
    );

    if (!item) {
        throw httpError(404, 'Item not found');
    }

    return item;
}

async function savePhoto(file) {
    let type;

    try {
        type = await fileTypeFromBuffer(file.buffer);
    } catch {
        throw httpError(415, 'Invalid image file');
    }

    const allowed = [
        'image/jpeg',
        'image/png',
        'image/webp'
    ];

    if (!type || !allowed.includes(type.mime)) {
        throw httpError(415, 'Unsupported image format');
    }

    const filename = `${randomUUID()}.${type.ext}`;

    await writeFile(
        path.join(photoDir, filename),
        file.buffer,
        { flag: 'wx' }
    );

    return filename;
}

async function removePhoto(filename) {
    if (!filename) {
        return;
    }

    try {
        await unlink(path.join(photoDir, filename));
    } catch (error) {
        if (error.code !== 'ENOENT') {
            throw error;
        }
    }
}

function methodNotAllowed(methods) {
    return (req, res) => {
        res.set('Allow', methods);

        res.status(405).json({
            error: 'Method not allowed'
        });
    };
}

// Маршрути API
// Реєстрація нової речі POST /register
app.post(
    '/register',
    requireType('multipart/form-data'),
    upload.single('photo'),
    async (req, res) => {
        const body = req.body ?? {};

        const inventory_name = validateName(
            body.inventory_name
        );

        const description = validateDescription(
            body.description ?? ''
        );

        let filename = null;

        if (req.file) {
            filename = await savePhoto(req.file);
        }

        let item;

        try {
            item = await db.one(
                `INSERT INTO items
                    (inventory_name, description, photo_filename)
                 VALUES ($1, $2, $3)
                 RETURNING *`,
                [inventory_name, description, filename]
            );
        } catch (error) {
            await removePhoto(filename);
            throw error;
        }

        res
            .status(201)
            .location(`/api/items/${item.id}`)
            .json(formatItem(item));
    }
);

//Отримання переліку речей GET /api/items
app.get('/api/items', async (req, res) => {
    const items = await db.any(
        'SELECT * FROM items ORDER BY id'
    );

    res.json(items.map(formatItem));
});

// Отримання однієї речі GET /api/items/
app.get('/api/items/:id', async (req, res) => {
    const id = validateId(req.params.id);

    const item = await getItem(id);

    res.json(formatItem(item));
});

// Зміна назви та опису PATCH
app.patch(
    '/api/items/:id',
    requireType('application/json'),
    jsonParser,
    async (req, res) => {
        const id = validateId(req.params.id);

        const body = req.body;

        if (
            !body ||
            typeof body !== 'object' ||
            Array.isArray(body)
        ) {
            throw httpError(400, 'Invalid request body');
        }

        const keys = Object.keys(body);

        if (
            keys.length === 0 ||
            keys.some(
                key => ![
                    'inventory_name',
                    'description'
                ].includes(key)
            )
        ) {
            throw httpError(400, 'Invalid update fields');
        }

        const inventory_name = Object.hasOwn(
            body, 'inventory_name'
        )
            ? validateName(body.inventory_name)
            : null;

        const description = Object.hasOwn(
            body, 'description'
        )
            ? validateDescription(body.description)
            : null;

        const item = await db.oneOrNone(
            `UPDATE items
             SET inventory_name = COALESCE($1, inventory_name),
                 description = COALESCE($2, description)
             WHERE id = $3
             RETURNING *`,
            [inventory_name, description, id]
        );

        if (!item) {
            throw httpError(404, 'Item not found');
        }

        res.json(formatItem(item));
    }
);

// Отримання фотографії GET /api/items//photo
app.get('/api/items/:id/photo', async (req, res, next) => {
    const id = validateId(req.params.id);

    const item = await getItem(id);

    if (!item.photo_filename) {
        throw httpError(404, 'Photo not found');
    }

    res.sendFile(
        item.photo_filename,
        {
            root: photoDir,
            cacheControl: false,
            lastModified: false,
            acceptRanges: false
        },
        error => {
            if (error) {
                next(
                    httpError(500, 'Cannot read photo')
                );
            }
        }
    );
});

// Заміна фотографії PUT
app.put(
    '/api/items/:id/photo',
    requireType('multipart/form-data'),
    upload.single('photo'),
    async (req, res) => {
        const id = validateId(req.params.id);

        if (!req.file) {
            throw httpError(400, 'Photo is required');
        }

        const filename = await savePhoto(req.file);

        let oldFilename;

        try {
            oldFilename = await db.tx(async t => {
                const item = await t.oneOrNone(
                    'SELECT * FROM items WHERE id = $1 FOR UPDATE',
                    [id]
                );

                if (!item) {
                    throw httpError(404, 'Item not found');
                }

                await t.none(
                    `UPDATE items
                     SET photo_filename = $1
                     WHERE id = $2`,
                    [filename, id]
                );

                return item.photo_filename;
            });
        } catch (error) {
            await removePhoto(filename);
            throw error;
        }

        await removePhoto(oldFilename);

        res.status(204).end();
    }
);

// Видалення речі DELETE
app.delete('/api/items/:id', async (req, res) => {
    const id = validateId(req.params.id);

    const item = await db.oneOrNone(
        `DELETE FROM items
         WHERE id = $1
         RETURNING *`,
        [id]
    );

    if (!item) {
        throw httpError(404, 'Item not found');
    }

    await removePhoto(item.photo_filename);

    res.status(204).end();
});

// HTML-форми
// отримання форми реєстрації RegisterForm.html
app.get('/register', (req, res, next) => {
    res.sendFile(
        path.join(__dirname, 'public', 'RegisterForm.html'),
        error => {
            if (error) {
                next(
                    httpError(500, 'Cannot load registration form')
                );
            }
        }
    );
});

// форма пошуку SearchForm.html
app.get('/search', (req, res, next) => {
    res.sendFile(
        path.join(__dirname, 'public', 'SearchForm.html'),
        error => {
            if (error) {
                next(
                    httpError(500, 'Cannot load search form')
                );
            }
        }
    );
});

app.post(
    '/search',
    requireType('application/x-www-form-urlencoded'),
    formParser,
    async (req, res) => {
        const body = req.body ?? {};

        const id = validateId(body.id);

        if (
            Object.hasOwn(body, 'includePhoto') &&
            body.includePhoto !== 'on'
        ) {
            throw httpError(400, 'Invalid includePhoto value');
        }

        const item = await getItem(id);

        const result = formatItem(item);

        if (body.includePhoto !== 'on') {
            delete result.photo_url;
        }

        res.json(result);
    }
);


// Swagger UI
const swaggerDocument = YAML.parse(
    await readFile(
        path.join(__dirname, 'openapi.yaml'),
        'utf8'
    )
);

app.all('/docs/', (req, res, next) => {
    if (!['GET', 'HEAD'].includes(req.method)) {
        return methodNotAllowed('GET, HEAD')(req, res);
    }

    next();
});

app.use(
    '/docs',
    swaggerUi.serve,
    swaggerUi.setup(swaggerDocument)
);

// Обробка непідтримуваних методів
app.all(
    '/register',
    methodNotAllowed('GET, HEAD, POST')
);

app.all(
    '/search',
    methodNotAllowed('GET, HEAD, POST')
);

app.all(
    '/api/items',
    methodNotAllowed('GET, HEAD')
);

app.all(
    '/api/items/:id',
    methodNotAllowed('GET, HEAD, PATCH, DELETE')
);

app.all(
    '/api/items/:id/photo',
    methodNotAllowed('GET, HEAD, PUT')
);

// Обробка помилок
app.use((req, res) => {
    res.status(404).json({
        error: 'Route not found'
    });
});

app.use((error, req, res, next) => {
    if (res.headersSent) {
        return next(error);
    }

    let status = error.status || 500;

    if (error instanceof multer.MulterError) {
        status = error.code === 'LIMIT_FILE_SIZE' ||
                 error.code === 'LIMIT_FIELD_VALUE'
            ? 413
            : 400;
    }

    if (
        !Number.isInteger(status) ||
        status < 400 ||
        status > 599
    ) {
        status = 500;
    }

    if (status === 500) {
        console.error(error);
    }

    res.status(status).json({
        error: status === 500
            ? 'Internal server error'
            : error.message
    });
});

// Запуск сервера

try {
    await db.one('SELECT 1 AS connected');

    console.log('Inventory database connected');

    app.listen(port, host, () => {
        console.log(`Server running at http://${host}:${port}`);
        console.log(`Photo directory: ${photoDir}`);
    });

} catch (error) {
    console.error('Database connection failed:', error.message);
    process.exit(1);
}
