import { createSeededRng, shipCells, type BattleshipBoard } from '@shurandaa/arcade-core';
import { MongoClient, ObjectId, type Db } from 'mongodb';
import { MongoMemoryServer } from 'mongodb-memory-server';
import sharp from 'sharp';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { createApp } from '../src/app.js';
import { ensureIndexes, games } from '../src/db.js';

type JsonResponse = Omit<Response, 'json'> & { json(): Promise<any> };

let mongo: MongoMemoryServer;
let client: MongoClient;
let db: Db;
let app: ReturnType<typeof createApp>['app'];

beforeAll(async () => {
	mongo = await MongoMemoryServer.create();
	client = await MongoClient.connect(mongo.getUri());
	db = client.db('test');
}, 120_000);

afterAll(async () => {
	await client?.close();
	await mongo?.stop();
});

beforeEach(async () => {
	await db.dropDatabase();
	await ensureIndexes(db);
	app = createApp({ db, bcryptRounds: 4, random: createSeededRng('tests') }).app;
});

const request = (method: string, path: string, { token, body }: { token?: string; body?: unknown } = {}) =>
	app.request(path, {
		method,
		headers: {
			...(body !== undefined ? { 'content-type': 'application/json' } : {}),
			...(token ? { authorization: `Bearer ${token}` } : {})
		},
		body: body === undefined ? undefined : JSON.stringify(body)
	}) as Promise<JsonResponse>;

async function signup(email: string, displayName?: string) {
	const res = await request('POST', '/api/auth/signup', { body: { email, password: 'correct horse', displayName } });
	expect(res.status).toBe(201);
	return (await res.json()) as { token: string; user: { id: string } };
}

async function startGame() {
	const alice = await signup('alice@example.com', 'Alice');
	const bob = await signup('bob@example.com', 'Bob');
	const created = await request('POST', '/api/games', { token: alice.token, body: {} });
	expect(created.status).toBe(201);
	const { game } = await created.json();
	const joined = await request('POST', `/api/games/${game.id}/players`, { token: bob.token, body: {} });
	expect(joined.status).toBe(201);
	return { alice, bob, id: game.id as string };
}

const boardOf = async (id: string, seat: 0 | 1) => (await games(db).findOne({ _id: new ObjectId(id) }))!.players[seat].board;

describe('auth', () => {
	it('signs up, reads /me, logs out, and rejects the old token', async () => {
		const { token, user } = await signup('Ada@Example.com ');
		const me = await request('GET', '/api/auth/me', { token });
		expect(me.status).toBe(200);
		const body = await me.json();
		expect(body.user).toMatchObject({ id: user.id, email: 'ada@example.com', displayName: 'ada' });
		expect(JSON.stringify(body)).not.toContain('password');

		expect((await request('POST', '/api/auth/logout', { token })).status).toBe(200);
		expect((await request('GET', '/api/auth/me', { token })).status).toBe(401);
		expect((await request('POST', '/api/auth/logout', { token })).status).toBe(401);
	});

	it('stores a bcrypt hash, never the password', async () => {
		await signup('hash@example.com');
		const stored = await db.collection('users').findOne({ email: 'hash@example.com' });
		expect(stored!.passwordHash).toMatch(/^\$2[aby]\$/);
		expect(JSON.stringify(stored)).not.toContain('correct horse');
	});

	it('rejects duplicate emails with 409', async () => {
		await signup('dup@example.com');
		const res = await request('POST', '/api/auth/signup', { body: { email: 'DUP@example.com', password: 'another password' } });
		expect(res.status).toBe(409);
	});

	it('validates input with 400', async () => {
		const res = await request('POST', '/api/auth/signup', { body: { email: 'nope', password: 'short' } });
		expect(res.status).toBe(400);
		const body = await res.json();
		expect(body.issues.map((i: { path: string }) => i.path).sort()).toEqual(['email', 'password']);
		expect((await request('POST', '/api/auth/login', { body: { email: 'a@b.co' } })).status).toBe(400);
	});

	it('logs in with the right password only', async () => {
		await signup('login@example.com');
		const ok = await request('POST', '/api/auth/login', { body: { email: 'login@example.com', password: 'correct horse' } });
		expect(ok.status).toBe(200);
		expect((await ok.json()).token).toBeTypeOf('string');
		const bad = await request('POST', '/api/auth/login', { body: { email: 'login@example.com', password: 'wrong horse' } });
		expect(bad.status).toBe(401);
		const unknown = await request('POST', '/api/auth/login', { body: { email: 'who@example.com', password: 'whatever' } });
		expect(unknown.status).toBe(401);
	});

	it('returns 401 from /me without a session', async () => {
		expect((await request('GET', '/api/auth/me')).status).toBe(401);
		expect((await request('GET', '/api/auth/me', { token: 'made-up' })).status).toBe(401);
	});
});

const png = (color: string) =>
	sharp({ create: { width: 300, height: 200, channels: 3, background: color } })
		.png()
		.toBuffer();

const uploadAvatar = (token: string, data: Uint8Array, type = 'image/png') => {
	const form = new FormData();
	form.append('avatar', new File([data], 'me.png', { type }));
	return app.request('/api/users/me/avatar', {
		method: 'PUT',
		headers: { authorization: `Bearer ${token}` },
		body: form
	}) as Promise<JsonResponse>;
};

describe('profile and avatars', () => {
	it('uploads an avatar, serves it as a 128px WebP, and removes it', async () => {
		const { token, user } = await signup('ava@example.com');
		expect((await uploadAvatar('', await png('red'))).status).toBe(401);

		const res = await uploadAvatar(token, await png('red'));
		expect(res.status).toBe(200);
		const body = await res.json();
		expect(body.user.avatarVersion).toBeTypeOf('number');
		expect(JSON.stringify(body)).not.toContain('"data"');

		const image = await app.request(`/api/users/${user.id}/avatar`);
		expect(image.status).toBe(200);
		expect(image.headers.get('content-type')).toBe('image/webp');
		const meta = await sharp(Buffer.from(await image.arrayBuffer())).metadata();
		expect([meta.width, meta.height, meta.format]).toEqual([128, 128, 'webp']);

		expect((await (await request('GET', '/api/auth/me', { token })).json()).user.avatarVersion).toBe(body.user.avatarVersion);

		expect((await request('DELETE', '/api/users/me/avatar', { token })).status).toBe(200);
		expect((await app.request(`/api/users/${user.id}/avatar`)).status).toBe(404);
	});

	it('rejects files that are not images', async () => {
		const { token } = await signup('bad@example.com');
		expect((await uploadAvatar(token, new TextEncoder().encode('hello'), 'text/plain')).status).toBe(400);
		expect((await uploadAvatar(token, new TextEncoder().encode('not really a png'))).status).toBe(400);
		expect((await app.request('/api/users/not-an-id/avatar')).status).toBe(400);
		expect((await app.request(`/api/users/${new ObjectId().toHexString()}/avatar`)).status).toBe(404);
	});

	it('shows avatars in game lists and renames you in your games', async () => {
		const { alice, id } = await startGame();
		await uploadAvatar(alice.token, await png('blue'));
		const lists = await (await request('GET', '/api/games', { token: alice.token })).json();
		const me = lists.mine[0].players[0];
		expect(me).toMatchObject({ userId: alice.user.id, displayName: 'Alice' });
		expect(me.avatarVersion).toBeTypeOf('number');
		expect(lists.mine[0].players[1].avatarVersion).toBeNull();

		const renamed = await request('PATCH', '/api/users/me', { token: alice.token, body: { displayName: 'Captain A' } });
		expect(renamed.status).toBe(200);
		expect((await renamed.json()).user.displayName).toBe('Captain A');
		const { game } = await (await request('GET', `/api/games/${id}`, { token: alice.token })).json();
		expect(game.players[0].displayName).toBe('Captain A');
		expect((await request('PATCH', '/api/users/me', { token: alice.token, body: { displayName: '  ' } })).status).toBe(400);
	});
});

describe('games', () => {
	it('requires login to create a game', async () => {
		expect((await request('POST', '/api/games', { body: {} })).status).toBe(401);
	});

	it('creates a game with your fleet and lists it', async () => {
		const alice = await signup('alice@example.com');
		const bob = await signup('bob@example.com');
		const res = await request('POST', '/api/games', { token: alice.token, body: {} });
		const { game } = await res.json();
		expect(game.status).toBe('waiting');
		expect(game.you).toBe(0);
		expect(game.players[0].board.ships).toHaveLength(5);
		expect(game.players[1].board).toBeNull();

		const forBob = await (await request('GET', '/api/games', { token: bob.token })).json();
		expect(forBob.waiting.map((g: { id: string }) => g.id)).toEqual([game.id]);
		const forAlice = await (await request('GET', '/api/games', { token: alice.token })).json();
		expect(forAlice.waiting).toEqual([]);
		expect(forAlice.mine.map((g: { id: string }) => g.id)).toEqual([game.id]);
	});

	it('never sends the opponent\'s unsunk ships', async () => {
		const { alice, bob, id } = await startGame();
		const bobsShips = (await boardOf(id, 1)).ships;
		const res = await request('GET', `/api/games/${id}`, { token: alice.token });
		expect(res.status).toBe(200);
		const { game } = await res.json();
		expect(game.players[0].board.ships).toHaveLength(5);
		expect(game.players[1].board.ships).toEqual([]);
		expect(game.players[1].board.hiddenShips).toBe(5);
		const raw = await (await request('GET', `/api/games/${id}`, { token: bob.token })).text();
		expect(JSON.parse(raw).game.players[0].board.ships).toEqual([]);
		expect(JSON.parse(raw).game.players[1].board.ships).toEqual(bobsShips);
		expect(raw).not.toContain('passwordHash');
		expect(raw).not.toContain('alice@example.com');
	});

	it('handles join conflicts', async () => {
		const { alice, id } = await startGame();
		const carol = await signup('carol@example.com');
		expect((await request('POST', `/api/games/${id}/players`, { token: carol.token, body: {} })).status).toBe(409);

		const own = await (await request('POST', '/api/games', { token: alice.token, body: {} })).json();
		expect((await request('POST', `/api/games/${own.game.id}/players`, { token: alice.token, body: {} })).status).toBe(409);
		expect(
			(await request('POST', `/api/games/${own.game.id}/players`, { token: carol.token, body: { kind: 'ai' } })).status
		).toBe(403);
		expect((await request('POST', `/api/games/${new ObjectId().toHexString()}/players`, { token: carol.token })).status).toBe(404);
	});

	it('protects games in progress', async () => {
		const { id } = await startGame();
		const carol = await signup('carol@example.com');
		expect((await request('GET', `/api/games/${id}`)).status).toBe(401);
		expect((await request('GET', `/api/games/${id}`, { token: carol.token })).status).toBe(403);
		expect((await request('GET', '/api/games/not-an-id', { token: carol.token })).status).toBe(400);
		expect((await request('GET', `/api/games/${new ObjectId().toHexString()}`, { token: carol.token })).status).toBe(404);
	});

	it('enforces turns, valid coordinates, and no repeated shots', async () => {
		const { alice, bob, id } = await startGame();
		const carol = await signup('carol@example.com');
		const shoot = (token: string, body: unknown) => request('POST', `/api/games/${id}/shots`, { token, body });

		// The player who joined (Bob, seat 1) fires first.
		expect((await shoot(alice.token, { x: 0, y: 0 })).status).toBe(409);
		expect((await shoot(carol.token, { x: 0, y: 0 })).status).toBe(403);
		expect((await shoot(bob.token, { x: 10, y: 0 })).status).toBe(400);
		expect((await shoot(bob.token, { x: '1', y: 0 })).status).toBe(400);

		const first = await shoot(bob.token, { x: 0, y: 0 });
		expect(first.status).toBe(201);
		const body = await first.json();
		expect(['hit', 'miss']).toContain(body.shot.result);
		expect(body.game.turn).toBe(0);

		expect((await shoot(bob.token, { x: 1, y: 1 })).status).toBe(409);
		expect((await shoot(alice.token, { x: 5, y: 5 })).status).toBe(201);
		expect((await shoot(bob.token, { x: 0, y: 0 })).status).toBe(409);
	});

	it('plays to the end: reports sinks, picks the winner, and freezes the game', async () => {
		const { alice, bob, id } = await startGame();
		// Bob fires first and hits every one of Alice's ship cells; Alice only misses in between.
		const aliceCells = (await boardOf(id, 0)).ships.flatMap(shipCells);
		const bobBoard: BattleshipBoard = await boardOf(id, 1);
		const occupied = new Set(bobBoard.ships.flatMap(shipCells).map((c) => `${c.x},${c.y}`));
		const aliceMisses: { x: number; y: number }[] = [];
		for (let y = 0; y < 10; y++) for (let x = 0; x < 10; x++) if (!occupied.has(`${x},${y}`)) aliceMisses.push({ x, y });

		let last: any;
		const sunk: string[] = [];
		for (const [i, cell] of aliceCells.entries()) {
			const res = await request('POST', `/api/games/${id}/shots`, { token: bob.token, body: cell });
			expect(res.status).toBe(201);
			last = await res.json();
			expect(last.shot.result).toBe('hit');
			if (last.shot.sunk) sunk.push(last.shot.sunk);
			if (i < aliceCells.length - 1) {
				expect((await request('POST', `/api/games/${id}/shots`, { token: alice.token, body: aliceMisses[i] })).status).toBe(201);
			}
		}
		expect(sunk.sort()).toEqual(['battleship', 'carrier', 'cruiser', 'destroyer', 'submarine']);
		expect(last.game.status).toBe('finished');
		expect(last.game.winner).toBe(1);

		expect((await request('POST', `/api/games/${id}/shots`, { token: alice.token, body: aliceMisses[20] })).status).toBe(409);
		const guest = await request('GET', `/api/games/${id}`);
		expect(guest.status).toBe(200);
		expect((await guest.json()).game.players[0].board.ships).toHaveLength(5);
		expect((await (await request('GET', '/api/games')).json()).finished).toHaveLength(1);
	});

	it('lets the creator challenge the AI, which answers each shot', async () => {
		const alice = await signup('alice@example.com');
		const { game } = await (await request('POST', '/api/games', { token: alice.token, body: {} })).json();
		const joined = await request('POST', `/api/games/${game.id}/players`, { token: alice.token, body: { kind: 'ai' } });
		expect(joined.status).toBe(201);
		// The AI joined, so it fires first, straight away.
		const start = await joined.json();
		expect(start.game).toMatchObject({ status: 'active', vsAi: true, turn: 0, moves: 1 });
		expect(start.aiShot).toMatchObject({ by: 1 });
		expect(start.game.players[0].board.shots).toHaveLength(1);

		const res = await request('POST', `/api/games/${game.id}/shots`, { token: alice.token, body: { x: 4, y: 4 } });
		const body = await res.json();
		expect(body.aiShot).toMatchObject({ by: 1 });
		expect(body.game.turn).toBe(0);
		expect(body.game.players[0].board.shots).toHaveLength(2);

		const bob = await signup('bob@example.com');
		expect((await request('POST', `/api/games/${game.id}/players`, { token: bob.token, body: {} })).status).toBe(409);
	});

	it('returns JSON for unknown routes and malformed bodies', async () => {
		expect((await request('GET', '/api/nothing')).status).toBe(404);
		const res = (await app.request('/api/auth/login', {
			method: 'POST',
			headers: { 'content-type': 'application/json' },
			body: '{oops'
		})) as JsonResponse;
		expect(res.status).toBe(400);
		expect(await res.json()).toHaveProperty('error');
	});
});
