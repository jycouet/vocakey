// The transcription service with the mock engine: the form, the answers, the errors, the queue, the refusals.
import { afterEach, describe, expect, test } from 'bun:test';
import { MockEngine, MOCK_TEXT, type MockEngineOptions } from '#lib/server/stt/mock-engine.ts';
import { SttService, type SttConfig } from '#lib/server/stt/service.ts';
import type { TranscribeOptions } from '#lib/server/stt/types.ts';
import { acceptedKeys, VOCAKEY_KEY_B64 } from '#lib/server/stt/key.ts';
import { API, AUTH, deviceBody, deviceRequest, formRequest, KEY, makeWav, slowRequest, until } from './helpers.ts';

const logs: string[] = [];
let service: SttService | undefined;
afterEach(async () => {
	await service?.stop();
	service = undefined;
	logs.length = 0;
});

async function start(config: Partial<SttConfig> = {}, mock: MockEngineOptions = {}): Promise<{ s: SttService; engine: MockEngine }> {
	const engine = new MockEngine({ cost: 0, ...mock });
	const s = new SttService(config, { log: (message) => logs.push(message) });
	await s.start();
	s.setEngine(engine);
	service = s;
	return { s, engine };
}

const ONE_SECOND = makeWav({ seconds: 1 });

/** The error a response carries, with its status. */
async function errorOf(response: Response): Promise<{ status: number; message: string; type: string; code: string }> {
	expect(response.headers.get('content-type')).toStartWith('application/json');
	expect(response.headers.get('cache-control')).toBe('no-store');
	const body = (await response.json()) as { error: Record<string, string> };
	expect(Object.keys(body)).toEqual(['error']);
	expect(Object.keys(body.error)).toEqual(['message', 'type', 'code']);
	for (const value of Object.values(body.error)) expect(typeof value).toBe('string');
	// The device shows it on a small screen
	expect(body.error.message.length).toBeLessThanOrEqual(60);
	return { status: response.status, ...(body.error as { message: string; type: string; code: string }) };
}

describe('the answer', () => {
	test("the device's own request, byte for byte", async () => {
		const seen: { samples: number; options?: TranscribeOptions }[] = [];
		const { s } = await start({}, { onStart: (pcm, options) => seen.push({ samples: pcm.length, options }) });
		const response = await s.handle(deviceRequest(makeWav({ seconds: 2 }), 'de'), '192.0.2.1');
		expect(response.status).toBe(200);
		expect(response.headers.get('content-type')).toStartWith('application/json');
		expect(response.headers.get('cache-control')).toBe('no-store');
		expect(await response.json()).toEqual({ text: MOCK_TEXT });
		expect(seen.length).toBe(1);
		expect(seen[0].samples).toBe(32000);
		expect(seen[0].options?.language).toBe('de');
	});

	test('json is the default; model, prompt and temperature are ignored', async () => {
		const { s } = await start({}, { text: 'Hello there.' });
		const fields = { model: 'gpt-4o-transcribe', prompt: 'VocaKey', temperature: '0.3', stream: 'false' };
		const response = await s.handle(formRequest(ONE_SECOND, fields), 'a');
		expect(response.status).toBe(200);
		expect(await response.json()).toEqual({ text: 'Hello there.' });
	});

	test('text', async () => {
		const { s } = await start({}, { text: 'Hello there.' });
		const response = await s.handle(formRequest(ONE_SECOND, { response_format: 'text' }), 'a');
		expect(response.status).toBe(200);
		expect(response.headers.get('content-type')).toBe('text/plain; charset=utf-8');
		expect(await response.text()).toBe('Hello there.\n');
	});

	test('verbose_json has the length, and the language when it was given', async () => {
		const { s } = await start({}, { text: 'Bonjour.' });
		const wav = makeWav({ seconds: 1.5 });
		const fields = { response_format: 'verbose_json' };
		const plain = await s.handle(formRequest(wav, fields), 'a');
		expect(await plain.json()).toEqual({ task: 'transcribe', duration: 1.5, text: 'Bonjour.' });
		const french = await s.handle(formRequest(wav, { ...fields, language: 'fr' }), 'a');
		expect(await french.json()).toEqual({ task: 'transcribe', language: 'fr', duration: 1.5, text: 'Bonjour.' });
	});

	test('the language goes to the engine when it is one of its own, and is left out otherwise', async () => {
		const seen: (string | undefined)[] = [];
		const { s } = await start({}, { onStart: (_, options) => seen.push(options?.language) });
		for (const language of ['en', 'PT', 'en-US', 'zh_CN', ' ja ', 'sv', 'auto', 'english', '']) {
			const response = await s.handle(formRequest(ONE_SECOND, { language }), 'a');
			expect(response.status).toBe(200);
		}
		expect(seen).toEqual(['en', 'pt', 'en', 'zh', 'ja', undefined, undefined, undefined, undefined]);
	});

	test('the recording goes to the engine as it was uploaded: converting it is the engine\'s work, on its threads', async () => {
		const s = new SttService({}, { log: (message) => logs.push(message) });
		service = s;
		await s.start();
		const given: unknown[] = [];
		s.setEngine({
			transcribe: async (audio) => {
				given.push(audio);
				return 'Heard.';
			},
			close: async () => {}
		});
		// A second at 44.1 kHz in stereo: 61 ms to make 16 kHz mono of it, were it done here
		const wav = makeWav({ rate: 44100, channels: 2, seconds: 1 });
		const response = await s.handle(formRequest(wav), 'a');
		expect(await response.json()).toEqual({ text: 'Heard.' });
		expect(given.length).toBe(1);
		const { bytes, wav: header } = given[0] as { bytes: Uint8Array; wav: Record<string, number> };
		expect(bytes).toEqual(wav);
		expect(header).toMatchObject({ sampleRate: 44100, channels: 2, frames: 44100 });
	});

	test('any PCM WAV: it reaches the engine as 16 kHz mono', async () => {
		const seen: number[] = [];
		const { s } = await start({}, { onStart: (pcm) => seen.push(pcm.length) });
		const wavs = [
			makeWav({ rate: 44100, channels: 2, bits: 24, seconds: 1, extensible: true }),
			makeWav({ rate: 8000, bits: 8, seconds: 1 }),
			makeWav({ rate: 48000, float: true, channels: 2, seconds: 0.5 })
		];
		for (const wav of wavs) expect((await s.handle(formRequest(wav), 'a')).status).toBe(200);
		expect(seen).toEqual([16000, 16000, 8000]);
	});
});

describe('errors', () => {
	test('before the model is loaded: 503', async () => {
		const s = new SttService({}, { log: () => {} });
		service = s;
		expect(s.health()).toEqual({ ready: false, running: 0, waiting: 0 });
		const early = await s.handle(formRequest(ONE_SECOND), 'a');
		expect(await errorOf(early)).toEqual({
			status: 503,
			message: 'VocaKey server is starting. Try again soon.',
			type: 'server_error',
			code: 'not_ready'
		});
		expect(early.headers.get('retry-after')).toBe('15');
		// The queue alone is not enough
		await s.start();
		expect((await s.handle(formRequest(ONE_SECOND), 'a')).status).toBe(503);
		s.setEngine(new MockEngine({ cost: 0 }));
		expect(s.health().ready).toBe(true);
		expect((await s.handle(formRequest(ONE_SECOND), 'a')).status).toBe(200);
	});

	test('not a form', async () => {
		const { s } = await start();
		const json = new Request(API, { method: 'POST', body: '{"file":"x"}', headers: { ...AUTH, 'content-type': 'application/json' } });
		expect(await errorOf(await s.handle(json, 'a'))).toMatchObject({
			status: 400,
			type: 'invalid_request_error',
			code: 'not_multipart'
		});
		const bare = new Request(API, { method: 'POST', body: ONE_SECOND, headers: { ...AUTH, 'content-type': 'audio/wav' } });
		expect((await errorOf(await s.handle(bare, 'a'))).status).toBe(400);
		const none = new Request(API, { method: 'POST', headers: AUTH });
		expect((await errorOf(await s.handle(none, 'a'))).status).toBe(400);
	});

	test('a form that cannot be read', async () => {
		const { s } = await start();
		const broken = new Request(API, {
			method: 'POST',
			body: 'this is no multipart body',
			headers: { ...AUTH, 'content-type': 'multipart/form-data; boundary=xyz' }
		});
		expect(await errorOf(await s.handle(broken, 'a'))).toMatchObject({ status: 400, type: 'invalid_request_error' });
	});

	test('no file, or a file that is a text field', async () => {
		const { s } = await start();
		expect(await errorOf(await s.handle(formRequest(null, { model: 'x' }), 'a'))).toMatchObject({
			status: 400,
			code: 'missing_file'
		});
		expect(await errorOf(await s.handle(formRequest(null, { file: 'RIFF' }), 'a'))).toMatchObject({
			status: 400,
			code: 'unsupported_audio'
		});
	});

	test('not a WAV: 400, and it says that only WAV is accepted', async () => {
		const { s, engine } = await start();
		const mp3 = new Uint8Array([0x49, 0x44, 0x33, 3, 0, 0, 0, 0, 0, 0, 0xff, 0xfb, 0x90, 0x00, 1, 2, 3, 4]);
		const ogg = new TextEncoder().encode('OggS\u0000\u0002\u0000\u0000\u0000\u0000\u0000\u0000 opus');
		for (const bytes of [mp3, ogg, new Uint8Array(0)]) {
			const error = await errorOf(await s.handle(formRequest(bytes, {}, { filename: 'audio.mp3' }), 'a'));
			expect(error).toEqual({
				status: 400,
				message: 'Only WAV audio is accepted.',
				type: 'invalid_request_error',
				code: 'unsupported_audio'
			});
		}
		const adpcm = makeWav();
		new DataView(adpcm.buffer).setUint16(20, 2, true);
		const compressed = await errorOf(await s.handle(formRequest(adpcm), 'a'));
		expect(compressed).toMatchObject({ status: 400, message: 'Only uncompressed PCM WAV audio is accepted.' });
		expect(engine.peak).toBe(0);
	});

	test('a WAV at a rate that is not taken: 400, which says the rates that are', async () => {
		const { s, engine } = await start();
		for (const rate of [4000, 96000, 383_999]) {
			const wav = makeWav({ seconds: 0.01 });
			new DataView(wav.buffer).setUint32(24, rate, true);
			expect(await errorOf(await s.handle(formRequest(wav), 'a'))).toEqual({
				status: 400,
				message: "The WAV file's sample rate must be 8 to 48 kHz.",
				type: 'invalid_request_error',
				code: 'unsupported_audio'
			});
		}
		expect(engine.peak).toBe(0);
	});

	test('a WAV with no audio in it', async () => {
		const { s } = await start();
		const error = await errorOf(await s.handle(formRequest(makeWav({ seconds: 0 })), 'a'));
		expect(error).toMatchObject({ status: 400, code: 'empty_audio' });
	});

	test('a response_format it does not have', async () => {
		const { s, engine } = await start();
		for (const response_format of ['srt', 'vtt', 'diarized_json', 'JSON']) {
			const error = await errorOf(await s.handle(formRequest(ONE_SECOND, { response_format }), 'a'));
			expect(error).toMatchObject({ status: 400, code: 'unsupported_response_format' });
		}
		expect(engine.peak).toBe(0);
	});

	test('a recording too long: 413', async () => {
		const { s, engine } = await start();
		// The longest the device records is let in
		expect((await s.handle(formRequest(makeWav({ seconds: 120 })), 'a')).status).toBe(200);
		const error = await errorOf(await s.handle(formRequest(makeWav({ seconds: 120.5 })), 'a'));
		expect(error).toEqual({
			status: 413,
			message: 'Recording too long: 120 seconds at most.',
			type: 'invalid_request_error',
			code: 'audio_too_long'
		});
		// A low rate gets many seconds into few bytes
		const slow = await s.handle(formRequest(makeWav({ rate: 8000, bits: 8, seconds: 130 })), 'a');
		expect(slow.status).toBe(413);
		expect(engine.peak).toBe(1);
	});

	test('an upload too large: 413, by its Content-Length unseen, or by its size', async () => {
		const { s } = await start({ maxBodyBytes: 100_000 });
		// By what it says its length is: the body is not even looked at, or this one would be a form that cannot be read
		const said = new Request(API, {
			method: 'POST',
			body: new Uint8Array(128_000),
			headers: { ...AUTH, 'content-type': 'multipart/form-data; boundary=x', 'content-length': '128000' }
		});
		expect(await errorOf(await s.handle(said, 'a'))).toEqual({
			status: 413,
			message: 'Recording too large: 0.1 MB at most.',
			type: 'invalid_request_error',
			code: 'audio_too_large'
		});
		// It was read to its end all the same, and thrown away: the answer must not cut a client off mid-upload
		expect(said.bodyUsed).toBe(true);
		// No Content-Length (a chunked upload)
		const unsaid = await s.handle(formRequest(makeWav({ seconds: 4 })), 'a');
		expect((await errorOf(unsaid)).code).toBe('audio_too_large');
		expect((await s.handle(formRequest(makeWav({ seconds: 3 })), 'a')).status).toBe(200);
	});

	test('an upload too large by what is not the recording: 413 all the same', async () => {
		const { s, engine } = await start({ maxBodyBytes: 5000 });
		// The recording is 3,244 bytes. A field nobody reads makes the upload 9,000, with no Content-Length to say so
		const small = makeWav({ seconds: 0.1 });
		const padded = await s.handle(formRequest(small, { prompt: 'x'.repeat(6000) }), 'a');
		expect((await errorOf(padded)).code).toBe('audio_too_large');
		expect(engine.peak).toBe(0);
		expect((await s.handle(formRequest(small, { prompt: 'x'.repeat(600) }), 'a')).status).toBe(200);
	});

	test('a form with more fields than any client sends: 400, before it is taken apart', async () => {
		const { s, engine } = await start();
		const many = Object.fromEntries(Array.from({ length: 40 }, (_, i) => [`field${i}`, 'x']));
		expect(await errorOf(await s.handle(formRequest(ONE_SECOND, many), 'a'))).toEqual({
			status: 400,
			message: 'The form has too many fields.',
			type: 'invalid_request_error',
			code: 'too_many_fields'
		});
		expect(engine.peak).toBe(0);
		// Every field OpenAI's request has, and then some, is few enough
		const all = Object.fromEntries(
			['model', 'language', 'prompt', 'response_format', 'temperature', 'stream', 'chunking_strategy', 'include[]']
				.concat(Array.from({ length: 20 }, (_, i) => `known_speaker_names[${i}]`))
				.map((name) => [name, name === 'response_format' ? 'json' : 'x'])
		);
		expect((await s.handle(formRequest(ONE_SECOND, all), 'a')).status).toBe(200);
		// The boundary may be in quotes
		const { body, contentType } = deviceBody(ONE_SECOND);
		const quoted = contentType.replace(/boundary=(.+)$/, 'boundary="$1"');
		const request = new Request(API, { method: 'POST', body, headers: { ...AUTH, 'content-type': quoted } });
		expect((await s.handle(request, 'a')).status).toBe(200);
	});

	test('the engine fails: 500, once, and the next request is served', async () => {
		let calls = 0;
		const { s } = await start(
			{},
			{
				onStart: () => {
					if (++calls === 1) throw new Error('the engine fell over');
				}
			}
		);
		const error = await errorOf(await s.handle(formRequest(ONE_SECOND), 'a'));
		expect(error).toEqual({
			status: 500,
			message: 'Transcription failed. Try again.',
			type: 'server_error',
			code: 'transcription_failed'
		});
		expect(calls).toBe(1);
		expect((await s.handle(formRequest(ONE_SECOND), 'a')).status).toBe(200);
		expect(calls).toBe(2);
		expect(s.health()).toEqual({ ready: true, running: 0, waiting: 0 });
		expect(logs).toEqual(['stt: a transcription failed: the engine fell over']);
	});
});

describe('the queue', () => {
	test('two at a time, the rest wait, in the order they came', async () => {
		const order: number[] = [];
		const { s, engine } = await start({ slots: 2 }, { minMs: 250, onStart: (pcm) => order.push(pcm.length) });
		// Each of a different length, to tell them apart, and each from another address
		const lengths = [0.5, 0.6, 0.7, 0.8, 0.9, 1.0];
		const responses: Promise<Response>[] = [];
		for (const [i, seconds] of lengths.entries()) {
			responses.push(s.handle(formRequest(makeWav({ seconds })), `client-${i}`));
			await Bun.sleep(1);
		}
		await until(() => s.health().running === 2 && s.health().waiting === 4);
		expect(engine.running).toBe(2);
		for (const response of await Promise.all(responses)) expect(response.status).toBe(200);
		expect(order).toEqual(lengths.map((seconds) => seconds * 16000));
		expect(engine.peak).toBe(2);
		expect(s.health()).toEqual({ ready: true, running: 0, waiting: 0 });
	});

	test('as many at a time as it has slots', async () => {
		const { s, engine } = await start({ slots: 3 }, { minMs: 40 });
		const responses = Array.from({ length: 7 }, (_, i) => s.handle(formRequest(ONE_SECOND), `client-${i}`));
		for (const response of await Promise.all(responses)) expect(response.status).toBe(200);
		expect(engine.peak).toBe(3);
	});

	test('is kept in memory', async () => {
		const { s } = await start();
		expect(await s.queueFile()).toBe('');
	});

	test('what a second of audio costs is measured from the jobs that finished', async () => {
		const { s } = await start({ costSeed: 0.08 }, { cost: 0.02 });
		expect(s.cost).toBe(0.08);
		// Each takes some 40 ms for 2 s of audio. The first moves the estimate by the most one measurement may
		await s.handle(formRequest(makeWav({ seconds: 2 })), 'a');
		expect(s.cost).toBeCloseTo(0.072, 4);
		for (let i = 0; i < 14; i++) await s.handle(formRequest(makeWav({ seconds: 2 })), 'a');
		expect(s.cost).toBeLessThan(0.06);
		expect(s.cost).toBeGreaterThan(0.015);
	});

	test('recordings too short to hold a word are not measured: they cannot talk the estimate down', async () => {
		const { s, engine } = await start({ costSeed: 0.3 });
		// 50 ms each, answered in no time: counted, 25 of them made a second of audio cost 0.001 s
		for (let i = 0; i < 25; i++) expect((await s.handle(formRequest(makeWav({ seconds: 0.05 })), 'a')).status).toBe(200);
		for (let i = 0; i < 5; i++) expect((await s.handle(formRequest(makeWav({ seconds: 0.9 })), 'a')).status).toBe(200);
		expect(engine.peak).toBe(1);
		expect(s.cost).toBe(0.3);
	});

	test('a few slow transcriptions cannot shut an idle server', async () => {
		// The host is busy: a second of audio takes half a second, where 0.06 s was expected and 0.2 s is the deadline
		const { s } = await start({ costSeed: 0.06, deadlineSeconds: 0.2 }, { cost: 0.5 });
		for (let i = 0; i < 2; i++) expect((await s.handle(formRequest(ONE_SECOND), 'a')).status).toBe(200);
		// Each moved the estimate by a fifth at most. Taken as they came (0.5), they made it 0.22: past the deadline
		// for any recording at all, on a server with nothing to do, and for good
		expect(s.cost).toBeCloseTo(0.06 * 1.2 * 1.2, 3);
		expect(s.health()).toEqual({ ready: true, running: 0, waiting: 0 });
		expect((await s.handle(formRequest(makeWav({ seconds: 0.2 })), 'a')).status).toBe(200);
	});
});

describe('one address', () => {
	test('has two requests in flight at most: the third gets 429', async () => {
		const { s, engine } = await start({ slots: 2 }, { minMs: 80 });
		const first = s.handle(formRequest(ONE_SECOND), '198.51.100.7');
		const second = s.handle(formRequest(ONE_SECOND), '198.51.100.7');
		const third = await s.handle(formRequest(ONE_SECOND), '198.51.100.7');
		expect(await errorOf(third)).toEqual({
			status: 429,
			message: 'Too many recordings at once. Wait for one to finish.',
			type: 'rate_limit_error',
			code: 'rate_limit_exceeded'
		});
		expect(third.headers.get('retry-after')).toBe('2');
		// Another address is not held back by it
		const other = s.handle(formRequest(ONE_SECOND), '198.51.100.8');
		expect((await first).status).toBe(200);
		expect((await second).status).toBe(200);
		expect((await other).status).toBe(200);
		// And once its own are done, it is welcome again
		expect((await s.handle(formRequest(ONE_SECOND), '198.51.100.7')).status).toBe(200);
		expect(engine.peak).toBe(2);
	});

	test('the limit can be changed, and counts a request that is refused for only as long as it takes', async () => {
		const { s } = await start({ perAddress: 1 }, { minMs: 50 });
		const first = s.handle(formRequest(ONE_SECOND), 'a');
		expect((await s.handle(formRequest(ONE_SECOND), 'a')).status).toBe(429);
		expect((await first).status).toBe(200);
		// A bad request held its place only until it was answered
		expect((await s.handle(formRequest(null), 'a')).status).toBe(400);
		expect((await s.handle(formRequest(ONE_SECOND), 'a')).status).toBe(200);
	});

	test('a client that leaves while its recording is transcribed: the engine gives it up, and its place is free', async () => {
		const { s, engine } = await start({ perAddress: 1, costSeed: 0.5 }, { minMs: 400 });
		const leaving = new AbortController();
		const asked = performance.now();
		const left = s.handle(formRequest(ONE_SECOND, {}, { signal: leaving.signal }), 'a');
		await until(() => engine.running === 1);
		leaving.abort();
		expect((await left).status).toBe(499);
		// Given up at once, not at the end of the 400 ms the engine would have taken
		await until(() => s.health().running === 0 && engine.running === 0);
		expect(performance.now() - asked).toBeLessThan(300);
		// Its address is free again, and what it left behind is neither a failure nor a measurement
		expect((await s.handle(formRequest(ONE_SECOND), 'a')).status).toBe(200);
		expect(logs).toEqual([]);
		s.summarise();
		expect(logs[0]).toContain('1 transcribed');
		expect(logs[0]).toContain('0 failed, 1 left');
		expect(engine.peak).toBe(1);
	});

	test('the engine is given the request\'s signal', async () => {
		const seen: (AbortSignal | undefined)[] = [];
		const { s } = await start({}, { onStart: (_, options) => seen.push(options?.signal) });
		const request = formRequest(ONE_SECOND, { language: 'en' });
		expect((await s.handle(request, 'a')).status).toBe(200);
		expect(seen).toEqual([request.signal]);
	});
});

describe('a client that goes away', () => {
	test('while it waits: its job leaves the queue and is never started', async () => {
		const started: number[] = [];
		const { s } = await start({ slots: 1 }, { minMs: 300, onStart: (pcm) => started.push(pcm.length) });
		const first = s.handle(formRequest(makeWav({ seconds: 1 })), 'a');
		await until(() => s.health().running === 1);
		const leaving = new AbortController();
		const second = s.handle(formRequest(makeWav({ seconds: 2 }), {}, { signal: leaving.signal }), 'b');
		const third = s.handle(formRequest(makeWav({ seconds: 3 })), 'c');
		await until(() => s.health().waiting === 2);
		leaving.abort();
		expect((await second).status).toBe(499);
		expect(s.health()).toEqual({ ready: true, running: 1, waiting: 1 });
		// Its address is free again at once
		const again = s.handle(formRequest(makeWav({ seconds: 4 })), 'b');
		for (const response of [await first, await third, await again]) expect(response.status).toBe(200);
		expect(started).toEqual([16000, 48000, 64000]);
	});

	test('while its recording is transcribed: the job keeps its slot and its address until the engine has let go', async () => {
		// The engine takes 600 ms to let go of a clip, as the real one does that is in the middle of a model run
		const started: number[] = [];
		const { s, engine } = await start(
			{ slots: 1, perAddress: 1, costSeed: 0.05 },
			{ cost: 0.05, letGoMs: 600, onStart: () => started.push(performance.now()) }
		);
		const leaving = new AbortController();
		const left = s.handle(formRequest(makeWav({ seconds: 20 }), {}, { signal: leaving.signal }), 'a');
		await until(() => engine.running === 1);
		const gone = performance.now();
		leaving.abort();
		// The client is answered at once (nobody reads it)
		expect((await left).status).toBe(499);
		expect(performance.now() - gone).toBeLessThan(300);
		// but the job is still there, and so is its address's place
		expect(s.health()).toEqual({ ready: true, running: 1, waiting: 0 });
		expect((await s.handle(formRequest(ONE_SECOND), 'a')).status).toBe(429);
		// The next job waits in the queue, where it is seen, and starts when the engine has let go
		const next = s.handle(formRequest(ONE_SECOND), 'b');
		await until(() => s.health().waiting === 1);
		expect(s.health().running).toBe(1);
		expect((await next).status).toBe(200);
		expect(started.length).toBe(2);
		expect(started[1] - gone).toBeGreaterThan(550);
		expect(engine.peak).toBe(1);
		expect((await s.handle(formRequest(ONE_SECOND), 'a')).status).toBe(200);
		// What the next job took is its own 50 ms, not the 600 ms before it: of the two that were transcribed, each
		// took 0.1 s when rounded, where the wait counted in would make it 0.4
		s.summarise();
		expect(logs[0]).toContain('2 transcribed');
		expect(Number(logs[0].match(/and took ([\d.]+) s/)?.[1])).toBeLessThanOrEqual(0.2);
		expect(logs[0]).toContain('0 failed, 1 left');
	});

	test('before it has sent its form', async () => {
		const { s, engine } = await start();
		const leaving = new AbortController();
		leaving.abort();
		const response = await s.handle(formRequest(ONE_SECOND, {}, { signal: leaving.signal }), 'a');
		expect(response.status).toBe(499);
		expect(engine.peak).toBe(0);
		expect(s.health()).toEqual({ ready: true, running: 0, waiting: 0 });
		expect((await s.handle(formRequest(ONE_SECOND), 'a')).status).toBe(200);
	});
});

describe('refusing early', () => {
	// The engine here is fast; the estimate is not. A second of audio is said to cost 10 s, so a 2 s recording is
	// expected to take 20 s, and the deadline is 50 s.
	const config = { slots: 2, costSeed: 10, deadlineSeconds: 50 };
	const two = (): Request => formRequest(makeWav({ seconds: 2 }));

	test('a recording that would be done too late gets 503 at once, and is not queued', async () => {
		const { s, engine } = await start(config, { minMs: 500 });
		const running = [s.handle(two(), 'a'), s.handle(two(), 'b')];
		await until(() => s.health().running === 2);
		// Both slots are free in 20 s. One more would start then and be done at 40 s, and so would a second
		const waiting = [s.handle(two(), 'c'), s.handle(two(), 'd')];
		await until(() => s.health().waiting === 2);
		// The next would start at 40 s and be done at 60 s
		// At once: long before anything ahead of it is done
		const asked = performance.now();
		const refused = await s.handle(two(), 'e');
		expect(performance.now() - asked).toBeLessThan(250);
		expect(await errorOf(refused)).toEqual({
			status: 503,
			message: 'VocaKey server is busy. Try again soon.',
			type: 'server_error',
			code: 'server_busy'
		});
		// Some 10 s too late
		expect(Number(refused.headers.get('retry-after'))).toBeGreaterThanOrEqual(9);
		expect(Number(refused.headers.get('retry-after'))).toBeLessThanOrEqual(11);
		expect(s.health()).toEqual({ ready: true, running: 2, waiting: 2 });
		// A short one still fits: it starts at 40 s and takes 1 s x 10
		const short = s.handle(formRequest(makeWav({ seconds: 0.5 })), 'f');
		for (const response of await Promise.all([...running, ...waiting, short])) expect(response.status).toBe(200);
		expect(engine.peak).toBe(2);
	});

	test('requests that come at the same moment are counted one by one: none is let in on the same count as another', async () => {
		// Each is expected to take 30 s, so two can make the 50 s deadline, a slot each, and no third
		const { s, engine } = await start(config, { minMs: 200 });
		const three = makeWav({ seconds: 3 });
		const responses = await Promise.all(Array.from({ length: 10 }, (_, i) => s.handle(formRequest(three), `client-${i}`)));
		expect(responses.map((response) => response.status).sort()).toEqual([200, 200, ...new Array<number>(8).fill(503)]);
		expect(engine.peak).toBe(2);
	});

	test('a recording too long for the deadline by itself is refused even when nothing else runs', async () => {
		const { s, engine } = await start(config);
		// 6 s x 10 = 60 s
		const refused = await s.handle(formRequest(makeWav({ seconds: 6 })), 'a');
		expect((await errorOf(refused)).code).toBe('server_busy');
		expect((await s.handle(formRequest(makeWav({ seconds: 4 })), 'a')).status).toBe(200);
		expect(engine.peak).toBe(1);
	});

	test('when not even an empty recording could make it, the upload is not looked at', async () => {
		// The long recording is let in while a second of audio is thought to cost 0.1 s: 8.6 s of work, after the
		// short one's 0.1 s. Then the short one finishes and shows that it costs more (0.4 s, which counts as 0.2
		// and makes the estimate 0.12). The long one is started all the same, being hardly late; under way, it now
		// looks like 10.3 s, past the 10 s deadline
		const { s } = await start({ slots: 1, costSeed: 0.1, deadlineSeconds: 10 }, { minMs: 400 });
		const recording = makeWav({ seconds: 86 });
		const short = s.handle(formRequest(ONE_SECOND), 'x');
		await until(() => s.health().running === 1);
		const long = s.handle(formRequest(recording), 'a');
		await until(() => s.health().waiting === 1);
		expect((await short).status).toBe(200);
		await until(() => s.health().running === 1);
		expect(s.cost).toBeCloseTo(0.12, 3);

		// Not a form that can be read: had it been looked at, the answer would be 400
		const upload = new Request(API, {
			method: 'POST',
			body: 'no form at all',
			headers: { ...AUTH, 'content-type': 'multipart/form-data; boundary=x' }
		});
		const refused = await s.handle(upload, 'c');
		expect((await errorOf(refused)).code).toBe('server_busy');
		// Read to its end and thrown away, so that the client is not cut off while it sends
		expect(upload.bodyUsed).toBe(true);
		expect((await long).status).toBe(200);
	});
});

describe('a deadline that passes', () => {
	// The estimate lets everything in (a second of audio is said to cost next to nothing); the engine then takes 600 ms
	const config = { slots: 1, costSeed: 0.001, deadlineSeconds: 0.25 };

	test('while the job still waits: 503 then, and the job is never started', async () => {
		const started: number[] = [];
		const { s } = await start(config, { minMs: 600, onStart: (pcm) => started.push(pcm.length) });
		const first = s.handle(formRequest(makeWav({ seconds: 1 })), 'a');
		await until(() => s.health().running === 1);
		const asked = performance.now();
		const late = await s.handle(formRequest(makeWav({ seconds: 2 })), 'b');
		const waited = performance.now() - asked;
		expect(await errorOf(late)).toMatchObject({ status: 503, code: 'server_busy' });
		// At its deadline, 250 ms after it came, and long before the first is done
		expect(waited).toBeGreaterThan(200);
		expect(waited).toBeLessThan(500);
		// It left the queue: only the first is there, still at work
		expect(s.health()).toEqual({ ready: true, running: 1, waiting: 0 });
		// The first was let in and started in time, so it is answered, late as it is
		expect((await first).status).toBe(200);
		await Bun.sleep(30);
		expect(started).toEqual([16000]);
		expect(s.health()).toEqual({ ready: true, running: 0, waiting: 0 });
	});

	test('a job whose turn comes too late to be done in time is not started: 503 then, before its deadline', async () => {
		// A second of audio is taken to cost 0.1 s, and the deadline is one second. The engine takes 300 ms a clip
		const started: number[] = [];
		const { s } = await start(
			{ slots: 1, costSeed: 0.1, deadlineSeconds: 1 },
			{ minMs: 300, onStart: (pcm) => started.push(pcm.length) }
		);
		const recording = makeWav({ seconds: 8 });
		const first = s.handle(formRequest(ONE_SECOND), 'a');
		await until(() => s.health().running === 1);
		// 8 s of audio: 0.8 s of work, after the first one's 0.1 s. It is let in
		const asked = performance.now();
		const second = s.handle(formRequest(recording), 'b');
		await until(() => s.health().waiting === 1);
		// The first takes 300 ms, not 100, which makes a second of audio cost 0.12 s: the second's turn comes at
		// 300 ms, and it would be done at 1.26 s
		const late = await second;
		const waited = performance.now() - asked;
		expect(await errorOf(late)).toMatchObject({ status: 503, code: 'server_busy' });
		// It hears at its turn, not at its deadline, and no work was done for it
		expect(waited).toBeGreaterThan(200);
		expect(waited).toBeLessThan(900);
		expect((await first).status).toBe(200);
		await Bun.sleep(30);
		expect(started).toEqual([16000]);
		expect(s.health()).toEqual({ ready: true, running: 0, waiting: 0 });
	});

	test('a job whose turn comes a little late is started all the same', async () => {
		// As above, with a deadline of 5 s and 41 s of audio: at its turn, at 0.3 s, it is expected to take
		// 41 x 0.12 = 4.9 s and so to be done at 5.2 s. That is within a tenth of the deadline: the estimate is
		// only an estimate, and the client waits a little longer than the deadline
		const { s } = await start({ slots: 1, costSeed: 0.1, deadlineSeconds: 5 }, { minMs: 300 });
		const recording = makeWav({ seconds: 41 });
		const first = s.handle(formRequest(ONE_SECOND), 'a');
		await until(() => s.health().running === 1);
		const second = s.handle(formRequest(recording), 'b');
		expect((await second).status).toBe(200);
		expect((await first).status).toBe(200);
	});

	test('while the job is at work: it is waited for', async () => {
		const { s } = await start(config, { minMs: 600 });
		const asked = performance.now();
		const response = await s.handle(formRequest(ONE_SECOND), 'a');
		expect(response.status).toBe(200);
		expect(performance.now() - asked).toBeGreaterThan(590);
	});
});

describe('the log', () => {
	test('gets counts and timings, and nothing of any request', async () => {
		const transcript = 'Meet me at the old bridge at nine.';
		const address = '203.0.113.77';
		const { s } = await start({ perAddress: 1 }, { text: transcript, minMs: 20 });
		const ask = (wav: Uint8Array<ArrayBuffer> | null, headers?: Record<string, string>): Promise<Response> =>
			s.handle(formRequest(wav, { language: 'en', prompt: 'the bridge' }, { headers }), address);
		const first = ask(ONE_SECOND);
		expect((await ask(ONE_SECOND)).status).toBe(429);
		expect((await first).status).toBe(200);
		expect((await ask(makeWav({ seconds: 3 }))).status).toBe(200);
		expect((await ask(null)).status).toBe(400);
		expect((await ask(new TextEncoder().encode('not audio'))).status).toBe(400);
		const guess = 'sk-a-guess-at-the-key';
		expect((await ask(ONE_SECOND, { authorization: `Bearer ${guess}` })).status).toBe(401);
		expect(logs).toEqual([]);

		s.summarise();
		expect(logs.length).toBe(1);
		expect(logs[0]).toStartWith(
			'stt: 2 transcribed (4 s of audio; each waited 0.0 s and took 0.0 s), 0 busy, 1 over their share, 2 refused, ' +
				'0 failed, 0 left, 1 without the key; '
		);
		for (const secret of [transcript, address, KEY, guess, 'Bearer', 'bridge', 'audio.wav']) {
			expect(logs[0]).not.toContain(secret);
		}
		// Counted once
		s.summarise();
		expect(logs.length).toBe(1);
	});
});

describe('stopping', () => {
	test('answers whoever waits and whoever is being transcribed 503, and logs nothing', async () => {
		const { s, engine } = await start({ slots: 1 }, { minMs: 400 });
		const first = s.handle(formRequest(ONE_SECOND), 'a');
		await until(() => s.health().running === 1);
		const second = s.handle(formRequest(ONE_SECOND), 'b');
		await until(() => s.health().waiting === 1);
		const asked = performance.now();
		await s.stop();
		service = undefined;
		for (const response of [await first, await second]) {
			expect(await errorOf(response)).toMatchObject({ status: 503, code: 'server_busy' });
		}
		// At once: the engine's close() fails the clip under way, it is not waited for
		expect(performance.now() - asked).toBeLessThan(300);
		expect(engine.running).toBe(0);
		expect(logs).toEqual([]);
		expect(s.health()).toEqual({ ready: false, running: 0, waiting: 0 });
		// And a request that comes after
		expect((await s.handle(formRequest(ONE_SECOND), 'c')).status).toBe(503);
	});
});

describe('an upload that does not end', () => {
	/** A request whose body is these bytes and then nothing, for ever; `cancelled` says when it was let go of. */
	function endless(headers: Record<string, string>): { request: Request; cancelled: () => boolean } {
		let cancelled = false;
		const stream = new ReadableStream<Uint8Array>({
			start(controller) {
				controller.enqueue(new Uint8Array(100));
			},
			cancel() {
				cancelled = true;
			}
		});
		const request = new Request(API, { method: 'POST', body: stream, headers, duplex: 'half' } as RequestInit);
		return { request, cancelled: () => cancelled };
	}
	const type = { 'content-type': 'multipart/form-data; boundary=x' };

	test('without the key: the 401 waits for it only so long, and then lets go of it', async () => {
		const { s } = await start({ drainSeconds: 0.2 });
		const { request, cancelled } = endless(type);
		const asked = performance.now();
		const response = await s.handle(request, 'a');
		const waited = performance.now() - asked;
		expect(response.status).toBe(401);
		// It waited for the upload, as it does for a device that is still sending, but not for ever
		expect(waited).toBeGreaterThan(150);
		expect(waited).toBeLessThan(1500);
		expect(cancelled()).toBe(true);
	});

	test('so does every other answer that is ready before the upload has come', async () => {
		const { s } = await start({ drainSeconds: 0.1, maxBodyBytes: 1000 });
		const { request, cancelled } = endless({ ...AUTH, ...type, 'content-length': '5000' });
		expect((await s.handle(request, 'a')).status).toBe(413);
		expect(cancelled()).toBe(true);
		// An upload that does end is read to its end, and never cut short
		const { promise: rest, resolve: send } = Promise.withResolvers<void>();
		const slow = slowRequest(ONE_SECOND, rest, { authorization: '' });
		const answered = s.handle(slow, 'a');
		setTimeout(send, 30);
		expect((await answered).status).toBe(401);
		expect(slow.bodyUsed).toBe(true);
		expect(await slow.body!.getReader().read()).toEqual({ done: true, value: undefined });
	});
});

describe('stopping, at an awkward moment', () => {
	test('while an upload is still coming: 503 when it has come, not 500, and nothing in the log', async () => {
		const { s } = await start();
		const { promise: rest, resolve: send } = Promise.withResolvers<void>();
		const response = s.handle(slowRequest(ONE_SECOND, rest), 'a');
		await Bun.sleep(20);
		await s.stop();
		send();
		expect(await errorOf(await response)).toMatchObject({ status: 503, code: 'server_busy' });
		expect(logs).toEqual([]);
		s.summarise();
		expect(logs[0]).toContain('0 transcribed');
		expect(logs[0]).toContain('1 busy');
		expect(logs[0]).toContain('0 failed');
	});

	test('while the queue is still starting: none is left behind', async () => {
		const s = new SttService({}, { log: (message) => logs.push(message) });
		service = s;
		const starting = s.start();
		await s.stop();
		await starting;
		// (a queue that is there says '' for where it is kept)
		expect(await s.queueFile()).toBeUndefined();
		// and a stopped service does not start again
		await s.start();
		expect(await s.queueFile()).toBeUndefined();
		expect(s.health().ready).toBe(false);
		expect(logs).toEqual([]);
	});

	test('twice: the second call waits for the same end', async () => {
		const { s, engine } = await start({}, { minMs: 300 });
		let closed = false;
		const close = engine.close.bind(engine);
		engine.close = async () => {
			await close();
			await Bun.sleep(60);
			closed = true;
		};
		const first = s.stop();
		await s.stop();
		expect(closed).toBe(true);
		await first;
		expect(logs).toEqual([]);
	});
});

describe('the key', () => {
	const expected = {
		status: 401,
		message: 'Update the VocaKey firmware.',
		type: 'invalid_request_error',
		code: 'invalid_api_key'
	};
	/** Base64 of a key that is not the built-in one. */
	const other = (text: string): string => btoa(text);

	test('the key the firmware carries is taken', async () => {
		const { s } = await start();
		const response = await s.handle(formRequest(ONE_SECOND, {}, { headers: { authorization: `Bearer ${KEY}` } }), 'a');
		expect(response.status).toBe(200);
		// However the scheme is spelled
		for (const authorization of [`bearer ${KEY}`, `BEARER   ${KEY}`]) {
			expect((await s.handle(formRequest(ONE_SECOND, {}, { headers: { authorization } }), 'a')).status).toBe(200);
		}
	});

	test('no key: 401, which tells a device to update', async () => {
		const { s, engine } = await start();
		const response = await s.handle(formRequest(ONE_SECOND, {}, { headers: {} }), 'a');
		expect(await errorOf(response)).toEqual(expected);
		expect(response.headers.get('www-authenticate')).toBe('Bearer');
		expect(engine.peak).toBe(0);
	});

	test('a wrong key, in any form: 401', async () => {
		const { s, engine } = await start();
		const wrong = [
			'Bearer sk-not-the-key',
			`Bearer ${KEY}x`,
			`Bearer ${KEY.slice(0, -1)}`,
			`Bearer ${KEY.toUpperCase()}`,
			// The base64 is not the key
			`Bearer ${VOCAKEY_KEY_B64}`,
			`Basic ${btoa(`vocakey:${KEY}`)}`,
			KEY,
			'Bearer',
			'Bearer ',
			''
		];
		for (const authorization of wrong) {
			const response = await s.handle(formRequest(ONE_SECOND, {}, { headers: { authorization } }), 'a');
			expect(await errorOf(response)).toEqual(expected);
		}
		expect(engine.peak).toBe(0);
	});

	test('with two keys set, both are taken, and the built-in one no longer', async () => {
		const [first, second] = ['the first of two', 'and the second'];
		const keys = acceptedKeys(`${other(first)}, ${other(second)}`);
		const { s } = await start({ keys });
		for (const key of [first, second]) {
			const response = await s.handle(formRequest(ONE_SECOND, {}, { headers: { authorization: `Bearer ${key}` } }), 'a');
			expect(response.status).toBe(200);
		}
		expect((await s.handle(formRequest(ONE_SECOND), 'a')).status).toBe(401);
		// The old key beside a new one: a change of key without cutting anyone off
		const both = await start({ keys: acceptedKeys(`${other('a new key')},${VOCAKEY_KEY_B64}`) });
		expect((await both.s.handle(formRequest(ONE_SECOND), 'a')).status).toBe(200);
		const fresh = formRequest(ONE_SECOND, {}, { headers: { authorization: 'Bearer a new key' } });
		expect((await both.s.handle(fresh, 'a')).status).toBe(200);
		await s.stop();
	});

	test('comes before everything else: not ready', async () => {
		const s = new SttService({}, { log: () => {} });
		service = s;
		expect((await s.handle(formRequest(ONE_SECOND, {}, { headers: {} }), 'a')).status).toBe(401);
		expect((await s.handle(formRequest(ONE_SECOND), 'a')).status).toBe(503);
	});

	test("comes before everything else: the address's share, which a request without the key takes none of", async () => {
		const { s } = await start({ perAddress: 1 }, { minMs: 100 });
		const mine = s.handle(formRequest(ONE_SECOND), 'a');
		await until(() => s.health().running === 1);
		// At its limit: with the key 429, without it 401
		expect((await s.handle(formRequest(ONE_SECOND), 'a')).status).toBe(429);
		expect((await s.handle(formRequest(ONE_SECOND, {}, { headers: {} }), 'a')).status).toBe(401);
		expect((await mine).status).toBe(200);
		// And any number of them leave the address free
		const without = Array.from({ length: 5 }, () => s.handle(formRequest(ONE_SECOND, {}, { headers: {} }), 'b'));
		const withKey = s.handle(formRequest(ONE_SECOND), 'b');
		for (const response of await Promise.all(without)) expect(response.status).toBe(401);
		expect((await withKey).status).toBe(200);
	});

	test('comes before everything else: a server too busy', async () => {
		// A second of audio is said to cost 100 s: nothing is let in
		const { s } = await start({ costSeed: 100 });
		expect((await s.handle(formRequest(ONE_SECOND), 'a')).status).toBe(503);
		expect((await s.handle(formRequest(ONE_SECOND, {}, { headers: {} }), 'a')).status).toBe(401);
	});

	test('comes before the upload is looked at', async () => {
		const { s, engine } = await start();
		// None of these would get past the form, the size or the WAV check
		const bodies: [BodyInit, Record<string, string>][] = [
			['no form at all', { 'content-type': 'multipart/form-data; boundary=x' }],
			['{"file":"x"}', { 'content-type': 'application/json' }],
			[new Uint8Array(64), { 'content-type': 'multipart/form-data; boundary=x', 'content-length': '99999999' }]
		];
		for (const [body, headers] of bodies) {
			const response = await s.handle(new Request(API, { method: 'POST', body, headers }), 'a');
			expect(await errorOf(response)).toEqual(expected);
		}
		const mp3 = formRequest(new TextEncoder().encode('ID3 an mp3'), { response_format: 'srt' }, { headers: {} });
		expect((await s.handle(mp3, 'a')).status).toBe(401);
		expect(engine.peak).toBe(0);
		expect(s.health()).toEqual({ ready: true, running: 0, waiting: 0 });
	});
});
