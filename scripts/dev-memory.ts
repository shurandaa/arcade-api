/**
 * Runs the API against a throwaway in-memory MongoDB, for trying the app
 * locally without a database. Data is lost when the process stops.
 *
 *   npm run dev:memory
 */
import { serve } from '@hono/node-server';
import { MongoMemoryServer } from 'mongodb-memory-server';
import { createApp } from '../src/app.js';
import { connect } from '../src/db.js';

const mongo = await MongoMemoryServer.create();
const { db } = await connect(mongo.getUri(), 'arcade');
const port = Number(process.env.PORT) || 3000;
const { app, injectWebSocket } = createApp({ db, log: true, bcryptRounds: 10, ticketSecret: process.env.TICKET_SECRET });
const server = serve({ fetch: app.fetch, port }, (info) => {
	console.log(`arcade-api (in-memory MongoDB) listening on http://localhost:${info.port}`);
});
injectWebSocket(server);
