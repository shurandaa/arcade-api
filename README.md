# arcade-api

The backend for [The Arcade](https://github.com/shurandaa/arcade)'s Battleship game. It is built with [Hono](https://hono.dev) on Node and stores data in MongoDB. The game rules come from [`@shurandaa/arcade-core`](https://www.npmjs.com/package/@shurandaa/arcade-core).

The server is the only authority on ship positions, turns, hits and misses, the winner, and user accounts. Only the SvelteKit server calls this API. Browsers never call it directly.

## Run locally

```sh
npm install
cp .env.example .env      # then set MONGODB_URI
npm run dev               # http://localhost:3000, reloads on change
```

You can also run it without a database. `npm run dev:memory` starts a temporary in-memory MongoDB, and its data is lost when the process stops.

| Script | What it does |
| --- | --- |
| `npm run dev` | Starts the server with `tsx watch` and loads `.env` |
| `npm run dev:memory` | Same server, backed by an in-memory MongoDB |
| `npm test` | Vitest tests for every endpoint and the AI, run against an in-memory MongoDB |
| `npm run typecheck` | TypeScript check of `src/` and `test/` |
| `npm run build` / `npm start` | Compiles to `dist/` and runs it (this is how Render runs it) |

### Environment variables

| Name | Required | Description |
| --- | --- | --- |
| `MONGODB_URI` | yes | MongoDB connection string, for example from MongoDB Atlas |
| `MONGODB_DB` | no | Database name (default `arcade`) |
| `PORT` | no | Port to listen on (default `3000`; Render sets this itself) |
| `BCRYPT_ROUNDS` | no | bcrypt cost factor (default `12`) |

Secrets live only in `.env` locally and in Render's Environment settings. `.env` is git-ignored.

## Authentication

1. `POST /api/auth/signup` or `POST /api/auth/login` returns a random session `token`.
2. The SvelteKit server stores the token in an `httpOnly`, `SameSite=Lax` cookie. Browser JavaScript can't read it.
3. On each request, SvelteKit sends the token back as `Authorization: Bearer <token>`.

Sessions are stored in the `sessions` collection. Each one holds the **SHA-256 hash** of its token, never the token itself, and expires after 30 days through a MongoDB TTL index. Logging out deletes the session, so the token stops working right away. Passwords are hashed with **bcrypt** before they are saved, and the hash never appears in a response.

## Errors

Every error is JSON:

```json
{ "error": "It is not your turn" }
```

A validation error (400) also lists each problem:

```json
{ "error": "Invalid input", "issues": [{ "path": "email", "message": "Enter a valid email address" }] }
```

| Status | Meaning |
| --- | --- |
| `200` | OK |
| `201` | Created: an account, a game, a player in a seat, or a shot |
| `400` | Invalid input: body, coordinates, or a malformed game id (checked with zod), or a body that isn't valid JSON |
| `401` | Not logged in, or wrong email/password |
| `403` | Logged in, but not allowed (for example, viewing someone else's game in progress) |
| `404` | Unknown game or route |
| `409` | The request conflicts with the current state: duplicate email, not your turn, cell already fired at, game full or over |
| `413` | Avatar upload larger than 2 MB |
| `500` | Unexpected server error. The catch-all `onError` handler returns it without internal details |

## Data model

A **board** belongs to one player. It holds that player's ships and every shot fired at them (the `BattleshipBoard` type from arcade-core):

```json
{
  "size": 10,
  "ships": [{ "type": "destroyer", "length": 2, "x": 3, "y": 4, "orientation": "horizontal" }],
  "shots": [{ "x": 3, "y": 4, "result": "hit" }]
}
```

`x` is the column (0–9, shown as A–J) and `y` is the row (0–9, shown as 1–10). A horizontal ship extends right from `(x, y)`, and a vertical ship extends down.

**Hidden information.** A response never includes the opponent's ships that haven't sunk yet. `src/view.ts` builds each response field by field, and passes the opponent's board through `hideUnsunkShips` from arcade-core. That function keeps every shot and only the sunk ships, and adds `hiddenShips`, the number of ships it left out. Once the game is over, both boards are shown in full.

## Endpoints

All paths start with `/api`. "Auth" means the endpoint needs `Authorization: Bearer <token>`.

### `POST /api/auth/signup`

Creates an account and logs the new user in. Emails are trimmed and lowercased, and a unique index in the database keeps them unique.

Body: `{ "email": string, "password": string (8–72 bytes), "displayName"?: string (1–30) }`. If `displayName` is left out, the part of the email before the `@` is used.

→ `201 { user, token, expiresAt }` · `400` invalid input · `409` email already registered

### `POST /api/auth/login`

Body: `{ "email": string, "password": string }`

→ `200 { user, token, expiresAt }` · `400` invalid input · `401` wrong email or password

### `POST /api/auth/logout` (auth)

Deletes the current session.

→ `200 { ok: true }` · `401` no valid session

### `GET /api/auth/me` (auth)

→ `200 { user }` · `401` no valid session

`user` is `{ id, email, displayName, createdAt }`.

### `GET /api/games`

Lists games. Login is optional. Each list has at most 50 games, newest first.

→ `200 { waiting, mine, finished }`

- `waiting`: games that have an open seat, excluding your own.
- `mine`: games you play in (empty for guests).
- `finished`: the 10 most recently finished games. Anyone can view these.

Each item is a summary: `{ id, status, vsAi, you, turn, winner, moves, players: [{ seat, kind, displayName, userId, avatarVersion }], updatedAt }`.

### `POST /api/games` (auth)

Creates a game. Both fleets are placed at random with `createRandomBoard`. You take seat `0`. **The player who joins (seat `1`) fires first**, because they are certainly online when the game starts.

Body: `{}` or none.

→ `201 { game }` with a `Location` header · `401`

### `GET /api/games/:id`

Returns one game from the viewer's side:

```jsonc
{
  "game": {
    "id": "…", "status": "waiting" | "active" | "finished", "vsAi": false,
    "you": 0,            // your seat, or null if you aren't playing
    "turn": 1,           // the seat that fires next; null unless active
    "winner": null,      // a seat once the game is finished
    "moves": 12,
    "lastShot": { "by": 0, "x": 3, "y": 4, "result": "hit", "sunk": "destroyer" },
    "players": [
      { "seat": 0, "kind": "human", "displayName": "Alice", "userId": "…", "avatarVersion": 1764600000000, "isYou": true,  "board": { /* everything */ } },
      { "seat": 1, "kind": "human", "displayName": "Bob",   "userId": "…", "avatarVersion": null,          "isYou": false, "board": { /* shots + sunk ships only */ } }
    ],
    "createdAt": "…", "updatedAt": "…", "finishedAt": null
  }
}
```

Who can see it:

| Viewer | Waiting | Active | Finished |
| --- | --- | --- | --- |
| Guest | `401` | `401` | `200`, both boards |
| Player | `200`, your board only | `200`, your board plus the opponent's shots and sunk ships | `200`, both boards |
| Another logged-in user | `200`, no boards (so they can join) | `403` | `200`, both boards |

→ `400` malformed id · `404` unknown game

### `POST /api/games/:id/players` (auth)

Fills the open seat, which starts the game.

Body: `{ "kind": "human" }` (the default) to join as yourself, or `{ "kind": "ai" }` to let the creator play the computer. Nobody else can join an AI game.

The joiner fires first. When the AI joins, it takes its opening shot in the same request, so the creator can fire straight away.

→ `201 { game, aiShot }` (`aiShot` is `null` unless the AI joined) · `400` · `401` · `403` someone other than the creator tried to add the AI · `404` · `409` the game already has two players, or you tried to join your own game

### `POST /api/games/:id/shots` (auth)

Fires at the opponent's board.

Body: `{ "x": 0–9, "y": 0–9 }` (integers)

The server checks, in order:

1. You are a player in the game (`403` if not).
2. The game is active (`409` if it is waiting or over).
3. It is your turn (`409` if not).
4. The cell hasn't been fired at yet, using `isValidShot` (`409` if it has).

It then records the shot with `fireShot`, checks for a win with `isGameComplete`, and passes the turn. The turn passes after a hit or a miss.

The update only applies if the game's `moves` count and turn haven't changed since they were read. So two requests sent at the same moment can't both count, and the slower one gets `409`.

In an AI game, the computer fires back in the same request. Its logic is in `src/ai.ts` and runs only on the server. It uses a hunt-and-target strategy based on the same partial view a human gets.

→ `201 { shot, aiShot, game }`. `shot` is `{ by, x, y, result: "hit" | "miss", sunk: shipType | null }`, and `aiShot` has the same shape, or is `null` in a game between two people.

### `PATCH /api/users/me` (auth)

Changes your display name. The name also changes in every game you have played.

Body: `{ "displayName": string (1–30) }`

→ `200 { user }` · `400` · `401`

### `PUT /api/users/me/avatar` (auth)

Uploads or replaces your avatar. Send it as `multipart/form-data` with one file field named `avatar`. The file must be a PNG, JPEG, WebP, or GIF of at most 2 MB.

The server re-encodes the image with [sharp](https://sharp.pixelplumbing.com): it rotates it upright, crops a centred square, resizes it to 128 × 128, and saves it as WebP. That also removes metadata such as GPS location, and rejects files that aren't really images. The result is stored in the `users` collection.

→ `200 { user }` · `400` (not an image) · `401` · `413` (too large)

### `DELETE /api/users/me/avatar` (auth)

→ `200 { user }` · `401`

### `GET /api/users/:id/avatar`

Returns the avatar image (`image/webp`). It is public, like a display name, so game lists can show it.

→ `200` image · `400` malformed id · `404` no avatar

`user` (from any endpoint) includes `avatarVersion`, the time of the last avatar change in milliseconds, or `null`. Clients add it to the image URL, so a new avatar never comes from a stale cache.

### `GET /health`

→ `200 { ok: true }`. Render uses this for its health check.

## Project layout

```
src/
  index.ts        starts the server (reads env, connects to MongoDB)
  app.ts          Hono app: middleware, routes, notFound and onError handlers
  auth.ts         sessions, bcrypt, and the requireUser middleware
  validation.ts   zod schemas, plus a validator that answers 400 with each problem
  view.ts         builds API responses from database documents, hiding unsunk ships
  ai.ts           the AI opponent
  db.ts           collections and indexes
  routes/         auth.ts, games.ts, users.ts (profile and avatars)
test/             endpoint tests (in-memory MongoDB) and AI tests
scripts/          dev-memory.ts
```

## Deploying to Render

`render.yaml` describes the service. You can also set it up by hand:

- **Build command:** `npm ci && npm run build`
- **Start command:** `npm start`
- **Health check path:** `/health`
- **Environment:** `MONGODB_URI` (for example a free MongoDB Atlas cluster that allows Render's IPs, or `0.0.0.0/0`), and optionally `MONGODB_DB`.

Free Render services go to sleep when idle, so the first request afterwards can take up to a minute.
