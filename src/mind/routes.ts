import { Hono } from 'hono';
import { HTTPException } from 'hono/http-exception';
import type { Db } from 'mongodb';
import { z } from 'zod';
import { requireUser } from '../auth.js';
import type { AppEnv } from '../types.js';
import { validate } from '../validation.js';
import type { Room } from './room.js';
import type { RoomList } from './rooms.js';
import { mindGames } from './store.js';
import { createTicket } from './ticket.js';

const roomIdSchema = z.object({ id: z.string().regex(/^[0-9a-f]{6}$/, 'Not a valid room code') });

/** What anyone may know about a room without being in it: no cards. */
const roomSummary = (room: Room) => ({
	id: room.id,
	status: room.status,
	players: room.members.map((m) => ({ id: m.id, displayName: m.displayName }))
});

/**
 * HTTP side of The Mind. Creating and joining rooms happens here, so the
 * SvelteKit server can answer a join link with a real status code (404, 409)
 * before the browser ever opens a socket. Everything during the game goes
 * over the socket instead.
 */
export function mindRoutes({ db, rooms, ticketSecret }: { db: Db; rooms: RoomList; ticketSecret: string }) {
	return (
		new Hono<AppEnv>()
			// A short-lived ticket the browser sends as its first socket message.
			.post('/tickets', requireUser, (c) => {
				const ticket = createTicket(c.get('user')._id.toHexString(), ticketSecret);
				return c.json({ ticket }, 201);
			})

			// Rooms waiting for players.
			.get('/rooms', (c) => c.json({ rooms: rooms.lobbies().map(roomSummary) }, 200))

			// Create a room and join it.
			.post('/rooms', requireUser, (c) => {
				const user = c.get('user');
				const room = rooms.create();
				room.addMember(user._id.toHexString(), user.displayName);
				return c.json({ room: roomSummary(room) }, 201);
			})

			// Join through a shared link. Coming back to a room you're already in always works.
			.post('/rooms/:id/join', requireUser, validate('param', roomIdSchema), async (c) => {
				const { id } = c.req.valid('param');
				const user = c.get('user');
				const room = rooms.get(id);
				if (!room) {
					const finished = await mindGames(db).findOne({ _id: id });
					if (finished) throw new HTTPException(409, { message: 'This game is already over' });
					throw new HTTPException(404, { message: 'No room with that code' });
				}
				const problem = room.addMember(user._id.toHexString(), user.displayName);
				if (problem) throw new HTTPException(409, { message: problem.message });
				return c.json({ room: roomSummary(room) }, 200);
			})

			// A finished game, from the database.
			.get('/games/:id', validate('param', roomIdSchema), async (c) => {
				const game = await mindGames(db).findOne({ _id: c.req.valid('param').id });
				if (!game) throw new HTTPException(404, { message: 'No finished game with that code' });
				const { _id, ...rest } = game;
				return c.json({ game: { id: _id, ...rest } }, 200);
			})
	);
}
