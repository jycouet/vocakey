// Reading the test clips: WAV files as the engine takes them, and the fixtures with their reference transcripts.
// For the tests here and the scripts beside them (scripts/stt-bench.ts, scripts/stt-compare.ts), not for the server,
// which has its own reading of what a client uploads.

import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { SAMPLE_RATE } from '../../src/lib/server/stt/types.ts';

export const FIXTURES = path.join(path.dirname(fileURLToPath(import.meta.url)), 'fixtures');

/** A 16 kHz mono 16-bit PCM WAV file as samples in [-1, 1): int16 / 32768. Any other WAV throws. */
export function readWav(file: string): Float32Array {
	const bytes = fs.readFileSync(file);
	const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
	const tag = (at: number) => bytes.toString('latin1', at, at + 4);
	if (tag(0) !== 'RIFF' || tag(8) !== 'WAVE') throw new Error(`${file}: not a WAV file`);
	let format = false;
	// The chunks in turn: afconvert puts a filler chunk between the format and the samples.
	for (let at = 12; at + 8 <= bytes.length; ) {
		const size = view.getUint32(at + 4, true);
		const body = at + 8;
		if (tag(at) === 'fmt ') {
			const pcm = view.getUint16(body, true) === 1 && view.getUint16(body + 14, true) === 16;
			if (!pcm || view.getUint16(body + 2, true) !== 1 || view.getUint32(body + 4, true) !== SAMPLE_RATE) {
				throw new Error(`${file}: not 16 kHz mono 16-bit PCM`);
			}
			format = true;
		} else if (tag(at) === 'data' && format) {
			const count = Math.floor(Math.min(size, bytes.length - body) / 2);
			const samples = new Float32Array(count);
			for (let i = 0; i < count; i++) samples[i] = view.getInt16(body + 2 * i, true) / 32768;
			return samples;
		}
		at = body + size + (size & 1);
	}
	throw new Error(`${file}: no samples`);
}

/** A clip of fixtures.json: a file, or other clips' files one after another with `gap` seconds of silence between. */
export interface Fixture {
	name: string;
	file?: string;
	language?: string;
	parts?: string[];
	gap?: number;
}

/** What reference.py's `fixtures` wrote for a clip: Cohere's own transcripts, tokens and cuts. */
export interface ReferenceClip {
	seconds: number;
	/** the pieces as [start, end) in samples */
	chunks: Array<[number, number]>;
	/** in the clip's language (detected, for a clip without one), verbatim */
	verbatim: string;
	/** the tokens of `verbatim`, a list per piece, without the prompt and the end */
	tokens: number[][];
	clean: string;
	/** with the language left to the model */
	detected: string;
	detectedClean: string;
}

export interface Reference {
	clips: Record<string, ReferenceClip>;
	/** every 8th frame of one clip's features: `values` is base64 of little-endian float32, 128 a row */
	features: { clip: string; frames: number; rows: number[]; values: string };
	/** torch.randn(n, seeded n) by n, base64 float32 */
	dither: Record<string, string>;
}

export const fixtures = (): Fixture[] =>
	(JSON.parse(fs.readFileSync(path.join(FIXTURES, 'fixtures.json'), 'utf8')) as { clips: Fixture[] }).clips;

export const reference = (): Reference => JSON.parse(fs.readFileSync(path.join(FIXTURES, 'reference.json'), 'utf8'));

export function fixtureAudio(clip: Fixture): Float32Array {
	if (clip.file) return readWav(path.join(FIXTURES, clip.file));
	const parts = (clip.parts ?? []).map((part) => readWav(path.join(FIXTURES, part)));
	const gap = Math.round((clip.gap ?? 0) * SAMPLE_RATE);
	const audio = new Float32Array(parts.reduce((sum, part) => sum + part.length, 0) + gap * (parts.length - 1));
	let at = 0;
	for (const part of parts) {
		audio.set(part, at);
		at += part.length + gap;
	}
	return audio;
}

/** base64 of little-endian float32, as reference.py writes arrays. */
export function floats(base64: string): Float32Array {
	const bytes = Buffer.from(base64, 'base64');
	return new Float32Array(bytes.buffer.slice(bytes.byteOffset, bytes.byteOffset + bytes.byteLength));
}

/** A text's words; its characters when it has no spaces (Chinese, Japanese). */
function units(text: string, plain: boolean): string[] {
	let tidy = text.trim();
	// plain: neither capitals nor punctuation count, only the words
	if (plain) tidy = tidy.toLowerCase().replace(/[\p{P}\p{S}]/gu, '').replace(/\s+/g, ' ').trim();
	if (tidy === '') return [];
	return /\s/.test(tidy) ? tidy.split(/\s+/) : [...tidy];
}

/** The fewest words to substitute, delete or insert to make `text` the reference, and the reference's words. */
export function wordErrors(referenceText: string, text: string, plain = false): { errors: number; words: number } {
	const a = units(referenceText, plain);
	const b = units(text, plain);
	let row = Array.from({ length: b.length + 1 }, (_, j) => j);
	for (let i = 1; i <= a.length; i++) {
		const next = [i];
		for (let j = 1; j <= b.length; j++) {
			next[j] = Math.min(row[j] + 1, next[j - 1] + 1, row[j - 1] + (a[i - 1] === b[j - 1] ? 0 : 1));
		}
		row = next;
	}
	return { errors: row[b.length], words: a.length };
}

/**
 * How far a transcript is from the reference: the word error rate, errors / reference words. As written, capitals
 * and punctuation count ("nights. Thanks" against "nights, thanks" is two errors); `plain` compares the words alone.
 * Against an empty reference any text is 1.
 */
export function wordErrorRate(referenceText: string, text: string, plain = false): number {
	const { errors, words } = wordErrors(referenceText, text, plain);
	return words === 0 ? Math.min(errors, 1) : errors / words;
}
