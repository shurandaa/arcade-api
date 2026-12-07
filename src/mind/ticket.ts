import { createHmac, timingSafeEqual } from 'node:crypto';

// A ticket lets a browser prove who it is over a WebSocket, where there are
// no cookies or Authorization headers to send. The SvelteKit server asks for
// one (with the user's session), hands it to the browser, and the browser
// sends it as its first socket message.
//
// Format: <userId>.<expiresAt>.<signature>
// The signature is an HMAC of the first two parts, so nobody can change the
// user id or the expiry without knowing the secret.

export const TICKET_SECONDS = 30;

function sign(data: string, secret: string): string {
	return createHmac('sha256', secret).update(data).digest('base64url');
}

export function createTicket(userId: string, secret: string, now = Date.now()): string {
	const data = `${userId}.${now + TICKET_SECONDS * 1000}`;
	return `${data}.${sign(data, secret)}`;
}

/** Returns the user id inside a valid ticket, or `null` if it is forged, malformed or expired. */
export function verifyTicket(ticket: string, secret: string, now = Date.now()): string | null {
	const [userId, expiresAt, signature] = ticket.split('.');
	if (!userId || !expiresAt || !signature) return null;

	const expected = Buffer.from(sign(`${userId}.${expiresAt}`, secret));
	const actual = Buffer.from(signature);
	// timingSafeEqual takes as long whether the first byte or the last one differs.
	if (actual.length !== expected.length || !timingSafeEqual(actual, expected)) return null;

	if (Number(expiresAt) < now) return null;
	return userId;
}
