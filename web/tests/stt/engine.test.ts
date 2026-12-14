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

	test("the fixtures in their languages are the reference's, within what 4-bit weights change", () => againstReference(false), 10 * MINUTES);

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

	test('a closed engine refuses', async () => {
		const other = await loadEngine(modelDir as string, { slots: 1 });
		const short = fixtureAudio(clips.find((clip) => clip.name === 'en-samantha')!);
		// one in progress and one waiting when it closes: both fail, and so does one that comes after
		const pending = [other.transcribe(short), other.transcribe(short)].map((text) => text.then(() => 'text', () => 'refused'));
		await other.close();
		expect(await Promise.all(pending)).toEqual(['refused', 'refused']);
		expect(other.transcribe(short)).rejects.toThrow('closed');
	}, 5 * MINUTES);
});
