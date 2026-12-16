// What each FLAC fixture in tests/fixtures/flac/ was encoded from, made again here sample for sample, so that
// flac.test.ts holds each file's decoding to the samples it was made of, and to what the WAV of them gives.
// scripts/flac-fixtures.ts writes these as WAV files and encodes them (ffmpeg, and the device's own encoder); run it
// again if a source changes.
//
// Real speech, so that the encoders choose what they would for a recording: the first 0.75 s of two of the engine's
// fixtures (tests/stt/fixtures), as their 16-bit samples.

import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const HERE = path.dirname(fileURLToPath(import.meta.url));
export const FLAC_FIXTURES = path.join(HERE, 'fixtures', 'flac');
const LENGTH = 12000;

/** A 16-bit mono WAV's first LENGTH samples, as integers. */
function speech(file: string): Int32Array {
	const bytes = fs.readFileSync(path.join(HERE, 'stt', 'fixtures', file));
	const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
	const out = new Int32Array(LENGTH);
	for (let i = 0; i < LENGTH; i++) out[i] = view.getInt16(44 + 2 * i, true);
	return out;
}

export interface Source {
	rate: number;
	bits: 8 | 16 | 24;
	/** each channel's samples, as integers at `bits` */
	channels: Int32Array[];
}

/** A small, fixed noise for the low bits of the 24-bit source: a 24-bit recording is never 16 bits shifted. */
function lowBits(n: number): Int32Array {
	const out = new Int32Array(n);
	let seed = 1;
	for (let i = 0; i < n; i++) {
		seed = (Math.imul(seed, 1103515245) + 12345) >>> 0;
		out[i] = (seed >>> 16) & 255;
	}
	return out;
}

export function flacSources(): Record<string, Source> {
	const a = speech('en-samantha.wav');
	const b = speech('de-anna.wav');
	const noise = lowBits(LENGTH);
	const wide = a.map((v, i) => v * 256 + noise[i] - 128);
	const shifted = b.map((v) => v * 256); // 8 wasted bits
	return {
		mono: { rate: 16000, bits: 16, channels: [a] },
		stereo: { rate: 16000, bits: 16, channels: [a, b] },
		wide: { rate: 16000, bits: 24, channels: [wide, shifted] },
		'mono-8k': { rate: 8000, bits: 16, channels: [a] },
		'mono-44k1': { rate: 44100, bits: 16, channels: [a] },
		'mono-11025': { rate: 11025, bits: 16, channels: [a] }
	};
}

/** The fixtures: each file, the source it was made of, and how (scripts/flac-fixtures.ts). */
export const FLAC_FILES: Array<{ file: string; source: string; encoder: 'device' | string[] }> = [
	{ file: 'device.flac', source: 'mono', encoder: 'device' },
	{ file: 'lpc.flac', source: 'mono', encoder: ['-compression_level', '12'] },
	{ file: 'fixed.flac', source: 'mono', encoder: ['-compression_level', '0'] },
	{ file: 'independent.flac', source: 'stereo', encoder: ['-ch_mode', 'indep'] },
	{ file: 'left-side.flac', source: 'stereo', encoder: ['-ch_mode', 'left_side'] },
	{ file: 'right-side.flac', source: 'stereo', encoder: ['-ch_mode', 'right_side'] },
	{ file: 'mid-side.flac', source: 'stereo', encoder: ['-ch_mode', 'mid_side'] },
	{ file: '24-bit.flac', source: 'wide', encoder: ['-compression_level', '8'] },
	{ file: '8k.flac', source: 'mono-8k', encoder: [] },
	{ file: '44k1.flac', source: 'mono-44k1', encoder: [] },
	{ file: '11025.flac', source: 'mono-11025', encoder: [] }
];

/** A source as a PCM WAV file: 8-bit samples unsigned, as WAV keeps them. */
export function sourceWav(source: Source): Uint8Array {
	const width = source.bits / 8;
	const channels = source.channels.length;
	const frames = source.channels[0].length;
	const data = frames * channels * width;
	const out = new Uint8Array(44 + data);
	const view = new DataView(out.buffer);
	const ascii = (at: number, s: string) => [...s].forEach((c, i) => (out[at + i] = c.charCodeAt(0)));
	ascii(0, 'RIFF');
	view.setUint32(4, 36 + data, true);
	ascii(8, 'WAVEfmt ');
	view.setUint32(16, 16, true);
	view.setUint16(20, 1, true);
	view.setUint16(22, channels, true);
	view.setUint32(24, source.rate, true);
	view.setUint32(28, source.rate * channels * width, true);
	view.setUint16(32, channels * width, true);
	view.setUint16(34, source.bits, true);
	ascii(36, 'data');
	view.setUint32(40, data, true);
	let at = 44;
	for (let i = 0; i < frames; i++) {
		for (const channel of source.channels) {
			const v = channel[i];
			if (width === 1) view.setUint8(at, v + 128);
			else if (width === 2) view.setInt16(at, v, true);
			else {
				view.setUint16(at, v & 0xffff, true);
				view.setInt8(at + 2, v >> 16);
			}
			at += width;
		}
	}
	return out;
}
