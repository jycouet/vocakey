// The engine's slots, without the model: who gets which clip, a clip whose client has gone, a thread that dies, the
// stop. The threads run the engine's own loop (slot.ts) around a transcriber that only waits (stand-in-worker.ts),
// so this runs with every `bun run test`. engine.test.ts does the same with the model, when it is there.

import { afterEach, describe, expect, test } from 'bun:test';
import fs from 'node:fs';
import path from 'node:path';
import { loadEngine } from '../../src/lib/server/stt/engine.ts';
import { serveSlot, type Answer, type Request } from '../../src/lib/server/stt/slot.ts';
import type { Engine } from '../../src/lib/server/stt/types.ts';
import { AudioError, parseAudio } from '../../src/lib/server/stt/audio.ts';
import { FLAC_FIXTURES } from '../flac-sources.ts';
import { makeWav } from '../helpers.ts';
import { STAND_IN_WORKER, standIn, standInText, type StandIn } from './stand-in-worker.ts';

const dirs: string[] = [];
const engines: Engine[] = [];
afterEach(async () => {
	for (const engine of engines.splice(0)) await engine.close();
	for (const dir of dirs.splice(0)) fs.rmSync(dir, { recursive: true, force: true });
});

async function load(settings: StandIn = {}, slots = 2): Promise<Engine> {
	const dir = standIn(settings);
	dirs.push(dir);
	const engine = await loadEngine(dir, { slots, worker: STAND_IN_WORKER });
	engines.push(engine);
	return engine;
}

/** A clip of this many seconds; the stand-in takes ten steps of 5 ms for each. */
const clip = (seconds: number): Float32Array => new Float32Array(Math.round(seconds * 16000));
/** How a call ended: its text, or what it failed with. */
const outcome = (call: Promise<string>): Promise<unknown> =>
	call.then(
		(text) => text,
		(error: unknown) => error
	);

describe('the slots', () => {
	test('each takes a clip at a time, and the rest wait in the order they came', async () => {
		const engine = await load();
		// The first takes 50 ms and the second 200: the three behind them are all through before the second is
		const lengths = [1, 4, 0.2, 0.3, 0.4];
		const texts = await Promise.all(lengths.map((seconds) => engine.transcribe(clip(seconds), { language: 'de' })));
		const threads = texts.map((text) => Number(text.at(-1)));
		expect(texts).toEqual(lengths.map((seconds, i) => standInText(Math.round(seconds * 16000), 'de', threads[i])));
		// The first two got a thread each; the rest the one that was free first, which is the first's
		expect(new Set(threads.slice(0, 2)).size).toBe(2);
		expect(threads.slice(2)).toEqual([threads[0], threads[0], threads[0]]);
	});

	test('a language that is not one of the model\'s is left to it', async () => {
		const engine = await load({}, 1);
		expect(await engine.transcribe(clip(0.1), { language: ' FR ' })).toBe(standInText(1600, 'fr', 0));
		expect(await engine.transcribe(clip(0.1), { language: 'tlh' })).toBe(standInText(1600, null, 0));
		expect(await engine.transcribe(clip(0.1))).toBe(standInText(1600, null, 0));
	});

	test('a WAV or FLAC file is converted by the thread that takes it', async () => {
		const engine = await load({}, 1);
		// 44.1 kHz stereo, 24-bit: 16 kHz mono when the transcriber gets it
		const bytes = makeWav({ rate: 44100, channels: 2, bits: 24, seconds: 1, extensible: true });
		const before = bytes.slice();
		expect(await engine.transcribe({ bytes, format: parseAudio(bytes) }, { language: 'en' })).toBe(standInText(16000, 'en', 0));
		// what the device sends, and a file with nothing in it
		const device = makeWav({ seconds: 0.5 });
		expect(await engine.transcribe({ bytes: device, format: parseAudio(device) })).toBe(standInText(8000, null, 0));
		const empty = makeWav({ rate: 48000, seconds: 0 });
		expect(await engine.transcribe({ bytes: empty, format: parseAudio(empty) })).toBe(standInText(0, null, 0));
		// the device's FLAC: 0.75 s, decoded by libFLAC on the thread
		const flac = new Uint8Array(fs.readFileSync(path.join(FLAC_FIXTURES, 'device.flac')));
		expect(await engine.transcribe({ bytes: flac, format: parseAudio(flac) })).toBe(standInText(12000, null, 0));
		// one whose last frame turns out damaged there: refused with the client's message, and the thread goes on
		const cut = flac.slice(0, flac.length - 100);
		const refused = await outcome(engine.transcribe({ bytes: cut, format: parseAudio(cut) }));
		expect(refused).toBeInstanceOf(AudioError);
		expect((refused as Error).message).toBe('The FLAC file is damaged.');
		expect(await engine.transcribe({ bytes: flac, format: parseAudio(flac) })).toBe(standInText(12000, null, 0));
		// The file stays the caller's: the thread got a copy
		expect(bytes).toEqual(before);
		// Anything else is not audio
		expect(engine.transcribe(bytes as unknown as Float32Array)).rejects.toThrow('must be a Float32Array or a WAV or FLAC file');
	});

	test('a clip aborted before its turn never starts, and one aborted before the call is refused', async () => {
		const engine = await load({}, 1);
		const client = new AbortController();
		// 8 s: 80 steps of 5 ms, so the thread is busy for 400 ms
		const first = engine.transcribe(clip(8));
		const waiting = outcome(engine.transcribe(clip(2), { signal: client.signal }));
		const after = engine.transcribe(clip(0.5));
		// the reason the caller gave is what its call fails with
		const reason = new Error('the client has gone');
		const asked = performance.now();
		client.abort(reason);
		expect(await waiting).toBe(reason);
		// at once, long before the thread is free: it held none
		expect(performance.now() - asked).toBeLessThan(200);
		expect(await outcome(engine.transcribe(clip(1), { signal: client.signal }))).toBe(reason);
		// the others are transcribed as if it had never been there
		expect(await first).toBe(standInText(128000, null, 0));
		expect(await after).toBe(standInText(8000, null, 0));
	});

	test('a clip given up while a thread has it fails when the thread has let go of it, and the slot is free then', async () => {
		// Steps of 150 ms, one for each second: the thread cannot be asked to stop while it is in one
		const engine = await load({ stepsPerSecond: 1, stepMs: 150 }, 1);
		const client = new AbortController();
		const asked = performance.now();
		const gone = outcome(engine.transcribe(clip(4), { signal: client.signal }));
		const next = engine.transcribe(clip(1));
		setTimeout(() => client.abort(), 30);
		const error = await gone;
		const heard = performance.now() - asked;
		expect(error).toBe(client.signal.reason);
		expect((error as Error).name).toBe('AbortError');
		// Not at once, while the thread is still in its step, and not after all four: when the first is done
		expect(heard).toBeGreaterThan(140);
		expect(heard).toBeLessThan(290);
		// Whoever hears of it can count on the slot: the next clip, one step long, is through a step later
		expect(await next).toBe(standInText(16000, null, 0));
		expect(performance.now() - asked - heard).toBeLessThan(290);
	});

	test('a clip given up in its last step fails all the same, though the thread had its text', async () => {
		const engine = await load({ stepsPerSecond: 1, stepMs: 100 }, 1);
		const client = new AbortController();
		const gone = outcome(engine.transcribe(clip(1), { signal: client.signal }));
		setTimeout(() => client.abort(), 30);
		expect(await gone).toBe(client.signal.reason);
		expect(await engine.transcribe(clip(0.1))).toBe(standInText(1600, null, 0));
	});

	test('a closed engine refuses: the clips in progress and waiting fail, and so does one that comes after', async () => {
		const engine = await load({}, 1);
		const pending = [engine.transcribe(clip(1)), engine.transcribe(clip(1))].map(outcome);
		await engine.close();
		for (const error of await Promise.all(pending)) expect((error as Error).message).toBe('the speech engine is closed');
		expect(engine.transcribe(clip(1))).rejects.toThrow('closed');
		// and closing again is the same close
		await engine.close();
	});

	test('a thread that dies: its clip fails, and another takes its place', async () => {
		// The first thread dies of its first clip; the one that replaces it is the second to start
		const engine = await load({ dieOnClip: [0] }, 1);
		const lost = await outcome(engine.transcribe(clip(1)));
		expect((lost as Error).message).toStartWith('transcription failed: ');
		expect(await engine.transcribe(clip(0.2))).toBe(standInText(3200, null, 1));
	});

	test('a thread that dies while another still loads: there is no engine, not one with a dead slot', async () => {
		// The first is ready at once and dies 20 ms later; the second takes 200 ms to load
		const dir = standIn({ loadMs: [0, 200], dieAfterMs: { 0: 20 } });
		dirs.push(dir);
		const loading = loadEngine(dir, { slots: 2, worker: STAND_IN_WORKER });
		loading.then((engine) => engines.push(engine), () => {});
		await expect(loading).rejects.toThrow('speech model: the worker exited');
	});

	test('a thread whose model cannot be released is ended all the same: close() is not left waiting', async () => {
		const engine = await load({ closeThrows: true }, 1);
		expect(await engine.transcribe(clip(0.1))).toBe(standInText(1600, null, 0));
		const pending = outcome(engine.transcribe(clip(1)));
		const asked = performance.now();
		await engine.close();
		expect(performance.now() - asked).toBeLessThan(1000);
		expect(((await pending) as Error).message).toBe('the speech engine is closed');
	});

	test('a model that does not load: there is no engine', async () => {
		const dir = standIn({ failLoad: [1] });
		dirs.push(dir);
		expect(loadEngine(dir, { slots: 2, worker: STAND_IN_WORKER })).rejects.toThrow('speech model: no model here');
	});
});

describe('a slot\'s thread', () => {
	/** serveSlot() on a line of the test's own: what the thread said, and a way to tell it things. */
	function thread(transcriber: Parameters<typeof serveSlot>[1]) {
		const said: Answer[] = [];
		let tell: (request: Request) => void = () => {};
		const served = serveSlot(
			{
				on: (_, listener) => {
					tell = listener;
				},
				postMessage: (answer) => void said.push(answer)
			},
			transcriber
		);
		return { said, tell: (request: Request) => tell(request), served };
	}

	test('says ready, answers each clip, and says stopped when told to stop', async () => {
		const { said, tell, served } = thread(async () => ({
			transcribe: async (pcm, language) => `${pcm.length} ${language}`,
			close: async () => {}
		}));
		await served;
		tell({ type: 'clip', id: 0, audio: clip(0.1), language: 'en' });
		await Bun.sleep(1);
		tell({ type: 'stop' });
		await Bun.sleep(1);
		expect(said).toEqual([{ type: 'ready' }, { type: 'text', text: '1600 en' }, { type: 'stopped' }]);
	});

	test('says stopped even when its model cannot be released: the engine waits for that word', async () => {
		const { said, tell, served } = thread(async () => ({
			transcribe: async () => 'text',
			close: async () => {
				throw new Error('the model would not be released');
			}
		}));
		await served;
		tell({ type: 'stop' });
		await Bun.sleep(1);
		expect(said).toEqual([{ type: 'ready' }, { type: 'stopped' }]);
	});

	test('a model that does not load is said, with the reason', async () => {
		const { said, served } = thread(async () => {
			throw new Error('no such file');
		});
		await served;
		expect(said).toEqual([{ type: 'failed', message: 'no such file' }]);
	});

	test('gives the clip in progress up when told to, and only that one', async () => {
		let asked: (() => boolean) | undefined;
		let end: (() => void) | undefined;
		const { said, tell, served } = thread(async () => ({
			transcribe: (_pcm, _language, stopped) =>
				new Promise<string>((resolve, reject) => {
					asked = stopped;
					end = () => (stopped() ? reject(new Error('stopped')) : resolve('text'));
				}),
			close: async () => {}
		}));
		await served;
		tell({ type: 'clip', id: 7, audio: clip(1), language: null });
		// An abort for a clip that is done names another: nothing is given up
		tell({ type: 'abort', id: 6 });
		expect(asked!()).toBe(false);
		tell({ type: 'abort', id: 7 });
		expect(asked!()).toBe(true);
		end!();
		await Bun.sleep(1);
		// The next clip starts afresh
		tell({ type: 'clip', id: 8, audio: clip(1), language: null });
		expect(asked!()).toBe(false);
		end!();
		await Bun.sleep(1);
		expect(said).toEqual([{ type: 'ready' }, { type: 'error', message: 'stopped' }, { type: 'text', text: 'text' }]);
	});
});
