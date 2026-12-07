import { serve, type ServerType } from '@hono/node-server';
import { createSeededRng, type ClientMessage, type RoomView, type ServerMessage } from '@shurandaa/arcade-core';
import { MongoClient, type Db } from 'mongodb';
import { MongoMemoryServer } from 'mongodb-memory-server';
import type { AddressInfo } from 'node:net';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { WebSocket } from 'ws';
import { createApp } from '../src/app.js';
import { ensureIndexes } from '../src/db.js';
import { mindGames } from '../src/mind/store.js';
import { createTicket } from '../src/mind/ticket.js';

const SECRET = 'test-secret';

let mongo: MongoMemoryServer;
let client: MongoClient;
let db: Db;
let server: ServerType;
let base: string;

beforeAll(async () => {
	mongo = await MongoMemoryServer.create();
	client = await MongoClient.connect(mongo.getUri());
	db = client.db('socket-test');
	await ensureIndexes(db);
	const { app, injectWebSocket } = createApp({
		db,
		bcryptRounds: 4,
		random: createSeededRng('socket tests'),
		ticketSecret: SECRET,
		levelPauseMs: 50
	});
	server = serve({ fetch: app.fetch, port: 0 });
	injectWebSocket(server);
	await new Promise((resolve) => server.once('listening', resolve));
	base = `localhost:${(server.address() as AddressInfo).port}`;
}, 120_000);

afterAll(async () => {
	server?.close();
	await client?.close();
	await mongo?.stop();
});

async function post<T>(path: string, token?: string, body?: unknown): Promise<{ status: number; data: T }> {
	const res = await fetch(`http://${base}${path}`, {
		method: 'POST',
		headers: { 'content-type': 'application/json', ...(token ? { authorization: `Bearer ${token}` } : {}) },
		body: JSON.stringify(body ?? {})
	});
	return { status: res.status, data: (await res.json()) as T };
}

let userCount = 0;
async function signUp(): Promise<string> {
	const email = `player${++userCount}@example.com`;
	const res = await post<{ token: string }>('/api/auth/signup', undefined, { email, password: 'password123' });
	return res.data.token;
}

/** A WebSocket client that remembers every message and can wait for the next matching one. */
class Player {
	ws: WebSocket;
	messages: ServerMessage[] = [];
	private waiters: (() => void)[] = [];

	constructor() {
		this.ws = new WebSocket(`ws://${base}/ws/mind`);
		this.ws.on('message', (data) => {
			this.messages.push(JSON.parse(data.toString()) as ServerMessage);
			const waiting = this.waiters;
			this.waiters = [];
			waiting.forEach((wake) => wake());
		});
	}

	opened() {
		return new Promise((resolve) => this.ws.once('open', resolve));
	}

	send(message: ClientMessage) {
		this.ws.send(JSON.stringify(message));
	}

	/** Resolves with the first message (old or new) that matches. */
	waitFor(test: (m: ServerMessage) => boolean): Promise<ServerMessage> {
		return new Promise((resolve) => {
			const check = () => {
				const found = this.messages.find(test);
				if (found) {
					this.messages = this.messages.slice(this.messages.indexOf(found) + 1);
					resolve(found);
				} else this.waiters.push(check);
			};
			check();
		});
	}

	async view(test: (v: RoomView) => boolean = () => true): Promise<RoomView> {
		const m = await this.waitFor((m) => m.type === 'room' && test(m.payload));
		return (m as Extract<ServerMessage, { type: 'room' }>).payload;
	}
}

async function connect(token: string, roomId: string): Promise<Player> {
	const { data } = await post<{ ticket: string }>('/api/mind/tickets', token);
	const player = new Player();
	await player.opened();
	player.send({ type: 'join', payload: { roomId, ticket: data.ticket } });
	return player;
}

describe('The Mind over WebSocket', () => {
	it('plays a whole game from join link to saved result', async () => {
		const [t1, t2] = [await signUp(), await signUp()];
		const created = await post<{ room: { id: string } }>('/api/mind/rooms', t1);
		expect(created.status).toBe(201);
		const roomId = created.data.room.id;
		expect((await post(`/api/mind/rooms/${roomId}/join`, t2)).status).toBe(200);

		const p1 = await connect(t1, roomId);
		const p2 = await connect(t2, roomId);
		await p1.view((v) => v.players.every((p) => p.connected));

		p1.send({ type: 'start', payload: {} });
		let v1 = await p1.view((v) => v.status === 'playing');
		let v2 = await p2.view((v) => v.status === 'playing');

		// Too late to join now: the link answers 409.
		const t3 = await signUp();
		expect((await post(`/api/mind/rooms/${roomId}/join`, t3)).status).toBe(409);

		// Play perfectly: whoever holds the lowest card plays it, until the game ends.
		while (v1.status !== 'finished') {
			if (v1.status === 'playing') {
				const mover = v2.hand.length === 0 || (v1.hand.length > 0 && v1.hand[0] < v2.hand[0]) ? p1 : p2;
				const card = (mover === p1 ? v1 : v2).hand[0];
				mover.send({ type: 'play', payload: { card } });
			}
			v1 = await p1.view();
			v2 = await p2.view((v) => v.game?.pile.length === v1.game?.pile.length && v.status === v1.status);
		}
		expect(v1.game?.result).toBe('won');

		await new Promise((resolve) => setTimeout(resolve, 100));
		const saved = await mindGames(db).findOne({ _id: roomId });
		expect(saved?.result).toBe('won');
		expect((await post(`/api/mind/rooms/${roomId}/join`, t3)).status).toBe(409);
	});

	it('refuses a forged or expired ticket', async () => {
		const token = await signUp();
		const roomId = (await post<{ room: { id: string } }>('/api/mind/rooms', token)).data.room.id;

		const forged = new Player();
		await forged.opened();
		forged.send({ type: 'join', payload: { roomId, ticket: 'someone.9999999999999.fake' } });
		const error = await forged.waitFor((m) => m.type === 'error');
		expect(error).toMatchObject({ type: 'error', payload: { code: 'bad-ticket' } });

		const expired = new Player();
		await expired.opened();
		const old = createTicket('someone', SECRET, Date.now() - 60_000);
		expired.send({ type: 'join', payload: { roomId, ticket: old } });
		expect(await expired.waitFor((m) => m.type === 'error')).toMatchObject({ payload: { code: 'bad-ticket' } });
	});

	it('rejects messages that are not part of the protocol', async () => {
		const player = new Player();
		await player.opened();
		player.ws.send('{"type":"win","payload":{}}');
		expect(await player.waitFor((m) => m.type === 'error')).toMatchObject({ payload: { code: 'bad-message' } });
		player.send({ type: 'start', payload: {} });
		expect(await player.waitFor((m) => m.type === 'error')).toMatchObject({ payload: { code: 'not-joined' } });
	});
});
