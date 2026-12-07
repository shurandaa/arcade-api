import { createNodeWebSocket } from '@hono/node-ws';
import type { Rng } from '@shurandaa/arcade-core';
import type { Hono } from 'hono';
import type { Db } from 'mongodb';
import type { AppEnv } from '../types.js';
import { RoomList } from './rooms.js';
import { mindRoutes } from './routes.js';
import { mindSocketEvents, startHeartbeat } from './socket.js';
import { saveFinishedGame } from './store.js';

export interface MindOptions {
	db: Db;
	random: Rng;
	ticketSecret: string;
	dropAfterMs: number;
	levelPauseMs: number;
}

/**
 * Adds The Mind to the app:
 *   /api/mind/...  HTTP routes for rooms and tickets (routes.ts)
 *   /ws/mind       the WebSocket (socket.ts)
 *
 * Returns `injectWebSocket`, which index.ts calls with the running Node
 * server so it can accept WebSocket upgrades.
 */
export function addMind(app: Hono<AppEnv>, { db, random, ticketSecret, dropAfterMs, levelPauseMs }: MindOptions) {
	const rooms = new RoomList({
		random,
		dropAfterMs,
		levelPauseMs,
		onFinish: (room) => void saveFinishedGame(db, room)
	});
	const { upgradeWebSocket, injectWebSocket, wss } = createNodeWebSocket({ app });

	app.route('/api/mind', mindRoutes({ db, rooms, ticketSecret }));
	app.get(
		'/ws/mind',
		upgradeWebSocket(() => mindSocketEvents(rooms, ticketSecret))
	);
	startHeartbeat(wss);

	return { rooms, injectWebSocket };
}
