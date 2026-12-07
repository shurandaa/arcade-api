import type { GameResult } from '@shurandaa/arcade-core';
import type { Db } from 'mongodb';
import type { Room } from './room.js';

/** A finished game of The Mind, as saved in MongoDB. */
export interface MindGameDoc {
	/** The room id, so `/games/mind/<id>` still means this game after a restart. */
	_id: string;
	players: { userId: string; displayName: string }[];
	result: GameResult;
	/** The level the team was on when the game ended. */
	level: number;
	totalLevels: number;
	livesLeft: number;
	startedAt: Date;
	finishedAt: Date;
}

export const mindGames = (db: Db) => db.collection<MindGameDoc>('mind_games');

export function toGameDoc(room: Room): MindGameDoc {
	const game = room.game!;
	return {
		_id: room.id,
		players: room.members.map((m) => ({ userId: m.id, displayName: m.displayName })),
		result: room.result!,
		level: game.level,
		totalLevels: game.totalLevels,
		livesLeft: game.lives,
		startedAt: room.startedAt!,
		finishedAt: room.finishedAt!
	};
}

/**
 * Saves a finished game. It tries a few times, waiting longer each time,
 * because the room is gone from memory once the API restarts.
 */
export async function saveFinishedGame(db: Db, room: Room, attempts = 3): Promise<void> {
	const doc = toGameDoc(room);
	for (let attempt = 1; ; attempt++) {
		try {
			await mindGames(db).replaceOne({ _id: doc._id }, doc, { upsert: true });
			return;
		} catch (error) {
			if (attempt >= attempts) {
				console.error(`Could not save Mind game ${doc._id}`, error);
				return;
			}
			await new Promise((resolve) => setTimeout(resolve, attempt * 1000));
		}
	}
}
