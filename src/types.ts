import type { BattleshipBoard } from '@shurandaa/arcade-core';
import type { Binary, Db, ObjectId } from 'mongodb';
import type { Rng } from '@shurandaa/arcade-core';

export interface UserDoc {
	_id: ObjectId;
	/** Stored lowercased. A unique index keeps it unique. */
	email: string;
	passwordHash: string;
	displayName: string;
	createdAt: Date;
	/** A 128 × 128 WebP, re-encoded by the server. Left out of most queries by projection. */
	avatar?: AvatarDoc | null;
}

export interface AvatarDoc {
	data: Binary;
	contentType: 'image/webp';
	updatedAt: Date;
}

export interface SessionDoc {
	_id: ObjectId;
	/** SHA-256 of the session token. The token itself is never stored. */
	tokenHash: string;
	userId: ObjectId;
	createdAt: Date;
	/** A TTL index deletes the session once this time passes. */
	expiresAt: Date;
}

export type Seat = 0 | 1;

export type PlayerKind = 'human' | 'ai' | 'open';

export interface PlayerDoc {
	/** `open` means the seat is waiting for a second player. Its board is already placed. */
	kind: PlayerKind;
	userId: ObjectId | null;
	displayName: string | null;
	/** This player's own ships and every shot fired at them. */
	board: BattleshipBoard;
}

export type GameStatus = 'waiting' | 'active' | 'finished';

export interface LastShot {
	/** The seat that fired. */
	by: Seat;
	x: number;
	y: number;
	result: 'hit' | 'miss';
	sunk: string | null;
}

export interface GameDoc {
	_id: ObjectId;
	status: GameStatus;
	players: [PlayerDoc, PlayerDoc];
	/** The seat that fires next. */
	turn: Seat;
	winner: Seat | null;
	/** Number of shots fired so far. Updates require it to match, so two requests can't both apply. */
	moves: number;
	lastShot: LastShot | null;
	createdAt: Date;
	updatedAt: Date;
	finishedAt: Date | null;
}

/** Public user fields. Never includes the password hash. */
export interface PublicUser {
	id: string;
	email: string;
	displayName: string;
	createdAt: string;
	/** Changes whenever the avatar changes, so URLs can be cached. `null` when there is no avatar. */
	avatarVersion: number | null;
}

export interface AppDeps {
	db: Db;
	/** Randomness for boards and the AI. Tests pass a seeded generator. */
	random?: Rng;
	bcryptRounds?: number;
	sessionDays?: number;
	/** Signs socket tickets. Without one, a random secret is made at startup. */
	ticketSecret?: string;
	/** How long a disconnected player of The Mind has to come back (default 30 s). */
	dropAfterMs?: number;
	/** Pause after a cleared level in The Mind (default 3 s). */
	levelPauseMs?: number;
}

export interface AppEnv {
	Variables: {
		user: UserDoc | null;
		session: SessionDoc | null;
	};
}
