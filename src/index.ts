import { serve } from '@hono/node-server';
import { createApp } from './app.js';
import { connect } from './db.js';

const uri = process.env.MONGODB_URI;
if (!uri) {
	console.error('MONGODB_URI is not set. Copy .env.example to .env and fill it in.');
	process.exit(1);
}

const { client, db } = await connect(uri, process.env.MONGODB_DB || 'arcade');
const app = createApp({ db, log: true, bcryptRounds: Number(process.env.BCRYPT_ROUNDS) || 12 });
const port = Number(process.env.PORT) || 3000;

const server = serve({ fetch: app.fetch, port }, (info) => {
	console.log(`arcade-api listening on http://localhost:${info.port}`);
});

const shutdown = () => {
	server.close();
	void client.close().then(() => process.exit(0));
};
process.on('SIGINT', shutdown);
process.on('SIGTERM', shutdown);
