import express from 'express';
import dotenv from 'dotenv';
import pgPromise from 'pg-promise';
import { Command } from 'commander';
import { mkdir } from 'node:fs/promises';
import path from 'node:path';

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

try {
    await db.one('SELECT 1 AS connected');

    console.log('Database connected');

    app.listen(port, host, () => {
        console.log(`Server running at http://${host}:${port}`);
        console.log(`Photo directory: ${photoDir}`);
    });
} catch (error) {
    console.error('Database connection failed:', error.message);
    process.exit(1);
}
