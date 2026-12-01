import { Hono } from 'hono';
import { bodyLimit } from 'hono/body-limit';
import { HTTPException } from 'hono/http-exception';
import { Binary, ObjectId } from 'mongodb';
import sharp from 'sharp';
import { requireUser, toPublicUser } from '../auth.js';
import { games, users } from '../db.js';
import type { AppDeps, AppEnv } from '../types.js';
import { AVATAR_MAX_BYTES, avatarSchema, profileSchema, userIdSchema, validate } from '../validation.js';

/** Stored size. It's shown at 50 × 50 CSS pixels, so 128 stays sharp on high-density screens. */
const AVATAR_SIZE = 128;

/**
 * Crops to a centred square, resizes, and re-encodes as WebP. Re-encoding
 * drops metadata such as GPS location, and fails on anything that isn't
 * really an image.
 */
async function normalizeAvatar(file: File): Promise<Buffer> {
	try {
		return await sharp(Buffer.from(await file.arrayBuffer()), { animated: false, limitInputPixels: 40_000_000 })
			.rotate()
			.resize(AVATAR_SIZE, AVATAR_SIZE, { fit: 'cover', position: 'centre' })
			.webp({ quality: 85 })
			.toBuffer();
	} catch {
		throw new HTTPException(400, { message: 'That file could not be read as an image' });
	}
}

export function userRoutes({ db }: AppDeps) {
	const publicMe = async (id: ObjectId) => {
		const user = await users(db).findOne({ _id: id }, { projection: { 'avatar.data': 0 } });
		if (!user) throw new HTTPException(404, { message: 'User not found' });
		return toPublicUser(user);
	};

	return (
		new Hono<AppEnv>()
			// Changes your display name, here and in every game you have played.
			.patch('/me', requireUser, validate('json', profileSchema), async (c) => {
				const user = c.get('user');
				const { displayName } = c.req.valid('json');
				await users(db).updateOne({ _id: user._id }, { $set: { displayName } });
				await games(db).updateMany(
					{ 'players.userId': user._id },
					{ $set: { 'players.$[me].displayName': displayName } },
					{ arrayFilters: [{ 'me.userId': user._id }] }
				);
				return c.json({ user: await publicMe(user._id) }, 200);
			})
			// Uploads or replaces your avatar: multipart form data with one file field named `avatar`.
			.put(
				'/me/avatar',
				requireUser,
				bodyLimit({
					maxSize: AVATAR_MAX_BYTES + 64 * 1024,
					onError: (c) => c.json({ error: 'The image must be 2 MB or smaller' }, 413)
				}),
				validate('form', avatarSchema),
				async (c) => {
					const user = c.get('user');
					const data = await normalizeAvatar(c.req.valid('form').avatar);
					await users(db).updateOne(
						{ _id: user._id },
						{ $set: { avatar: { data: new Binary(data), contentType: 'image/webp', updatedAt: new Date() } } }
					);
					return c.json({ user: await publicMe(user._id) }, 200);
				}
			)
			.delete('/me/avatar', requireUser, async (c) => {
				const user = c.get('user');
				await users(db).updateOne({ _id: user._id }, { $set: { avatar: null } });
				return c.json({ user: await publicMe(user._id) }, 200);
			})
			// Anyone's avatar image. Public, like a display name, so game lists can show it.
			.get('/:id/avatar', validate('param', userIdSchema), async (c) => {
				const user = await users(db).findOne(
					{ _id: new ObjectId(c.req.valid('param').id) },
					{ projection: { avatar: 1 } }
				);
				if (!user?.avatar) throw new HTTPException(404, { message: 'This user has no avatar' });
				c.header('Content-Type', user.avatar.contentType);
				c.header('Cache-Control', 'public, max-age=300');
				c.header('Last-Modified', user.avatar.updatedAt.toUTCString());
				return c.body(new Uint8Array(user.avatar.data.buffer), 200);
			})
	);
}
