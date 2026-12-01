import { createRandomBoard, fireShot, isGameComplete, isValidShot, type Rng } from '@shurandaa/arcade-core';
import { Hono } from 'hono';
import { HTTPException } from 'hono/http-exception';
import { ObjectId, type Db } from 'mongodb';
import { chooseAiShot } from '../ai.js';
import { requireUser } from '../auth.js';
import { games } from '../db.js';
import type { AppDeps, AppEnv, GameDoc, LastShot, Seat } from '../types.js';
import { loadAvatarVersions, seatOf, toGameSummary, toGameView } from '../view.js';
import { createGameSchema, gameIdSchema, joinSchema, shotSchema, validate } from '../validation.js';

const LIST_LIMIT = 50;

async function findGame(db: Db, id: string): Promise<GameDoc> {
	const game = await games(db).findOne({ _id: new ObjectId(id) });
	if (!game) throw new HTTPException(404, { message: 'Game not found' });
	return game;
}

/**
 * Fires one shot from `by` at the other seat and returns the updated game.
 * The write only applies if nobody else changed the game in the meantime
 * (same `moves` count, same turn, still active); otherwise it responds 409.
 */
async function applyShot(db: Db, game: GameDoc, by: Seat, x: number, y: number): Promise<{ game: GameDoc; shot: LastShot }> {
	const target = (1 - by) as Seat;
	const { board, shot, sunk } = fireShot(game.players[target].board, x, y);
	const finished = isGameComplete(board);
	const now = new Date();
	const lastShot: LastShot = { by, x, y, result: shot.result, sunk: sunk?.type ?? null };

	const updated = await games(db).findOneAndUpdate(
		{ _id: game._id, status: 'active', turn: by, moves: game.moves },
		{
			$set: {
				[`players.${target}.board`]: board,
				// A hit or a miss both pass the turn, as in the classic rules.
				turn: target,
				moves: game.moves + 1,
				lastShot,
				updatedAt: now,
				...(finished ? { status: 'finished' as const, winner: by, finishedAt: now } : {})
			}
		},
		{ returnDocument: 'after' }
	);
	if (!updated) throw new HTTPException(409, { message: 'The game changed while you were firing. Reload and try again.' });
	return { game: updated, shot: lastShot };
}

export function gameRoutes({ db, random = Math.random }: AppDeps & { random?: Rng }) {
	const view = async (game: GameDoc, viewerId: ObjectId | undefined) =>
		toGameView(game, viewerId, await loadAvatarVersions(db, [game]));

	/** When it's the AI's turn, it fires right away. Returns the updated game and its shot. */
	async function aiReply(game: GameDoc): Promise<{ game: GameDoc; shot: LastShot | null }> {
		if (game.status !== 'active' || game.players[game.turn].kind !== 'ai') return { game, shot: null };
		const aiSeat = game.turn;
		const aim = chooseAiShot(game.players[(1 - aiSeat) as Seat].board, random);
		return applyShot(db, game, aiSeat, aim.x, aim.y);
	}

	return (
		new Hono<AppEnv>()
			// Open games anyone can join, your own games, and recently finished games (which guests may view).
			.get('/', async (c) => {
				const user = c.get('user');
				const [waiting, mine, finished] = await Promise.all([
					games(db)
						.find({ status: 'waiting', 'players.1.kind': 'open', ...(user ? { 'players.0.userId': { $ne: user._id } } : {}) })
						.sort({ updatedAt: -1 })
						.limit(LIST_LIMIT)
						.toArray(),
					user
						? games(db).find({ 'players.userId': user._id }).sort({ updatedAt: -1 }).limit(LIST_LIMIT).toArray()
						: Promise.resolve([]),
					games(db).find({ status: 'finished' }).sort({ finishedAt: -1 }).limit(10).toArray()
				]);
				const avatars = await loadAvatarVersions(db, [...waiting, ...mine, ...finished]);
				return c.json(
					{
						waiting: waiting.map((g) => toGameSummary(g, user?._id, avatars)),
						mine: mine.map((g) => toGameSummary(g, user?._id, avatars)),
						finished: finished.map((g) => toGameSummary(g, user?._id, avatars))
					},
					200
				);
			})
			// Creates a game with both fleets placed at random. The creator takes seat 0; whoever joins fires first.
			.post('/', requireUser, validate('json', createGameSchema), async (c) => {
				const user = c.get('user');
				const now = new Date();
				const game: GameDoc = {
					_id: new ObjectId(),
					status: 'waiting',
					players: [
						{ kind: 'human', userId: user._id, displayName: user.displayName, board: createRandomBoard(random) },
						{ kind: 'open', userId: null, displayName: null, board: createRandomBoard(random) }
					],
					// Seat 1 (the player who joins) fires first: they are certainly online when the game starts.
					turn: 1,
					winner: null,
					moves: 0,
					lastShot: null,
					createdAt: now,
					updatedAt: now,
					finishedAt: null
				};
				await games(db).insertOne(game);
				c.header('Location', `/api/games/${game._id.toHexString()}`);
				return c.json({ game: await view(game, user._id) }, 201);
			})
			.get('/:id', validate('param', gameIdSchema), async (c) => {
				const user = c.get('user');
				const game = await findGame(db, c.req.valid('param').id);
				if (game.status !== 'finished') {
					if (!user) throw new HTTPException(401, { message: 'Log in to view a game that is still in progress' });
					if (game.status === 'active' && seatOf(game, user._id) === null) {
						throw new HTTPException(403, { message: 'Only the two players can view this game until it ends' });
					}
				}
				return c.json({ game: await view(game, user?._id) }, 200);
			})
			// Fills the open seat: yourself (`kind: "human"`), or the computer (`kind: "ai"`, creator only).
			.post('/:id/players', requireUser, validate('param', gameIdSchema), validate('json', joinSchema), async (c) => {
				const user = c.get('user');
				const { kind } = c.req.valid('json');
				const game = await findGame(db, c.req.valid('param').id);
				const isCreator = game.players[0].userId?.equals(user._id) ?? false;

				if (kind === 'ai' && !isCreator) {
					throw new HTTPException(403, { message: 'Only the player who created this game can challenge the AI' });
				}
				if (game.status !== 'waiting' || game.players[1].kind !== 'open') {
					throw new HTTPException(409, { message: 'This game already has two players' });
				}
				if (kind === 'human' && isCreator) {
					throw new HTTPException(409, { message: 'You cannot join your own game. Wait for someone else, or challenge the AI.' });
				}

				const seat =
					kind === 'ai'
						? { kind: 'ai' as const, userId: null, displayName: 'Admiral AI' }
						: { kind: 'human' as const, userId: user._id, displayName: user.displayName };
				const updated = await games(db).findOneAndUpdate(
					{ _id: game._id, status: 'waiting', 'players.1.kind': 'open' },
					{
						$set: {
							status: 'active',
							'players.1.kind': seat.kind,
							'players.1.userId': seat.userId,
							'players.1.displayName': seat.displayName,
							updatedAt: new Date()
						}
					},
					{ returnDocument: 'after' }
				);
				if (!updated) throw new HTTPException(409, { message: 'Someone else joined this game first' });
				// The joiner fires first, so an AI opponent takes its opening shot straight away.
				const { game: started, shot: aiShot } = await aiReply(updated);
				return c.json({ game: await view(started, user._id), aiShot }, 201);
			})
			// Fires at the opponent's board. In an AI game the computer answers in the same request.
			.post('/:id/shots', requireUser, validate('param', gameIdSchema), validate('json', shotSchema), async (c) => {
				const user = c.get('user');
				const { x, y } = c.req.valid('json');
				let game = await findGame(db, c.req.valid('param').id);
				const seat = seatOf(game, user._id);

				if (seat === null) throw new HTTPException(403, { message: 'You are not a player in this game' });
				if (game.status === 'waiting') throw new HTTPException(409, { message: 'The game has not started yet' });
				if (game.status === 'finished') throw new HTTPException(409, { message: 'The game is over' });
				if (game.turn !== seat) throw new HTTPException(409, { message: 'It is not your turn' });

				const target = game.players[(1 - seat) as Seat].board;
				if (!isValidShot(target, x, y)) throw new HTTPException(409, { message: 'You already fired at that cell' });

				const result = await applyShot(db, game, seat, x, y);
				game = result.game;

				const reply = await aiReply(result.game);
				game = reply.game;

				return c.json({ shot: result.shot, aiShot: reply.shot, game: await view(game, user._id) }, 201);
			})
	);
}
