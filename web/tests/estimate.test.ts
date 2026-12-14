// What a recording costs, and when a new one would be done.
import { describe, expect, test } from 'bun:test';
import { CostEstimator, finishIn, HALF_LIFE_S, MIN_AUDIO_S } from '#lib/server/stt/estimate.ts';

describe('CostEstimator', () => {
	/** An estimator on a clock of the test's own, in ms. */
	function estimator(seed: number): { cost: CostEstimator; pass: (seconds: number) => void } {
		let now = 1000;
		return { cost: new CostEstimator(seed, () => now), pass: (seconds) => void (now += seconds * 1000) };
	}

	test('starts from its seed', () => {
		const { cost } = estimator(0.25);
		expect(cost.work(40)).toBe(10);
		expect(cost.samples).toBe(0);
	});

	test('a short recording counts as the shortest', () => {
		const { cost } = estimator(0.5);
		expect(cost.work(0.2)).toBe(MIN_AUDIO_S * 0.5);
		expect(cost.work(0)).toBe(0.5);
	});

	test('moves towards what is measured, a fifth of the way each time', () => {
		const { cost } = estimator(0.5);
		cost.observe(10, 8); // 0.8 s of work per second of audio
		expect(cost.cost).toBeCloseTo(0.56, 10);
		cost.observe(10, 8);
		expect(cost.cost).toBeCloseTo(0.608, 10);
		for (let i = 0; i < 60; i++) cost.observe(20, 4);
		expect(cost.cost).toBeCloseTo(0.2, 3);
		expect(cost.samples).toBe(62);
	});

	test('a recording shorter than the shortest is not a measurement', () => {
		const { cost } = estimator(0.3);
		// Under a tenth of a second the model is not even run: 25 of these once took the estimate to 0.001
		for (let i = 0; i < 25; i++) cost.observe(0.05, 0.001);
		// And one of half a second took what a transcription takes at least, not what a second of audio costs
		for (let i = 0; i < 25; i++) cost.observe(0.5, 0.04);
		cost.observe(0.99, 30);
		expect(cost.cost).toBe(0.3);
		expect(cost.samples).toBe(0);
		// The shortest that counts
		cost.observe(MIN_AUDIO_S, 0.2);
		expect(cost.cost).toBeCloseTo(0.28, 10);
		expect(cost.samples).toBe(1);
	});

	test('one measurement moves it by a step of limited size, up', () => {
		const { cost } = estimator(0.3);
		// A second of audio that took half a minute: it counts as twice the estimate, no more
		cost.observe(1, 30);
		expect(cost.cost).toBeCloseTo(0.36, 10);
		// The longest recording, 120 s, is still expected to make a deadline of 50 s
		expect(cost.work(120)).toBeLessThan(50);
		cost.observe(1, 30);
		expect(cost.cost).toBeCloseTo(0.432, 10);
		// And measurements that are what they should be bring it back
		for (let i = 0; i < 40; i++) cost.observe(10, 3);
		expect(cost.cost).toBeCloseTo(0.3, 3);
	});

	test('one measurement moves it by a step of limited size, down', () => {
		const { cost } = estimator(0.3);
		// 120 s of audio in no time at all: it counts as half the estimate, no less
		cost.observe(120, 0);
		expect(cost.cost).toBeCloseTo(0.27, 10);
		for (let i = 0; i < 24; i++) cost.observe(120, 0);
		// 25 of them once made it 0.001; now 0.3 x 0.9^25
		expect(cost.cost).toBeCloseTo(0.3 * 0.9 ** 25, 10);
		expect(cost.cost).toBeGreaterThan(0.02);
	});

	test('goes back towards the seed while nothing is measured, half the way a minute', () => {
		const { cost, pass } = estimator(0.3);
		for (let i = 0; i < 12; i++) cost.observe(1, 30);
		const high = cost.cost;
		expect(high).toBeCloseTo(0.3 * 1.2 ** 12, 10);
		// It now expects 120 s of audio to take over five minutes, and would refuse it for good
		expect(cost.work(120)).toBeGreaterThan(300);
		pass(HALF_LIFE_S);
		expect(cost.cost).toBeCloseTo(0.3 + (high - 0.3) / 2, 10);
		pass(HALF_LIFE_S);
		expect(cost.cost).toBeCloseTo(0.3 + (high - 0.3) / 4, 10);
		pass(8 * HALF_LIFE_S);
		expect(cost.cost).toBeCloseTo(0.3, 2);
		expect(cost.work(120)).toBeLessThan(50);

		// From below too: the seed is the figure to have when nothing is known
		const low = estimator(0.3);
		for (let i = 0; i < 30; i++) low.cost.observe(10, 1);
		expect(low.cost.cost).toBeCloseTo(0.1, 2);
		low.pass(HALF_LIFE_S);
		expect(low.cost.cost).toBeCloseTo(0.2, 2);
	});

	test('a measurement counts from what the estimate has gone back to', () => {
		const { cost, pass } = estimator(0.4);
		cost.observe(10, 2);
		expect(cost.cost).toBeCloseTo(0.36, 10);
		pass(HALF_LIFE_S);
		expect(cost.cost).toBeCloseTo(0.38, 10);
		cost.observe(10, 3.8);
		expect(cost.cost).toBeCloseTo(0.38, 10);
		// and the way back starts again from there
		pass(HALF_LIFE_S);
		expect(cost.cost).toBeCloseTo(0.39, 10);
	});

	test('a measurement that is not one changes nothing', () => {
		const { cost } = estimator(0.3);
		cost.observe(10, NaN);
		cost.observe(10, -1);
		cost.observe(10, Infinity);
		cost.observe(NaN, 1);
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
