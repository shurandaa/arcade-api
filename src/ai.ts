import { hideUnsunkShips, isValidShot, shipCells, type BattleshipBoard, type Coordinate, type Rng } from '@shurandaa/arcade-core';

const NEIGHBOURS: readonly Coordinate[] = [
	{ x: 1, y: 0 },
	{ x: -1, y: 0 },
	{ x: 0, y: 1 },
	{ x: 0, y: -1 }
];

const pick = <T>(items: readonly T[], random: Rng): T => items[Math.floor(random() * items.length)];

/**
 * Chooses the computer's next shot with a hunt-and-target strategy.
 *
 * The AI only looks at the opponent's view of the board (`hideUnsunkShips`),
 * so it knows where its shots landed and which ships sank, but never where
 * the remaining ships are.
 *
 * - Target: if a hit belongs to a ship that hasn't sunk, fire next to it.
 *   When two such hits line up, keep going along that line.
 * - Hunt: otherwise fire at a random cell on a checkerboard pattern, since
 *   every ship is at least two cells long. Fall back to any open cell.
 */
export function chooseAiShot(fullBoard: BattleshipBoard, random: Rng = Math.random): Coordinate {
	const board = hideUnsunkShips(fullBoard);
	const sunkCells = new Set(board.ships.flatMap(shipCells).map(({ x, y }) => `${x},${y}`));
	const openHits = board.shots.filter((shot) => shot.result === 'hit' && !sunkCells.has(`${shot.x},${shot.y}`));
	const isOpenHit = (x: number, y: number) => openHits.some((hit) => hit.x === x && hit.y === y);

	if (openHits.length > 0) {
		// Prefer cells that extend a line of two or more open hits.
		const inLine: Coordinate[] = [];
		const adjacent: Coordinate[] = [];
		for (const hit of openHits) {
			for (const d of NEIGHBOURS) {
				const cell = { x: hit.x + d.x, y: hit.y + d.y };
				if (!isValidShot(board, cell.x, cell.y)) continue;
				adjacent.push(cell);
				if (isOpenHit(hit.x - d.x, hit.y - d.y)) inLine.push(cell);
			}
		}
		if (inLine.length > 0) return pick(inLine, random);
		if (adjacent.length > 0) return pick(adjacent, random);
	}

	const open: Coordinate[] = [];
	for (let y = 0; y < board.size; y++) {
		for (let x = 0; x < board.size; x++) {
			if (isValidShot(board, x, y)) open.push({ x, y });
		}
	}
	const parity = open.filter(({ x, y }) => (x + y) % 2 === 0);
	return pick(parity.length > 0 ? parity : open, random);
}
