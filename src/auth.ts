import { createHash, randomBytes } from 'node:crypto';
import bcrypt from 'bcrypt';
import { createMiddleware } from 'hono/factory';
import { HTTPException } from 'hono/http-exception';
import { ObjectId, type Db } from 'mongodb';
import { sessions, users } from './db.js';
import type { AppEnv, PublicUser, UserDoc } from './types.js';

export const hashToken = (token: string) => createHash('sha256').update(token).digest('hex');

export function toPublicUser(user: UserDoc): PublicUser {
	return {
		id: user._id.toHexString(),
		email: user.email,
		displayName: user.displayName,
		createdAt: user.createdAt.toISOString(),
		avatarVersion: user.avatar?.updatedAt.getTime() ?? null
	};
}

/** Creates a session and returns its token. Only a hash of the token is stored. */
export async function createSession(db: Db, userId: ObjectId, days: number): Promise<{ token: string; expiresAt: Date }> {
	const token = randomBytes(32).toString('base64url');
	const now = new Date();
	const expiresAt = new Date(now.getTime() + days * 24 * 60 * 60 * 1000);
	await sessions(db).insertOne({ _id: new ObjectId(), tokenHash: hashToken(token), userId, createdAt: now, expiresAt });
	return { token, expiresAt };
}

/**
 * Reads `Authorization: Bearer <token>` and loads the session and its user.
 * Expired or unknown tokens leave both as `null`; routes decide whether that
 * is allowed.
 */
export const loadSession = (db: Db) =>
	createMiddleware<AppEnv>(async (c, next) => {
		c.set('user', null);
		c.set('session', null);
		const header = c.req.header('authorization') ?? '';
		const match = /^Bearer\s+(\S+)$/i.exec(header);
		if (match) {
			const session = await sessions(db).findOne({ tokenHash: hashToken(match[1]), expiresAt: { $gt: new Date() } });
			// The avatar bytes aren't needed on every request, only its timestamp.
			const user = session && (await users(db).findOne({ _id: session.userId }, { projection: { 'avatar.data': 0 } }));
			if (session && user) {
				c.set('session', session);
				c.set('user', user);
			}
		}
		await next();
	});

/** Responds with 401 unless the request has a valid session. */
export const requireUser = createMiddleware<AppEnv & { Variables: { user: UserDoc } }>(async (c, next) => {
	if (!c.get('user')) {
		throw new HTTPException(401, { message: 'You need to log in first' });
	}
	await next();
});

// Compared against when an email is unknown, so a login takes about as long either way.
let dummyHash: Promise<string> | undefined;

export async function verifyPassword(password: string, user: UserDoc | null, rounds: number): Promise<boolean> {
	dummyHash ??= bcrypt.hash('not-a-real-password', rounds);
	const ok = await bcrypt.compare(password, user?.passwordHash ?? (await dummyHash));
	return ok && user !== null;
}

export const hashPassword = (password: string, rounds: number) => bcrypt.hash(password, rounds);
