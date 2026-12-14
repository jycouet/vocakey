// The built server with the real engine and the model, over HTTP: that the bundled server finds its worker threads,
// transcribes what a device uploads, gives a clip up when its client hangs up, and stops cleanly on SIGTERM.
//
//   STT_MODEL_DIR=.model bun test e2e/engine.test.ts      (in web/, after bun run build; scripts/stt-bench.ts
//                                                          downloads the model into .model)
//
// Skipped without STT_MODEL_DIR, or when the model is not in it (295 MB), as tests/stt/engine.test.ts is.
import { afterAll, beforeAll, describe, expect, test } from 'bun:test';
import fs from 'node:fs';
import path from 'node:path';
import { MODEL } from '#lib/server/stt/model.ts';
import { AUTH, until } from '../tests/helpers.ts';
import { FIXTURES, fixtureAudio, fixtures, reference, wordErrors } from '../tests/stt/clips.ts';
import { form, health, serve, type Site } from './site.ts';

const modelDir = process.env.STT_MODEL_DIR ? path.resolve(process.env.STT_MODEL_DIR) : undefined;
const present = modelDir !== undefined && MODEL.files.every((file) => fs.existsSync(path.join(modelDir, file.name)));
const MINUTES = 60_000;

const clips = fixtures();
const ref = reference().clips;

/** Samples as the 16 kHz mono 16-bit WAV a device uploads. */
function wavOf(pcm: Float32Array): Uint8Array<ArrayBuffer> {
	const out = new Uint8Array(44 + pcm.length * 2);
	const view = new DataView(out.buffer);
	out.set(new TextEncoder().encode('RIFF'), 0);
	view.setUint32(4, 36 + pcm.length * 2, true);
	out.set(new TextEncoder().encode('WAVEfmt '), 8);
	view.setUint32(16, 16, true);
	view.setUint16(20, 1, true);
	view.setUint16(22, 1, true);
	view.setUint32(24, 16000, true);
	view.setUint32(28, 32000, true);
	view.setUint16(32, 2, true);
	view.setUint16(34, 16, true);
	out.set(new TextEncoder().encode('data'), 36);
	view.setUint32(40, pcm.length * 2, true);
	for (let i = 0; i < pcm.length; i++) view.setInt16(44 + i * 2, Math.round(Math.max(-1, Math.min(1, pcm[i])) * 32767), true);
	return out;
}

describe.skipIf(!present)('the built server with the model', () => {
	let site: Site;
	/** 52 s of speech: long enough to be still at work when the test acts. */
	let long: Uint8Array<ArrayBuffer>;
	beforeAll(async () => {
		long = wavOf(fixtureAudio(clips.find((clip) => clip.name === 'en-long')!));
		// The estimate must not refuse the long clip on a slow machine: this is not what is tested here
		site = await serve({ STT_ENGINE: 'onnx', MODEL_DIR: modelDir as string, STT_COST_SEED: '0.2' }, MINUTES);
		await until(async () => (await health(site)).ready, 3 * MINUTES);
	}, 4 * MINUTES);
	afterAll(async () => {
		site.signal('SIGTERM');
		await site.exited;
	});

	test(
		'transcribes the clips a device would upload, as the reference has them',
		async () => {
			for (const name of ['en-samantha', 'de-anna', 'fr-thomas', 'ja-kyoko']) {
				const clip = clips.find((c) => c.name === name)!;
				const file = new Uint8Array(fs.readFileSync(path.join(FIXTURES, clip.file!)));
				// Its language named, as the device's setting does, and left to the engine
				for (const fields of [{ language: clip.language }, {}] as Record<string, string>[]) {
					const response = await fetch(site.api, { method: 'POST', headers: AUTH, body: form(file, fields) });
					expect(response.status).toBe(200);
					const { text } = (await response.json()) as { text: string };
					const expected = fields.language ? ref[name].clean : ref[name].detectedClean;
					const off = wordErrors(expected, text, true);
					expect([name, off.errors / off.words <= 0.1, text]).toEqual([name, true, text]);
				}
			}
			expect(site.log()).not.toContain('failed');
		},
		3 * MINUTES
	);

	test('silence gets an empty transcript', async () => {
		const file = new Uint8Array(fs.readFileSync(path.join(FIXTURES, 'silence.wav')));
		const response = await fetch(site.api, { method: 'POST', headers: AUTH, body: form(file) });
		expect(await response.json()).toEqual({ text: '' });
	}, MINUTES);

	test(
		'a client that hangs up: the engine gives its clip up, long before the clip would be done',
		async () => {
			// One slot, so that the next clip can only start when the one given up has let go of it
			const one = await serve({ STT_ENGINE: 'onnx', MODEL_DIR: modelDir as string, STT_SLOTS: '1', STT_COST_SEED: '0.2' }, MINUTES);
			try {
				await until(async () => (await health(one)).ready, 3 * MINUTES);
				const short = new Uint8Array(fs.readFileSync(path.join(FIXTURES, 'en-samantha.wav')));
				const post = (wav: Uint8Array<ArrayBuffer>, signal?: AbortSignal): Promise<Response> =>
					fetch(one.api, { method: 'POST', headers: AUTH, body: form(wav, { language: 'en' }), signal });
				// The first run of a model is slower than the rest
				expect((await post(short)).status).toBe(200);

				// How long the long clip takes when nobody hangs up
				let asked = performance.now();
				const whole = await post(long);
				expect(whole.status).toBe(200);
				const full = performance.now() - asked;
				const { text } = (await whole.json()) as { text: string };
				const off = wordErrors(ref['en-long'].clean, text, true);
				expect(off.errors / off.words).toBeLessThanOrEqual(0.1);

				const leaving = new AbortController();
				const left = post(long, leaving.signal).catch((error: Error) => error.name);
				await until(async () => (await health(one)).running === 1, MINUTES);
				asked = performance.now();
				leaving.abort();
				expect(await left).toBe('AbortError');
				// The job is the server's until the engine has let go of it, at the model's next step
				await until(async () => (await health(one)).running === 0, MINUTES);
				// and the slot is free then: a short clip is through long before the long one, had it gone on,
				// would have let it start
				const next = await post(short);
				expect(next.status).toBe(200);
				expect(performance.now() - asked).toBeLessThan(full * 0.8);
				expect(one.log()).not.toContain('failed');
			} finally {
				one.signal('SIGTERM');
				expect(await one.exited).toBe(0);
			}
		},
		8 * MINUTES
	);

	test(
		'SIGTERM while it transcribes: the request gets 503 at once, and the process ends by itself',
		async () => {
			const underWay = fetch(site.api, { method: 'POST', headers: AUTH, body: form(long) });
			await until(async () => (await health(site)).running === 1, MINUTES);
			const asked = performance.now();
			site.signal('SIGTERM');
			const response = await underWay;
			expect(response.status).toBe(503);
			expect(performance.now() - asked).toBeLessThan(2000);
			// Its threads end between two runs of the model: some seconds at most, and then the exit is a clean one
			expect(await site.exited).toBe(0);
			expect(performance.now() - asked).toBeLessThan(30_000);
			const log = site.log();
			expect(log).not.toContain('failed');
			expect(log).not.toMatch(/panic|Segmentation|crash/i);
		},
		3 * MINUTES
	);
});
