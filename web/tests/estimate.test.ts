// What a recording costs, and when a new one would be done.
import { describe, expect, test } from 'bun:test';
import { CostEstimator, finishIn, MIN_AUDIO_S } from '#lib/server/stt/estimate.ts';

describe('CostEstimator', () => {
	test('starts from its seed', () => {
		const cost = new CostEstimator(0.25);
		expect(cost.work(40)).toBe(10);
		expect(cost.samples).toBe(0);
	});

	test('a short recording counts as the shortest', () => {
		const cost = new CostEstimator(0.5);
		expect(cost.work(0.2)).toBe(MIN_AUDIO_S * 0.5);
		expect(cost.work(0)).toBe(0.5);
	});

	test('moves towards what is measured, a fifth of the way each time', () => {
		const cost = new CostEstimator(0.5);
		cost.observe(10, 10); // 1 s of work per second of audio
		expect(cost.cost).toBeCloseTo(0.6, 10);
		cost.observe(10, 10);
		expect(cost.cost).toBeCloseTo(0.68, 10);
		for (let i = 0; i < 60; i++) cost.observe(20, 4);
		expect(cost.cost).toBeCloseTo(0.2, 3);
		expect(cost.samples).toBe(62);
	});

	test('a short recording is measured as the shortest too', () => {
		const cost = new CostEstimator(1);
		cost.observe(0.1, 0.5); // 0.5 s for what counts as 1 s
		expect(cost.cost).toBeCloseTo(0.9, 10);
	});

	test('a measurement that is not one changes nothing', () => {
		const cost = new CostEstimator(0.3);
		cost.observe(10, NaN);
		cost.observe(10, -1);
		cost.observe(10, Infinity);
		expect(cost.cost).toBe(0.3);
		expect(cost.samples).toBe(0);
	});
});

describe('finishIn', () => {
	test('nothing ahead: its own work', () => {
		expect(finishIn(2, [], [], 7)).toBe(7);
	});

	test('a free slot is taken at once, whatever the other does', () => {
		expect(finishIn(2, [30], [], 7)).toBe(7);
	});

	test('both slots taken: after the one that frees first', () => {
		expect(finishIn(2, [30, 4], [], 7)).toBe(11);
		expect(finishIn(2, [4, 30], [], 7)).toBe(11);
	});

	test('the jobs ahead take the slots in turn', () => {
		// slots free at 4 and 30; the first waiting job (10) starts at 4, ends 14; the second (10) at 14, ends 24;
		// the new one starts at 24
		expect(finishIn(2, [30, 4], [10, 10], 5)).toBe(29);
		// a long one ahead: 4 -> 54; the new one takes the other slot at 30
		expect(finishIn(2, [30, 4], [50], 5)).toBe(35);
	});

	test('one slot: everything ahead, in a row', () => {
		expect(finishIn(1, [3], [2, 2], 1)).toBe(8);
	});

	test('a job that has overrun its estimate counts as about to end', () => {
		expect(finishIn(2, [-5, -1], [], 3)).toBe(3);
	});

	test('more running than slots only makes it later', () => {
		expect(finishIn(2, [5, 5, 5], [], 1)).toBe(6);
	});
});
