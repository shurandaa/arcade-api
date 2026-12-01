import { Hono } from 'hono';
import { HTTPException } from 'hono/http-exception';
import { logger } from 'hono/logger';
import { secureHeaders } from 'hono/secure-headers';
import { loadSession } from './auth.js';
import { authRoutes } from './routes/auth.js';
import { gameRoutes } from './routes/games.js';
import { userRoutes } from './routes/users.js';
import type { AppDeps, AppEnv } from './types.js';

export function createApp(deps: AppDeps & { log?: boolean }) {
	const app = new Hono<AppEnv>();

	if (deps.log) app.use(logger());
	app.use(secureHeaders());
	app.get('/health', (c) => c.json({ ok: true }, 200));

	app.use('/api/*', loadSession(deps.db));
	app.route('/api/auth', authRoutes(deps));
	app.route('/api/games', gameRoutes(deps));
	app.route('/api/users', userRoutes(deps));

	app.notFound((c) => c.json({ error: `No route for ${c.req.method} ${c.req.path}` }, 404));

	// Catch-all: known HTTP errors keep their status, anything else becomes a 500 without internals.
	app.onError((error, c) => {
		if (error instanceof HTTPException) {
			// Hono raises a 400 HTTPException for a body that isn't valid JSON.
			return c.json({ error: error.message || 'Request failed' }, error.status);
		}
		console.error(error);
		return c.json({ error: 'Something went wrong on the server' }, 500);
	});

	return app;
}
