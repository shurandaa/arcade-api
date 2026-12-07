import { createSeededRng, type RoomView, type ServerMessage } from '@shurandaa/arcade-core';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { Room, type RoomOptions, type Socket } from '../src/mind/room.js';

/** Records what the room sends so the test can read it back. */
class FakeSocket implements Socket {
	closed = false;
	private latest: RoomView | null = null;
	send(data: string) {
		const message = JSON.parse(data) as ServerMessage;
		if (message.type === 'room') this.latest = message.payload;
	}
	close() {
		this.closed = true;
	}
	/** The latest room view this socket received. */
	get view(): RoomView {
		if (!this.latest) throw new Error('No room message yet');
		return this.latest;
	}
}

let finished: Room[];
let options: RoomOptions;

beforeEach(() => {
	vi.useFakeTimers();
	finished = [];
	options = {
		random: createSeededRng('room tests'),
		dropAfterMs: 30_000,
		levelPauseMs: 3_000,
		onFinish: (room) => finished.push(room),
		onEmpty: () => {}
	};
});

afterEach(() => {
	vi.useRealTimers();
});

/** A room with these players already joined and connected. */
function roomWith(...ids: string[]) {
	const room = new Room('abc123', options);
	const sockets: Record<string, FakeSocket> = {};
	for (const id of ids) {
		room.addMember(id, id.toUpperCase());
		sockets[id] = new FakeSocket();
		room.connect(id, sockets[id]);
	}
	return { room, sockets };
}

describe('lobby', () => {
	it('lets up to four players in, and nobody once the game starts', () => {
		const { room } = roomWith('a', 'b', 'c', 'd');
		expect(room.addMember('e', 'E')?.code).toBe('cannot-join');

		const small = roomWith('a', 'b').room;
		small.start('a');
		expect(small.addMember('c', 'C')?.message).toMatch(/already started/);
		// Someone already in the game can always come back.
		expect(small.addMember('a', 'A')).toBeNull();
	});

	it('needs two players online to start, and leaves offline ones out', () => {
		const { room } = roomWith('a');
		room.addMember('b', 'B'); // joined by link but never opened a socket
		expect(room.start('a')?.code).toBe('cannot-start');

		const c = new FakeSocket();
		room.addMember('c', 'C');
		room.connect('c', c);
		expect(room.start('a')).toBeNull();
		expect(room.members.map((m) => m.id)).toEqual(['a', 'c']);
		expect(c.view.game?.lives).toBe(2);
	});
});

describe('what each player sees', () => {
	it('gets only their own cards and a count for everyone else', () => {
		const { room, sockets } = roomWith('a', 'b', 'c');
		room.start('a');
		room.game = { ...room.game!, hands: { a: [10], b: [20], c: [30] } };
		room.broadcast();

		const view = sockets.b.view;
		expect(view.you).toBe('b');
		expect(view.hand).toEqual([20]);
		expect(view.players.map((p) => p.cardCount)).toEqual([1, 1, 1]);
		expect(JSON.stringify(view)).not.toMatch(/\b(10|30)\b/);
	});
});

describe('playing cards', () => {
	it('rejects a card that is not your lowest', () => {
		const { room } = roomWith('a', 'b');
		room.start('a');
		room.game = { ...room.game!, hands: { a: [10, 40], b: [20] } };
		expect(room.play('a', 40)?.code).toBe('cannot-play');
		expect(room.play('a', 10)).toBeNull();
	});

	it('handles two plays that arrive together in the order they arrived', () => {
		const { room } = roomWith('a', 'b');
		room.start('a');
		room.game = { ...room.game!, hands: { a: [30], b: [20, 90] }, lives: 2 };

		// Both clicked at once. Whichever message Node reads first is played first.
		expect(room.play('a', 30)).toBeNull();
		// b's 20 was discarded by a's 30, so b's click no longer means anything.
		expect(room.play('b', 20)?.code).toBe('cannot-play');
		expect(room.game.lives).toBe(1);
		expect(room.lastPlay).toEqual({ playerId: 'a', card: 30, discarded: [{ playerId: 'b', card: 20 }] });
	});

	it('pauses after a cleared level, then deals the next one', () => {
		const { room, sockets } = roomWith('a', 'b');
		room.start('a');
		room.game = { ...room.game!, hands: { a: [5], b: [] } };
		room.play('a', 5);
		expect(room.status).toBe('levelCleared');

		vi.advanceTimersByTime(3_000);
		expect(room.status).toBe('playing');
		expect(sockets.a.view.game?.level).toBe(2);
		expect(sockets.a.view.hand).toHaveLength(2);
	});

	it('ends the game when the lives run out and saves it once', () => {
		const { room, sockets } = roomWith('a', 'b');
		room.start('a');
		room.game = { ...room.game!, hands: { a: [50], b: [10] }, lives: 1 };
		room.play('a', 50);
		expect(room.status).toBe('finished');
		expect(sockets.b.view.game?.result).toBe('lost');
		expect(finished).toEqual([room]);
	});
});

describe('disconnecting', () => {
	it('shows the player as offline, and they get their cards back on reconnect', () => {
		const { room, sockets } = roomWith('a', 'b', 'c');
		room.start('a');
		const hand = room.game!.hands.b;

		room.disconnect('b', sockets.b);
		const seenByA = sockets.a.view.players.find((p) => p.id === 'b')!;
		expect(seenByA.connected).toBe(false);
		expect(seenByA.dropAt).toBe(Date.now() + 30_000);

		const again = new FakeSocket();
		room.connect('b', again);
		expect(again.view.hand).toEqual(hand);
		expect(again.view.players.find((p) => p.id === 'b')?.connected).toBe(true);
	});

	it('drops a player who stays away, and keeps going with the rest', () => {
		const { room, sockets } = roomWith('a', 'b', 'c');
		room.start('a');
		room.disconnect('c', sockets.c);
		vi.advanceTimersByTime(30_000);
		expect(room.members.map((m) => m.id)).toEqual(['a', 'b']);
		expect(room.game!.hands.c).toBeUndefined();
		expect(room.status).not.toBe('finished');
	});

	it('ends the game as abandoned when fewer than two are left', () => {
		const { room, sockets } = roomWith('a', 'b');
		room.start('a');
		room.disconnect('b', sockets.b);
		vi.advanceTimersByTime(30_000);
		expect(room.status).toBe('finished');
		expect(sockets.a.view.game?.result).toBe('abandoned');
	});

	it('ignores an old tab closing after a new tab took over', () => {
		const { room, sockets } = roomWith('a', 'b');
		const newTab = new FakeSocket();
		room.connect('a', newTab);
		expect(sockets.a.closed).toBe(true);
		room.disconnect('a', sockets.a);
		expect(room.member('a')?.socket).toBe(newTab);
	});
});
