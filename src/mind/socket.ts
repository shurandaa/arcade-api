import { parseClientMessage, type ErrorCode } from '@shurandaa/arcade-core';
import type { WSEvents } from 'hono/ws';
import type { WebSocket, WebSocketServer } from 'ws';
import { send, type Room, type Socket } from './room.js';
import type { RoomList } from './rooms.js';
import { verifyTicket } from './ticket.js';

/** A socket that hasn't sent a valid `join` by then is closed. */
const JOIN_TIMEOUT_MS = 10_000;
/** How often we ping every socket to find connections that died without closing. */
const HEARTBEAT_MS = 15_000;

/**
 * The events for one WebSocket connection at /ws/mind. Each connection gets
 * its own copy, so `userId` and `room` below belong to that connection only.
 *
 * The first message must be `join` with a ticket. After that the socket can
 * `start` and `play`, and the room sends back a fresh view after every change.
 */
export function mindSocketEvents(rooms: RoomList, ticketSecret: string): WSEvents<WebSocket> {
	let userId: string | null = null;
	let room: Room | null = null;
	let joinTimer: NodeJS.Timeout | null = null;

	const error = (ws: Socket, code: ErrorCode, message: string) => send(ws, { type: 'error', payload: { code, message } });

	return {
		onOpen(_event, ws) {
			joinTimer = setTimeout(() => ws.close(4001, 'No join message'), JOIN_TIMEOUT_MS);
		},

		onMessage(event, ws) {
			const message = typeof event.data === 'string' ? parseClientMessage(event.data) : null;
			if (!message) return error(ws, 'bad-message', 'That message is not one this server understands');

			if (!room || !userId) {
				if (message.type !== 'join') return error(ws, 'not-joined', 'Send a join message first');

				const id = verifyTicket(message.payload.ticket, ticketSecret);
				if (!id) {
					error(ws, 'bad-ticket', 'Your ticket is invalid or expired. Reload the page.');
					return ws.close(4003, 'Bad ticket');
				}
				const target = rooms.get(message.payload.roomId);
				const problem = target ? target.connect(id, ws) : { code: 'not-in-room' as const, message: 'Room not found' };
				if (problem) {
					error(ws, problem.code, problem.message);
					return ws.close(4004, problem.message);
				}
				if (joinTimer) clearTimeout(joinTimer);
				userId = id;
				room = target!;
				return;
			}

			// From here on, the room checks whether the move is allowed.
			let problem;
			switch (message.type) {
				case 'join':
					return error(ws, 'bad-message', 'You have already joined');
				case 'start':
					problem = room.start(userId);
					break;
				case 'play':
					problem = room.play(userId, message.payload.card);
					break;
			}
			if (problem) error(ws, problem.code, problem.message);
		},

		onClose(_event, ws) {
			if (joinTimer) clearTimeout(joinTimer);
			if (room && userId) room.disconnect(userId, ws);
		}
	};
}

/**
 * Closing a tab closes its socket right away, but a laptop that sleeps or a
 * phone that loses signal just goes quiet. Every HEARTBEAT_MS we ping each
 * socket; one that hasn't answered the previous ping is terminated, which
 * fires onClose above and marks the player as disconnected.
 */
export function startHeartbeat(wss: WebSocketServer): NodeJS.Timeout {
	const alive = new WeakSet<WebSocket>();
	wss.on('connection', (ws) => {
		alive.add(ws);
		ws.on('pong', () => alive.add(ws));
	});
	const timer = setInterval(() => {
		for (const ws of wss.clients) {
			if (!alive.has(ws)) {
				ws.terminate();
				continue;
			}
			alive.delete(ws);
			ws.ping();
		}
	}, HEARTBEAT_MS);
	timer.unref();
	return timer;
}
