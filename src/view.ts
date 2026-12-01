import { hideUnsunkShips, type BattleshipBoard } from '@shurandaa/arcade-core';
import type { ObjectId } from 'mongodb';
import { users } from './db.js';
import type { Db } from 'mongodb';
import type { GameDoc, GameStatus, LastShot, PlayerKind, Seat } from './types.js';

/** Avatar version (ms timestamp) for each user id that has an avatar. */
export type AvatarVersions = Map<string, number>;

/** Looks up the current avatar of every human player in these games, in one query. */
export async function loadAvatarVersions(db: Db, list: GameDoc[]): Promise<AvatarVersions> {
	const ids = list.flatMap((g) => g.players.map((p) => p.userId)).filter((id): id is ObjectId => id !== null);
	if (ids.length === 0) return new Map();
	const found = await users(db)
		.find({ _id: { $in: ids }, avatar: { $type: 'object' } }, { projection: { 'avatar.updatedAt': 1 } })
		.toArray();
	return new Map(found.map((u) => [u._id.toHexString(), u.avatar!.updatedAt.getTime()]));
}

const playerIdentity = (player: GameDoc['players'][number], avatars: AvatarVersions) => {
	const userId = player.userId?.toHexString() ?? null;
	return { userId, avatarVersion: (userId && avatars.get(userId)) || null };
};

export interface PlayerView {
	seat: Seat;
	kind: PlayerKind;
	displayName: string | null;
	/** Public user id, used for the avatar URL. `null` for the AI and open seats. */
	userId: string | null;
	avatarVersion: number | null;
	isYou: boolean;
	/**
	 * What the viewer may see of this player's waters:
	 * - your own board: every ship and shot
	 * - an opponent's board while the game is on: shots and sunk ships only
	 * - any board after the game ends: everything
	 * - otherwise (an open seat, or someone else's waiting game): `null`
	 */
	board: BattleshipBoard | null;
}

export interface GameView {
	id: string;
	status: GameStatus;
	vsAi: boolean;
	/** Your seat, or `null` if you aren't playing in this game. */
	you: Seat | null;
	/** The seat that fires next, or `null` unless the game is active. */
	turn: Seat | null;
	winner: Seat | null;
	moves: number;
	lastShot: LastShot | null;
	players: [PlayerView, PlayerView];
	createdAt: string;
	updatedAt: string;
	finishedAt: string | null;
}

export interface GameSummary {
	id: string;
	status: GameStatus;
	vsAi: boolean;
	you: Seat | null;
	turn: Seat | null;
	winner: Seat | null;
	moves: number;
	players: { seat: Seat; kind: PlayerKind; displayName: string | null; userId: string | null; avatarVersion: number | null }[];
	updatedAt: string;
}

export function seatOf(game: GameDoc, userId: ObjectId | undefined): Seat | null {
	if (!userId) return null;
	const seat = game.players.findIndex((p) => p.kind === 'human' && p.userId?.equals(userId));
	return seat === -1 ? null : (seat as Seat);
}

/**
 * Builds the response for one game. Every field is copied by name, so nothing
 * from the database leaks by accident; in particular an opponent's unsunk
 * ships are removed with `hideUnsunkShips` before the game is finished.
 */
export function toGameView(game: GameDoc, viewerId: ObjectId | undefined, avatars: AvatarVersions = new Map()): GameView {
	const you = seatOf(game, viewerId);
	const players = game.players.map((player, index): PlayerView => {
		const seat = index as Seat;
		let board: BattleshipBoard | null = null;
		if (game.status === 'finished') board = player.board;
		else if (seat === you) board = player.board;
		else if (you !== null && player.kind !== 'open') board = hideUnsunkShips(player.board);
		return {
			seat,
			kind: player.kind,
			displayName: player.displayName,
			...playerIdentity(player, avatars),
			isYou: seat === you,
			board
		};
	}) as [PlayerView, PlayerView];

	return {
		id: game._id.toHexString(),
		status: game.status,
		vsAi: game.players[1].kind === 'ai',
		you,
		turn: game.status === 'active' ? game.turn : null,
		winner: game.winner,
		moves: game.moves,
		lastShot: game.lastShot,
		players,
		createdAt: game.createdAt.toISOString(),
		updatedAt: game.updatedAt.toISOString(),
		finishedAt: game.finishedAt?.toISOString() ?? null
	};
}

export function toGameSummary(game: GameDoc, viewerId: ObjectId | undefined, avatars: AvatarVersions = new Map()): GameSummary {
	return {
		id: game._id.toHexString(),
		status: game.status,
		vsAi: game.players[1].kind === 'ai',
		you: seatOf(game, viewerId),
		turn: game.status === 'active' ? game.turn : null,
		winner: game.winner,
		moves: game.moves,
		players: game.players.map((p, seat) => ({
			seat: seat as Seat,
			kind: p.kind,
			displayName: p.displayName,
			...playerIdentity(p, avatars)
		})),
		updatedAt: game.updatedAt.toISOString()
	};
}
