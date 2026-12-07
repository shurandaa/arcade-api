import { randomBytes } from 'node:crypto';
import { Room, type RoomOptions } from './room.js';

/** How long a finished room stays in memory so players can read the result. */
const KEEP_FINISHED_MS = 10 * 60 * 1000;

/**
 * Every live room, by id. This lives only in memory: a restart loses rooms in
 * progress, but finished games are already saved to MongoDB by `onFinish`.
 */
export class RoomList {
	private rooms = new Map<string, Room>();

	constructor(private options: Omit<RoomOptions, 'onEmpty'>) {}

	create(): Room {
		let id: string;
		do {
			id = randomBytes(3).toString('hex'); // six characters, easy to read out loud
		} while (this.rooms.has(id));

		const room = new Room(id, {
			...this.options,
			onEmpty: () => this.rooms.delete(id),
			onFinish: (finished) => {
				this.options.onFinish(finished);
				setTimeout(() => this.rooms.delete(id), KEEP_FINISHED_MS).unref();
			}
		});
		this.rooms.set(id, room);
		return room;
	}

	get(id: string): Room | undefined {
		return this.rooms.get(id);
	}

	/** Rooms still waiting for players, newest first. */
	lobbies(): Room[] {
		return [...this.rooms.values()].filter((r) => r.status === 'lobby').reverse();
	}
}
