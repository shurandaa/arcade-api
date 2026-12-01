import { MongoClient, type Db } from 'mongodb';
import type { GameDoc, SessionDoc, UserDoc } from './types.js';

export const users = (db: Db) => db.collection<UserDoc>('users');
export const sessions = (db: Db) => db.collection<SessionDoc>('sessions');
export const games = (db: Db) => db.collection<GameDoc>('games');

/** Creates the indexes the app relies on. Safe to run on every start. */
export async function ensureIndexes(db: Db): Promise<void> {
	await Promise.all([
		users(db).createIndex({ email: 1 }, { unique: true }),
		sessions(db).createIndex({ tokenHash: 1 }, { unique: true }),
		sessions(db).createIndex({ expiresAt: 1 }, { expireAfterSeconds: 0 }),
		games(db).createIndex({ status: 1, updatedAt: -1 }),
		games(db).createIndex({ 'players.userId': 1, updatedAt: -1 })
	]);
}

export async function connect(uri: string, dbName?: string): Promise<{ client: MongoClient; db: Db }> {
	const client = new MongoClient(uri);
	await client.connect();
	const db = client.db(dbName);
	await ensureIndexes(db);
	return { client, db };
}
