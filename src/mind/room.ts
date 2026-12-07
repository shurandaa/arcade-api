import {
	MAX_PLAYERS,
	MIN_PLAYERS,
	createGame,
	gameResult,
	isLevelComplete,
	playCard,
	removePlayer,
	startLevel,
	type ErrorCode,
	type GameResult,
	type MindState,
	type Play,
	type RoomStatus,
	type Rng,
	type ServerMessage
} from '@shurandaa/arcade-core';
import { toRoomView } from './view.js';

/** The two things a room needs from a WebSocket. Tests pass a fake. */
export interface Socket {
	send(data: string): void;
	close(code?: number, reason?: string): void;
}

export interface Member {
	id: string;
	displayName: string;
	/** `null` while they're disconnected. */
	socket: Socket | null;
	/** When a disconnected member will be dropped (ms since epoch). */
	dropAt: number | null;
	dropTimer: NodeJS.Timeout | null;
}

export interface RoomOptions {
	random: Rng;
	/** How long a disconnected player has to come back before they're dropped. */
	dropAfterMs: number;
	/** Pause between clearing a level and dealing the next one. */
	levelPauseMs: number;
	/** Called once, when the game ends. */
	onFinish: (room: Room) => void;
	/** Called when the room has nobody left in it. */
	onEmpty: (room: Room) => void;
}

export interface RoomError {
	code: ErrorCode;
	message: string;
}

const fail = (code: ErrorCode, message: string): RoomError => ({ code, message });

/**
 * One room of The Mind, held in memory while it's in use.
 *
 * Every method runs start to finish without awaiting anything. Node handles
 * one socket message at a time, so two plays that arrive "at the same time"
 * still run one after the other: the first one changes the state, and the
 * second one is checked against that new state.
 */
export class Room {
	status: RoomStatus = 'lobby';
	members: Member[] = [];
	game: MindState | null = null;
	lastPlay: Play | null = null;
	result: GameResult | null = null;
	readonly createdAt = new Date();
	startedAt: Date | null = null;
	finishedAt: Date | null = null;
	private levelTimer: NodeJS.Timeout | null = null;

	constructor(
		readonly id: string,
		private options: RoomOptions
	) {}

	member(id: string): Member | undefined {
		return this.members.find((m) => m.id === id);
	}

	// ---- Joining (through HTTP, before the socket opens) ----

	/** Adds a player to the lobby. Someone already in the room can always come back. */
	addMember(id: string, displayName: string): RoomError | null {
		if (this.member(id)) return null;
		if (this.status !== 'lobby') return fail('cannot-join', 'This game has already started');
		if (this.members.length >= MAX_PLAYERS) return fail('cannot-join', 'This room is full');

		const member: Member = { id, displayName, socket: null, dropAt: null, dropTimer: null };
		this.members.push(member);
		// They haven't opened a socket yet. If they never do, drop them like anyone else who left.
		this.scheduleDrop(member);
		this.broadcast();
		return null;
	}

	// ---- Connections ----

	connect(id: string, socket: Socket): RoomError | null {
		const member = this.member(id);
		if (!member) return fail('not-in-room', 'You are not in this room');

		// One socket per player: a second tab takes over from the first.
		if (member.socket && member.socket !== socket) member.socket.close(4000, 'Opened in another tab');
		member.socket = socket;
		this.cancelDrop(member);
		this.broadcast();
		return null;
	}

	disconnect(id: string, socket: Socket): void {
		const member = this.member(id);
		// An old tab closing after a new one took over changes nothing.
		if (!member || member.socket !== socket) return;
		member.socket = null;
		if (this.status !== 'finished') this.scheduleDrop(member);
		this.broadcast();
	}

	private scheduleDrop(member: Member): void {
		this.cancelDrop(member);
		member.dropAt = Date.now() + this.options.dropAfterMs;
		member.dropTimer = setTimeout(() => this.drop(member.id), this.options.dropAfterMs);
	}

	private cancelDrop(member: Member): void {
		if (member.dropTimer) clearTimeout(member.dropTimer);
		member.dropTimer = null;
		member.dropAt = null;
	}

	/**
	 * Removes a player who didn't come back in time, so the game never waits
	 * forever. Their cards go with them. With fewer than two players left the
	 * game is over.
	 */
	private drop(id: string): void {
		const member = this.member(id);
		if (!member) return;
		this.cancelDrop(member);
		this.members = this.members.filter((m) => m !== member);

		if (this.members.length === 0) {
			this.clearTimers();
			this.options.onEmpty(this);
			return;
		}

		if (this.game && (this.status === 'playing' || this.status === 'levelCleared')) {
			this.game = removePlayer(this.game, id);
			if (this.members.length < MIN_PLAYERS) {
				this.finish('abandoned');
				return;
			}
			if (this.status === 'playing') this.afterChange();
		}
		this.broadcast();
	}

	// ---- Game actions (from socket messages) ----

	start(byId: string): RoomError | null {
		if (!this.member(byId)) return fail('not-in-room', 'You are not in this room');
		if (this.status !== 'lobby') return fail('cannot-start', 'The game has already started');

		const online = this.members.filter((m) => m.socket);
		if (online.length < MIN_PLAYERS) return fail('cannot-start', `You need at least ${MIN_PLAYERS} players online to start`);

		// Only players who are here right now take part. Anyone offline is left out.
		for (const m of this.members) if (!m.socket) this.cancelDrop(m);
		this.members = online;

		this.game = createGame(
			online.map((m) => m.id),
			this.options.random
		);
		this.status = 'playing';
		this.startedAt = new Date();
		this.broadcast();
		return null;
	}

	/**
	 * `card` is what the player thinks their lowest card is. If it isn't (they
	 * clicked twice, or it was just discarded) the play is rejected instead of
	 * playing a card they didn't mean to.
	 */
	play(byId: string, card: number): RoomError | null {
		if (this.status !== 'playing' || !this.game) return fail('cannot-play', 'Cards can only be played during a level');
		const hand = this.game.hands[byId];
		if (!hand) return fail('not-in-room', 'You are not in this game');
		if (hand[0] !== card) return fail('cannot-play', `${card} is not your lowest card any more`);

		const result = playCard(this.game, byId);
		if (!result) return fail('cannot-play', 'You have no cards left');
		this.game = result.state;
		this.lastPlay = result.play;
		this.afterChange();
		this.broadcast();
		return null;
	}

	/** After a play or a drop: has the game ended, or the level? */
	private afterChange(): void {
		if (!this.game) return;
		const result = gameResult(this.game);
		if (result) {
			this.finish(result);
			return;
		}
		if (isLevelComplete(this.game)) {
			this.status = 'levelCleared';
			this.levelTimer = setTimeout(() => this.nextLevel(), this.options.levelPauseMs);
		}
	}

	private nextLevel(): void {
		if (!this.game || this.status !== 'levelCleared') return;
		this.game = startLevel(this.game, this.game.level + 1, this.options.random);
		this.lastPlay = null;
		this.status = 'playing';
		this.broadcast();
	}

	private finish(result: GameResult): void {
		this.status = 'finished';
		this.result = result;
		this.finishedAt = new Date();
		this.clearTimers();
		this.broadcast();
		this.options.onFinish(this);
	}

	private clearTimers(): void {
		if (this.levelTimer) clearTimeout(this.levelTimer);
		this.levelTimer = null;
		for (const m of this.members) this.cancelDrop(m);
	}

	// ---- Sending ----

	/** Sends every connected player their own view of the room. */
	broadcast(): void {
		for (const m of this.members) {
			if (m.socket) send(m.socket, { type: 'room', payload: toRoomView(this, m.id) });
		}
	}
}

export function send(socket: Socket, message: ServerMessage): void {
	socket.send(JSON.stringify(message));
}
