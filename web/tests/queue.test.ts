// bun-boss as the transcriptions' queue: in memory, in order, a few at a time, picked up at once.
import { afterEach, describe, expect, test } from 'bun:test';
import { startQueue, type JobQueue } from '#lib/server/stt/queue.ts';
import { until } from './helpers.ts';

let queue: JobQueue | undefined;
afterEach(async () => {
	await queue?.stop();
	queue = undefined;
});

describe('the queue', () => {
	test('is in memory: SQLite has no file', async () => {
		queue = await startQueue({ concurrency: 2, run: async () => {} });
		expect(await queue.file()).toBe('');
	});

	test('runs jobs in the order they came, two at a time', async () => {
		const started: string[] = [];
		let running = 0;
		let peak = 0;
		queue = await startQueue({
			concurrency: 2,
			run: async (id) => {
				started.push(id);
				peak = Math.max(peak, ++running);
				await Bun.sleep(30);
				running--;
			}
		});
		const ids = Array.from({ length: 7 }, () => crypto.randomUUID());
		// All at once: bun-boss must still start them in this order
		await Promise.all(ids.map((id) => queue!.add(id)));
		await until(() => started.length === 7 && running === 0);
		expect(started).toEqual(ids);
		expect(peak).toBe(2);
	});

	test('one at a time when told so', async () => {
		let running = 0;
		let peak = 0;
		let done = 0;
		queue = await startQueue({
			concurrency: 1,
			run: async () => {
				peak = Math.max(peak, ++running);
				await Bun.sleep(10);
				running--;
				done++;
			}
		});
		for (let i = 0; i < 4; i++) await queue.add(crypto.randomUUID());
		await until(() => done === 4);
		expect(peak).toBe(1);
	});

	test('an idle worker takes a job at once, not at its next poll', async () => {
		const at = new Map<string, number>();
		queue = await startQueue({
			concurrency: 2,
			run: async (id) => {
				at.set(id, performance.now());
			}
		});
		const waits: number[] = [];
		for (let i = 0; i < 20; i++) {
			// The workers are back in their poll's wait (2 s) by now
			await Bun.sleep(25);
			const id = crypto.randomUUID();
			const added = performance.now();
			await queue.add(id);
			await until(() => at.has(id));
			waits.push(at.get(id)! - added);
		}
		waits.sort((a, b) => a - b);
		// A poll would make it a second on average. The median is a millisecond or two
		expect(waits[10]).toBeLessThan(50);
		expect(waits[19]).toBeLessThan(500);
	});

	test('a job taken out before its turn never runs', async () => {
		const ran: string[] = [];
		const { promise: hold, resolve: go } = Promise.withResolvers<void>();
		queue = await startQueue({
			concurrency: 1,
			run: async (id) => {
				ran.push(id);
				await hold;
			}
		});
		const [first, second, third] = [crypto.randomUUID(), crypto.randomUUID(), crypto.randomUUID()];
		await queue.add(first);
		await until(() => ran.length === 1);
		await queue.add(second);
		await queue.add(third);
		await queue.remove(second);
		go();
		await until(() => ran.length === 2);
		await Bun.sleep(30);
		expect(ran).toEqual([first, third]);
	});

	test('a job that throws is not tried again, and the next starts at once', async () => {
		const errors: string[] = [];
		const ran: string[] = [];
		const at: number[] = [];
		queue = await startQueue({
			concurrency: 1,
			run: async (id) => {
				ran.push(id);
				at.push(performance.now());
				if (ran.length === 1) throw new Error('no good');
			},
			onError: (error) => errors.push(error.message)
		});
		const [bad, next] = [crypto.randomUUID(), crypto.randomUUID()];
		await queue.add(bad);
		await queue.add(next);
		await until(() => ran.length === 2);
		await Bun.sleep(50);
		expect(ran).toEqual([bad, next]);
		expect(errors).toEqual(['no good']);
		expect(at[1] - at[0]).toBeLessThan(500);
	});

	test('nothing of a job is left when it ends', async () => {
		let done = 0;
		queue = await startQueue({
			concurrency: 2,
			run: async () => {
				done++;
			}
		});
		for (let i = 0; i < 5; i++) await queue.add(crypto.randomUUID());
		await until(() => done === 5);
		await until(async () => (await queue!.jobs()) === 0);
	});
});
