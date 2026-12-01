import { createEmptyBoard, placeShip, updateBoard, createSeededRng, createRandomBoard, isGameComplete, isValidShot } from '@shurandaa/arcade-core';
import { describe, expect, it } from 'vitest';
import { chooseAiShot } from '../src/ai.js';

describe('chooseAiShot', () => {
	it('fires next to an unsunk hit, continuing along a line', () => {
		let board = placeShip(createEmptyBoard(), { type: 'cruiser', length: 3, x: 3, y: 5, orientation: 'horizontal' });
		board = updateBoard(board, 4, 5);
		const near = chooseAiShot(board, () => 0.5);
		expect(Math.abs(near.x - 4) + Math.abs(near.y - 5)).toBe(1);

		board = updateBoard(board, 3, 5);
		const next = chooseAiShot(board, () => 0.99);
		expect(next.y).toBe(5);
		expect([2, 5]).toContain(next.x);
	});

	it('always finishes a game with valid shots', () => {
		let board = createRandomBoard(createSeededRng('ai'));
		const rng = createSeededRng('ai-shots');
		let shots = 0;
		while (!isGameComplete(board)) {
			const { x, y } = chooseAiShot(board, rng);
			expect(isValidShot(board, x, y)).toBe(true);
			board = updateBoard(board, x, y);
			shots++;
		}
		expect(shots).toBeLessThanOrEqual(100);
	});
});
