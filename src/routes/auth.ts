import { Hono } from 'hono';
import { HTTPException } from 'hono/http-exception';
import { MongoServerError, ObjectId } from 'mongodb';
import { createSession, hashPassword, requireUser, toPublicUser, verifyPassword } from '../auth.js';
import { sessions, users } from '../db.js';
import type { AppDeps, AppEnv, UserDoc } from '../types.js';
import { loginSchema, signupSchema, validate } from '../validation.js';

export function authRoutes({ db, bcryptRounds = 12, sessionDays = 30 }: AppDeps) {
	return new Hono<AppEnv>()
		.post('/signup', validate('json', signupSchema), async (c) => {
			const { email, password, displayName } = c.req.valid('json');
			const user: UserDoc = {
				_id: new ObjectId(),
				email,
				passwordHash: await hashPassword(password, bcryptRounds),
				displayName: displayName ?? email.split('@')[0].slice(0, 30),
				createdAt: new Date()
			};
			try {
				await users(db).insertOne(user);
			} catch (error) {
				// 11000 is MongoDB's duplicate key error from the unique email index.
				if (error instanceof MongoServerError && error.code === 11000) {
					throw new HTTPException(409, { message: 'An account with that email already exists' });
				}
				throw error;
			}
			const session = await createSession(db, user._id, sessionDays);
			return c.json({ user: toPublicUser(user), token: session.token, expiresAt: session.expiresAt.toISOString() }, 201);
		})
		.post('/login', validate('json', loginSchema), async (c) => {
			const { email, password } = c.req.valid('json');
			const user = await users(db).findOne({ email });
			if (!(await verifyPassword(password, user, bcryptRounds))) {
				throw new HTTPException(401, { message: 'Email or password is incorrect' });
			}
			const session = await createSession(db, user!._id, sessionDays);
			return c.json({ user: toPublicUser(user!), token: session.token, expiresAt: session.expiresAt.toISOString() }, 200);
		})
		.post('/logout', requireUser, async (c) => {
			await sessions(db).deleteOne({ _id: c.get('session')!._id });
			return c.json({ ok: true }, 200);
		})
		.get('/me', requireUser, (c) => c.json({ user: toPublicUser(c.get('user')) }, 200));
}
