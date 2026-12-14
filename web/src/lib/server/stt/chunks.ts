// Long audio: where it is cut, and how the pieces' texts become one again.
//
// The model takes up to 35 s at a time. transformers' feature extractor cuts a longer clip (CohereAsrFeatureExtractor,
// _split_audio_chunks_energy) and its processor joins the transcripts (CohereAsrV2Processor.decode); this does both
// as they do, so that a long dictation comes out as the reference's.
//
// The cut: a clip of 35 s or less is one piece. Otherwise each piece ends in the last 5 s of its 35 s, at the start
// of the quietest tenth of a second there, and the next begins at that sample: no overlap, nothing dropped.

import { SAMPLE_RATE } from './types.ts';

/** The longest piece, in samples (max_audio_clip_s). */
const PIECE = 35 * SAMPLE_RATE;
/** How far back from a piece's end a quiet point is looked for (overlap_chunk_second, which is no overlap). */
const SEARCH = 5 * SAMPLE_RATE;
/** The window whose energy is measured (min_energy_window_samples): 0.1 s. */
const WINDOW = 1600;

/** The start of the quietest window in [from, to), or the middle when there is no room for two. */
function quietest(pcm: Float32Array, from: number, to: number): number {
	if (to - from <= WINDOW) return Math.floor((from + to) / 2);
	let best = Infinity;
	let at = from;
	// The windows do not overlap, and the reference leaves the last one out. The first of equals wins.
	for (let start = from; start < to - WINDOW; start += WINDOW) {
		let energy = 0;
		for (let i = start; i < start + WINDOW; i++) energy += pcm[i] * pcm[i];
		if (energy < best) {
			best = energy;
			at = start;
		}
	}
	return at;
}

/** The pieces of a clip as [start, end) in samples, in order. */
export function splitAudio(pcm: Float32Array): Array<[number, number]> {
	const total = pcm.length;
	if (total <= PIECE) return [[0, total]];
	const pieces: Array<[number, number]> = [];
	let start = 0;
	while (start < total) {
		if (start + PIECE >= total) {
			pieces.push([start, total]);
			break;
		}
		const end = Math.max(start + 1, quietest(pcm, start + PIECE - SEARCH, start + PIECE));
		pieces.push([start, end]);
		start = end;
	}
	return pieces;
}

/** Chinese characters and Japanese kana, as the reference lists them (_is_chinese_or_japanese_char). */
function isChineseOrJapanese(char: string): boolean {
	const code = char.codePointAt(0) ?? 0;
	return (
		(code >= 0x4e00 && code <= 0x9fff) ||
		(code >= 0x3400 && code <= 0x4dbf) ||
		(code >= 0x20000 && code <= 0x2a6df) ||
		(code >= 0x2a700 && code <= 0x2b73f) ||
		(code >= 0x2b740 && code <= 0x2b81f) ||
		(code >= 0x2b820 && code <= 0x2ceaf) ||
		(code >= 0xf900 && code <= 0xfaff) ||
		(code >= 0x2f800 && code <= 0x2fa1f) ||
		(code >= 0x3040 && code <= 0x30ff) ||
		(code >= 0x31f0 && code <= 0x31ff) ||
		(code >= 0xff66 && code <= 0xff9f)
	);
}

/** Whether most of a text's letters are Chinese or Japanese: a guess at a language written without spaces. */
function mostlyChineseOrJapanese(text: string): boolean {
	let letters = 0;
	let matching = 0;
	for (const char of text) {
		if (!/\p{L}/u.test(char)) continue;
		letters++;
		if (isChineseOrJapanese(char)) matching++;
	}
	return 2 * matching > letters;
}

/**
 * The pieces' texts as one. A space between them, except in Chinese and Japanese; when the language was detected
 * (null), the model does not say which it heard, so the script of the text decides. Empty pieces leave no gap.
 */
export function joinTexts(texts: string[], language: string | null): string {
	const spoken = texts.map((text) => text.trim()).filter((text) => text !== '');
	const unspaced = spoken.join('');
	if (language === 'ja' || language === 'zh') return unspaced;
	if (language === null && mostlyChineseOrJapanese(unspaced)) return unspaced;
	return spoken.join(' ');
}
