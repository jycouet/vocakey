// The engine end to end, on the committed clips, against Cohere's reference (fixtures/reference.json):
//
//   STT_MODEL_DIR=.model bun test tests/stt        (in web/; scripts/stt-bench.ts downloads the model there)
//
// Skipped without STT_MODEL_DIR, or when the model is not in it: the model is 295 MB and takes most of a minute.
// The reference runs the official weights in float32 and the engine a 4-bit export, so a transcript may differ from
// the reference's by a comma or a "4" for "four". The tolerance is for that: a tenth of a clip's words at most, and
// fewer over all clips. A broken front end, prompt or join fails it by far more.

import { afterAll, beforeAll, describe, expect, test } from 'bun:test';
import fs from 'node:fs';
import path from 'node:path';
import { joinTexts } from '../../src/lib/server/stt/chunks.ts';
import { loadEngine } from '../../src/lib/server/stt/engine.ts';
import { MODEL } from '../../src/lib/server/stt/model.ts';
import { Vocabulary } from '../../src/lib/server/stt/tokens.ts';
import { TRANSCRIPT_MODE } from '../../src/lib/server/stt/transcriber.ts';
import type { Engine } from '../../src/lib/server/stt/types.ts';
import { fixtureAudio, fixtures, reference, wordErrors } from './clips.ts';

const modelDir = process.env.STT_MODEL_DIR ? path.resolve(process.env.STT_MODEL_DIR) : undefined;
const present = modelDir !== undefined && MODEL.files.every((file) => fs.existsSync(path.join(modelDir, file.name)));
const MINUTES = 60_000;

const clips = fixtures();
const ref = reference().clips;

describe.skipIf(!present)('the engine, with the model', () => {
	let engine: Engine;
	beforeAll(async () => {
		engine = await loadEngine(modelDir as string, { threads: 1, slots: 2 });
	}, 2 * MINUTES);
	afterAll(() => engine?.close());

	/** Every fixture through the engine, two at a time, and how far each is from the reference. */
	async function againstReference(detect: boolean) {
		const key = TRANSCRIPT_MODE === 'clean' ? (detect ? 'detectedClean' : 'clean') : detect ? 'detected' : 'verbatim';
		const texts = await Promise.all(
			clips.map((clip) => engine.transcribe(fixtureAudio(clip), { language: detect ? undefined : clip.language }))
		);
		const total = { errors: 0, words: 0 };
		clips.forEach((clip, i) => {
			const expected = ref[clip.name][key];
			if (expected === '') return expect(texts[i]).toBe('');
			const plain = wordErrors(expected, texts[i], true);
			const written = wordErrors(expected, texts[i]);
			// the words: a tenth of them at most. As written, with capitals and punctuation: a quarter.
			expect(plain.errors / plain.words).toBeLessThanOrEqual(0.1);
			expect(written.errors / written.words).toBeLessThanOrEqual(0.25);
			total.errors += plain.errors;
			total.words += plain.words;
		});
		expect(total.errors / total.words).toBeLessThanOrEqual(0.03);
	}

	test("the reference's tokens decode to the reference's text", () => {
		const vocabulary = new Vocabulary(fs.readFileSync(path.join(modelDir as string, 'tokenizer.json'), 'utf8'));
		expect(vocabulary.size).toBe(16384);
		for (const clip of clips) {
			const pieces = ref[clip.name].tokens.map((tokens) => vocabulary.decode(tokens));
			expect(joinTexts(pieces, clip.language ?? null)).toBe(ref[clip.name].verbatim);
		}
	});

	test(
		"the fixtures in their languages are the reference's, within what 4-bit weights change",
		() => againstReference(false),
		10 * MINUTES
	);

	test("with the language left to the model they are the reference's too", () => againstReference(true), 10 * MINUTES);

	test('anything but one of the 14 codes detects the language', async () => {
		const french = fixtureAudio(clips.find((clip) => clip.name === 'fr-thomas')!);
		const [detected, unknown, upper, named] = await Promise.all([
			engine.transcribe(french),
			engine.transcribe(french, { language: 'tlh' }),
			engine.transcribe(french, { language: ' FR ' }),
			engine.transcribe(french, { language: 'fr' })
		]);
		expect(unknown).toBe(detected);
		expect(upper).toBe(named);
		expect(detected).toContain('Bonjour');
	}, 5 * MINUTES);

	test('a clip too short to hold a word is empty text', async () => {
		// loud noise, which the model would write something for
		const noise = Float32Array.from({ length: 1599 }, (_, i) => Math.sin(i * i) * 0.1);
		expect(await engine.transcribe(new Float32Array(0))).toBe('');
		expect(await engine.transcribe(noise.subarray(0, 100))).toBe('');
		expect(await engine.transcribe(noise)).toBe('');
	});

	test('a clip whose client has gone is given up long before it would have ended, and fails when its slot is free', async () => {
		const one = await loadEngine(modelDir as string, { slots: 1 });
		try {
			const short = fixtureAudio(clips.find((clip) => clip.name === 'en-samantha')!);
			// 105 s, four pieces: the long fixture twice
			const half = fixtureAudio(clips.find((clip) => clip.name === 'en-long')!);
			const long = new Float32Array(2 * half.length);
			long.set(half);
			long.set(half, half.length);

			let started = performance.now();
			await one.transcribe(long, { language: 'en' });
			const whole = performance.now() - started;
			started = performance.now();
			expect(await one.transcribe(short, { language: 'en' })).toContain('Anna');
			const alone = performance.now() - started;

			// Again, and the client goes while the encoder is on the first piece. A short clip waits for the slot.
			const client = new AbortController();
			started = performance.now();
			const gone = one.transcribe(long, { language: 'en', signal: client.signal }).then(
				() => 'text',
				(error: unknown) => error
			);
			const next = one.transcribe(short, { language: 'en' });
			setTimeout(() => client.abort(), 200);
			const error = await gone;
			const heard = performance.now() - started;
			expect(error).toBe(client.signal.reason);
			expect((error as Error).name).toBe('AbortError');
			// the caller hears when the encoder is through with the piece it was on, of the clip's four
			expect(heard).toBeLessThan(0.6 * whole);
			// and the slot is free then: the short clip, which was waiting for it, takes its own time from there,
			// and not the rest of a model run on top
			expect(await next).toContain('Anna');
			expect(performance.now() - started - heard).toBeLessThan(1.5 * alone + 300);
		} finally {
			await one.close();
		}
	}, 15 * MINUTES);

	test('a clip aborted before its turn never starts, and one aborted before the call is refused', async () => {
		const one = await loadEngine(modelDir as string, { slots: 1 });
		try {
			const short = fixtureAudio(clips.find((clip) => clip.name === 'en-samantha')!);
			const client = new AbortController();
			const first = one.transcribe(short, { language: 'en' });
			const waiting = one.transcribe(short, { language: 'en', signal: client.signal });
			const after = one.transcribe(short, { language: 'en' });
			// the reason the caller gave is what its call fails with
			const reason = new Error('the client has gone');
			client.abort(reason);
			expect(waiting).rejects.toBe(reason);
			expect(one.transcribe(short, { signal: client.signal })).rejects.toBe(reason);
			// the others are transcribed as if it had never been there
			expect(await first).toContain('Anna');
			expect(await after).toBe(await first);
		} finally {
			await one.close();
		}
	}, 5 * MINUTES);

	test('a closed engine refuses', async () => {
		const other = await loadEngine(modelDir as string, { slots: 1 });
		const short = fixtureAudio(clips.find((clip) => clip.name === 'en-samantha')!);
		// one in progress and one waiting when it closes: both fail, and so does one that comes after
		const pending = [other.transcribe(short), other.transcribe(short)].map((text) =>
			text.then(
				() => 'text',
				() => 'refused'
			)
		);
		await other.close();
		expect(await Promise.all(pending)).toEqual(['refused', 'refused']);
		expect(other.transcribe(short)).rejects.toThrow('closed');
	}, 5 * MINUTES);
});
