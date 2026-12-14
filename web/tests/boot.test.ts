// The service's start: the site does not wait for the engine, and an engine that does not start is tried again.
import { afterEach, describe, expect, mock, test } from 'bun:test';
import { MockEngine } from '#lib/server/stt/mock-engine.ts';
import { sttSettings } from '#lib/server/stt/config.ts';
import { formRequest, makeWav, until } from './helpers.ts';

// The model and the engine, stood in for: the real ones download and load a model
const calls: string[] = [];
let failures = 0;
mock.module('#lib/server/stt/model.ts', () => ({
	ensureModel: async (dir: string, log?: (message: string) => void) => {
		calls.push(`ensureModel ${dir}`);
		log?.('model: checked');
		if (failures-- > 0) throw new Error('no network\nand a second line that is not for the log');
	}
}));
mock.module('#lib/server/stt/engine.ts', () => ({
	loadEngine: async (dir: string, options: { threads?: number; slots?: number }) => {
		calls.push(`loadEngine ${dir} ${JSON.stringify(options)}`);
		return new MockEngine({ text: 'From the stand-in.', cost: 0 });
	}
}));

const { sttService, startStt, stopStt } = await import('#lib/server/stt/boot.ts');

const logs: string[] = [];
const log = (message: string): void => void logs.push(message);
afterEach(async () => {
	await stopStt();
	logs.length = 0;
	calls.length = 0;
	failures = 0;
});

describe('startStt', () => {
	test('returns at once; the API answers 503 until the engine is there', async () => {
		expect(sttService()).toBeUndefined();
		const service = startStt(sttSettings({ STT_ENGINE: 'mock' }), { log });
		expect(sttService()).toBe(service);
		expect(service.health().ready).toBe(false);
		expect((await service.handle(formRequest(makeWav()), 'a')).status).toBe(503);
		await until(() => service.health().ready);
		expect((await service.handle(formRequest(makeWav()), 'a')).status).toBe(200);
		expect(logs.length).toBe(1);
		expect(logs[0]).toMatch(/^stt: ready after [\d.]+ s: mock engine, 2 at a time$/);
		// The mock needs neither the model nor the engine
		expect(calls).toEqual([]);
	});

	test('is the one service, however often it is started', async () => {
		const first = startStt(sttSettings({ STT_ENGINE: 'mock' }), { log });
		expect(startStt(sttSettings({ STT_ENGINE: 'mock', STT_SLOTS: '5' }), { log })).toBe(first);
		expect(first.config.slots).toBe(2);
	});

	test('the model is checked, then loaded with the settings', async () => {
		const settings = sttSettings({ STT_ENGINE: 'onnx', MODEL_DIR: '/data/model', STT_THREADS: '3', STT_SLOTS: '1' });
		const service = startStt(settings, { log });
		await until(() => service.health().ready);
		expect(calls).toEqual(['ensureModel /data/model', 'loadEngine /data/model {"threads":3,"slots":1}']);
		const response = await service.handle(formRequest(makeWav()), 'a');
		expect(await response.json()).toEqual({ text: 'From the stand-in.' });
		expect(logs[0]).toBe('model: checked');
		expect(logs[1]).toMatch(/^stt: ready after [\d.]+ s: onnx engine, 1 at a time$/);
	});

	test('an engine that does not start is tried again, and the API says 503 meanwhile', async () => {
		failures = 2;
		const waits: number[] = [];
		const service = startStt(sttSettings({ STT_ENGINE: 'onnx' }), {
			log,
			retrySeconds: (attempt) => {
				waits.push(attempt);
				return 0.05;
			}
		});
		await until(() => logs.some((line) => line.startsWith('stt: not started')));
		expect(service.health().ready).toBe(false);
		expect((await service.handle(formRequest(makeWav()), 'a')).status).toBe(503);
		await until(() => service.health().ready);
		expect(waits).toEqual([0, 1]);
		expect(logs.filter((line) => line.startsWith('stt:'))).toEqual([
			'stt: not started: no network; trying again in 0.05 s',
			'stt: not started: no network; trying again in 0.05 s',
			expect.stringMatching(/^stt: ready after /)
		]);
		expect(calls.filter((call) => call.startsWith('ensureModel')).length).toBe(3);
	});

	test('the first wait is 10 s, and stopping does not wait it out', async () => {
		failures = 1_000;
		const service = startStt(sttSettings({ STT_ENGINE: 'onnx' }), { log });
		await until(() => logs.some((line) => line.startsWith('stt: not started')));
		expect(logs.at(-1)).toBe('stt: not started: no network; trying again in 10 s');
		const asked = performance.now();
		await stopStt();
		expect(performance.now() - asked).toBeLessThan(1000);
		expect(sttService()).toBeUndefined();
		expect(service.health().ready).toBe(false);
	});
});
