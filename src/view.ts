import { hideUnsunkShips, type BattleshipBoard } from '@shurandaa/arcade-core';
import type { ObjectId } from 'mongodb';
import type { GameDoc, GameStatus, LastShot, PlayerKind, Seat } from './types.js';

export interface PlayerView {
	seat: Seat;
	kind: PlayerKind;
	displayName: string | null;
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
	players: { seat: Seat; kind: PlayerKind; displayName: string | null }[];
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
export function toGameView(game: GameDoc, viewerId: ObjectId | undefined): GameView {
	const you = seatOf(game, viewerId);
	const players = game.players.map((player, index): PlayerView => {
		const seat = index as Seat;
		let board: BattleshipBoard | null = null;
		if (game.status === 'finished') board = player.board;
		else if (seat === you) board = player.board;
		else if (you !== null && player.kind !== 'open') board = hideUnsunkShips(player.board);
		return { seat, kind: player.kind, displayName: player.displayName, isYou: seat === you, board };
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

export function toGameSummary(game: GameDoc, viewerId: ObjectId | undefined): GameSummary {
	return {
		id: game._id.toHexString(),
		status: game.status,
		vsAi: game.players[1].kind === 'ai',
		you: seatOf(game, viewerId),
		turn: game.status === 'active' ? game.turn : null,
		winner: game.winner,
		moves: game.moves,
		players: game.players.map((p, seat) => ({ seat: seat as Seat, kind: p.kind, displayName: p.displayName })),
		updatedAt: game.updatedAt.toISOString()
	};
}
