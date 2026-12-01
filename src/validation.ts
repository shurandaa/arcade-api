import { zValidator } from '@hono/zod-validator';
import { ObjectId } from 'mongodb';
import { z } from 'zod';
import type { ValidationTargets } from 'hono';

/**
 * Validates one part of the request against a zod schema. On failure it
 * responds with 400 and lists each problem by field.
 */
export const validate = <T extends z.ZodType, Target extends keyof ValidationTargets>(target: Target, schema: T) =>
	zValidator(target, schema, (result, c) => {
		if (!result.success) {
			return c.json(
				{
					error: 'Invalid input',
					issues: result.error.issues.map((issue) => ({
						path: issue.path.join('.'),
						message: issue.message
					}))
				},
				400
			);
		}
	});

export const email = z
	.string()
	.trim()
	.toLowerCase()
	.pipe(z.email({ message: 'Enter a valid email address' }).max(254));

export const signupSchema = z.strictObject({
	email,
	// bcrypt only reads the first 72 bytes of a password.
	password: z
		.string()
		.min(8, 'Password must be at least 8 characters')
		.refine((value) => new TextEncoder().encode(value).length <= 72, 'Password must be at most 72 bytes'),
	displayName: z.string().trim().min(1).max(30).optional()
});

export const loginSchema = z.strictObject({
	email,
	password: z.string().min(1, 'Password is required').max(200)
});

export const gameIdSchema = z.object({
	id: z.string().refine((value) => ObjectId.isValid(value) && value.length === 24, 'Not a valid game id')
});

export const createGameSchema = z.strictObject({}).optional();

export const joinSchema = z
	.strictObject({
		/** `human` joins as yourself. `ai` lets the creator add the computer as the second player. */
		kind: z.enum(['human', 'ai']).default('human')
	})
	.default({ kind: 'human' });

const coordinate = z.number().int().min(0).max(9);

export const shotSchema = z.strictObject({ x: coordinate, y: coordinate });

export const userIdSchema = z.object({
	id: z.string().refine((value) => ObjectId.isValid(value) && value.length === 24, 'Not a valid user id')
});

export const profileSchema = z.strictObject({
	displayName: z.string().trim().min(1, 'Display name cannot be empty').max(30, 'Display name must be at most 30 characters')
});

/** Uploads are re-encoded with sharp, so the type list only filters obvious mistakes early. */
export const AVATAR_TYPES = ['image/png', 'image/jpeg', 'image/webp', 'image/gif'] as const;
export const AVATAR_MAX_BYTES = 2 * 1024 * 1024;

export const avatarSchema = z.object({
	avatar: z
		.instanceof(File, { message: 'Attach an image file named "avatar"' })
		.refine((file) => file.size > 0, 'The image is empty')
		.refine((file) => file.size <= AVATAR_MAX_BYTES, 'The image must be 2 MB or smaller')
		.refine((file) => (AVATAR_TYPES as readonly string[]).includes(file.type), 'Use a PNG, JPEG, WebP, or GIF image')
});
