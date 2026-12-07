import type { RoomView } from '@shurandaa/arcade-core';
import type { Room } from './room.js';

/**
 * What one player is allowed to see. Other players' cards are reduced to a
 * count; only `viewerId`'s own hand is sent. Every field is copied by name,
 * so a new field on Room can't leak by accident.
 */
export function toRoomView(room: Room, viewerId: string): RoomView {
	const hands = room.game?.hands ?? {};
	return {
		id: room.id,
		status: room.status,
		you: viewerId,
		players: room.members.map((m) => ({
			id: m.id,
			displayName: m.displayName,
			connected: m.socket !== null,
			cardCount: hands[m.id]?.length ?? 0,
			dropAt: m.dropAt
		})),
		hand: hands[viewerId] ?? [],
		game: room.game && {
			level: room.game.level,
			totalLevels: room.game.totalLevels,
			lives: room.game.lives,
			pile: room.game.pile,
			lastPlay: room.lastPlay,
			result: room.result
		}
	};
}
