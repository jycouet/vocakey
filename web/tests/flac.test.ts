// FLAC files in, the engine's audio out: the device's own encoding and other encoders' (LPC, stereo in all four
// decorrelations, 24-bit with wasted bits, rates FLAC has a code for and one it has not), each decoded sample for
// sample to what it was made of; frames built here bit by bit for what no encoder at hand writes; and everything a
// stranger could send instead.
import { describe, expect, test } from 'bun:test';
import fs from 'node:fs';
import path from 'node:path';
import { AudioError, audioSeconds, decodeAudio, parseAudio } from '#lib/server/stt/audio.ts';
import { decodeFlac, FlacError, parseFlac } from '#lib/server/stt/flac.ts';
import { SAMPLE_RATE } from '#lib/server/stt/types.ts';
import { FLAC_FILES, FLAC_FIXTURES, flacSources, type Source } from './flac-sources.ts';
import { makeWav } from './helpers.ts';

const read = (file: string): Uint8Array => new Uint8Array(fs.readFileSync(path.join(FLAC_FIXTURES, file)));

/** A source as decodeFlac gives it: one channel, the channels averaged, at full scale 1. */
function expected(source: Source): Float32Array {
	const n = source.channels[0].length;
	const out = new Float32Array(n);
	const scale = 1 / (source.channels.length * 2 ** (source.bits - 1));
	for (let i = 0; i < n; i++) {
		let sum = 0;
		for (const channel of source.channels) sum += channel[i];
		out[i] = sum * scale;
	}
	return out;
}

describe('the fixtures', () => {
	const sources = flacSources();
	for (const { file, source } of FLAC_FILES) {
		test(`${file}: every sample as it was`, () => {
			const bytes = read(file);
			const flac = parseFlac(bytes);
			const want = sources[source];
			expect(flac).toMatchObject({
				channels: want.channels.length,
				sampleRate: want.rate,
				bitsPerSample: want.bits,
				frames: want.channels[0].length
			});
			const got = decodeFlac(bytes, flac);
			expect(got.length).toBe(want.channels[0].length);
			const exact = expected(want);
			let worst = 0;
			for (let i = 0; i < got.length; i++) worst = Math.max(worst, Math.abs(got[i] - exact[i]));
			expect(worst).toBe(0);
		});
	}

	test("the device's: what parseAudio and decodeAudio make of it", () => {
		const bytes = read('device.flac');
		const format = parseAudio(bytes);
		expect(format.container).toBe('flac');
		expect(audioSeconds(format)).toBe(0.75);
		expect(decodeAudio(bytes, format).length).toBe(12000);
	});

	test('other rates come out at 16 kHz', () => {
		for (const [file, rate] of [['8k.flac', 8000], ['44k1.flac', 44100], ['11025.flac', 11025]] as const) {
			const bytes = read(file);
			const format = parseAudio(bytes);
			expect(format.sampleRate).toBe(rate);
			expect(decodeAudio(bytes, format).length).toBe(Math.floor((12000 * SAMPLE_RATE) / rate));
		}
	});
});

/** Bits, most significant first, for frames built by hand. */
class Writer {
	bytes: number[] = [];
	#acc = 0;
	#bits = 0;
	put(value: number, n: number): this {
		for (let i = n - 1; i >= 0; i--) {
			this.#acc = (this.#acc << 1) | (Math.floor(value / 2 ** i) & 1);
			if (++this.#bits === 8) {
				this.bytes.push(this.#acc & 0xff);
				this.#acc = 0;
				this.#bits = 0;
			}
		}
		return this;
	}
	align(): this {
		while (this.#bits) this.put(0, 1);
		return this;
	}
}

function crc8(bytes: number[]): number {
	let c = 0;
	for (const b of bytes) {
		c ^= b;
		for (let k = 0; k < 8; k++) c = c & 0x80 ? ((c << 1) ^ 0x07) & 0xff : (c << 1) & 0xff;
	}
	return c;
}

function crc16(bytes: number[]): number {
	let c = 0;
	for (const b of bytes) {
		c ^= b << 8;
		for (let k = 0; k < 8; k++) c = c & 0x8000 ? ((c << 1) ^ 0x8005) & 0xffff : (c << 1) & 0xffff;
	}
	return c;
}

interface StreamSpec {
	total: number;
	minBlock?: number;
	maxBlock?: number;
	rate?: number;
	channels?: number;
	bits?: number;
}

function streaminfo({ total, minBlock = 16, maxBlock = 4096, rate = 16000, channels = 1, bits = 16 }: StreamSpec) {
	const w = new Writer();
	for (const c of 'fLaC') w.put(c.charCodeAt(0), 8);
	w.put(1, 1).put(0, 7).put(34, 24);
	w.put(minBlock, 16).put(maxBlock, 16).put(0, 24).put(0, 24);
	w.put(rate, 20).put(channels - 1, 3).put(bits - 1, 5).put(Math.floor(total / 2 ** 32), 4).put(total >>> 0, 32);
	for (let i = 0; i < 16; i++) w.put(0, 8);
	return w.bytes;
}

/** A mono 16-bit frame of n samples at 16 kHz, numbered `number`, its subframe written by `body`. */
function frame(n: number, number: number, body: (w: Writer) => void, damage = false): number[] {
	const w = new Writer();
	w.put(0xfff8, 16).put(7, 4).put(5, 4).put(0, 4).put(4, 3).put(0, 1);
	// The number as UTF-8 codes a character
	if (number < 0x80) w.put(number, 8);
	else {
		w.put(0xc0 | (number >> 6), 8).put(0x80 | (number & 0x3f), 8);
	}
	w.put(n - 1, 16);
	w.put(crc8(w.bytes), 8);
	body(w);
	w.align();
	const c = crc16(w.bytes);
	w.put(damage ? c ^ 1 : c, 16);
	return w.bytes;
}

const flacOf = (...parts: number[][]): Uint8Array => new Uint8Array(parts.flat());
const asFloats = (values: number[]): number[] => values.map((v) => v / 32768);

describe('frames no encoder at hand writes', () => {
	test('a constant subframe, wasted bits, an escaped partition, a frame number past 127', () => {
		const constant = frame(16, 0, (w) => w.put(0, 1).put(0, 6).put(0, 1).put(-1234 & 0xffff, 16));
		// Verbatim, with 3 wasted bits: 13 bits each, shifted back up
		const wasted = frame(16, 1, (w) => {
			w.put(0, 1).put(1, 6).put(1, 1).put(0, 2).put(1, 1); // wasted: unary 2 zeros then 1 = 3 bits
			for (let i = 0; i < 16; i++) w.put((i - 8) & 0x1fff, 13);
		});
		// Fixed order 1, Rice with 5-bit parameters, two partitions: the first escaped to 6-bit raw values, the
		// second an ordinary parameter of 2
		const escaped = frame(16, 200, (w) => {
			w.put(0, 1).put(9, 6).put(0, 1); // fixed, order 1
			w.put(100, 16); // warm-up
			w.put(1, 2).put(1, 4); // 5-bit parameters, 2 partitions of 8
			w.put(31, 5).put(6, 5); // escaped, 6 bits each: 7 residuals
			for (let i = 1; i < 8; i++) w.put(-i & 0x3f, 6);
			w.put(2, 5); // parameter 2: residuals of +1: folded 2 = 0b10 -> unary 0, then '1', then '10'
			for (let i = 8; i < 16; i++) w.put(1, 1).put(2, 2);
		});
		const total = 48;
		const bytes = flacOf(streaminfo({ total }), constant, wasted, escaped);
		const flac = parseFlac(bytes);
		const got = [...decodeFlac(bytes, flac)];
		const want: number[] = [];
		for (let i = 0; i < 16; i++) want.push(-1234);
		for (let i = 0; i < 16; i++) want.push((i - 8) * 8);
		let v = 100;
		want.push(v);
		for (let i = 1; i < 8; i++) want.push((v -= i));
		for (let i = 8; i < 16; i++) want.push((v += 1));
		expect(got).toEqual(asFloats(want));
	});

	test('a file that ends before its count: what there is', () => {
		const one = frame(16, 0, (w) => w.put(0, 1).put(0, 6).put(0, 1).put(7, 16));
		const bytes = flacOf(streaminfo({ total: 1000 }), one);
		expect(decodeFlac(bytes, parseFlac(bytes)).length).toBe(16);
	});

	test('more samples than the count: no more than the count', () => {
		const one = frame(16, 0, (w) => w.put(0, 1).put(0, 6).put(0, 1).put(7, 16));
		const bytes = flacOf(streaminfo({ total: 10 }), one, frame(16, 1, (w) => w.put(0, 1).put(0, 6).put(0, 1).put(7, 16)));
		expect(decodeFlac(bytes, parseFlac(bytes)).length).toBe(10);
	});
});

describe('refused', () => {
	const constant = (number = 0) => frame(16, number, (w) => w.put(0, 1).put(0, 6).put(0, 1).put(1, 16));
	const damaged = (bytes: Uint8Array) => () => decodeFlac(bytes, parseFlac(bytes));

	test('neither WAV nor FLAC, by parseAudio', () => {
		const ogg = new TextEncoder().encode('OggS\u0000\u0002\u0000\u0000\u0000\u0000\u0000\u0000 opus');
		for (const bytes of [ogg, new Uint8Array(0), new Uint8Array([0x66, 0x4c])]) {
			expect(() => parseAudio(bytes)).toThrow(new AudioError('Only WAV or FLAC audio is accepted.'));
		}
		expect(parseAudio(makeWav()).container).toBe('wav');
	});

	test('a STREAMINFO that says no length, or what this server does not take', () => {
		const cases: Array<[StreamSpec, string]> = [
			[{ total: 0 }, 'The FLAC file must say how long it is.'],
			[{ total: 16, rate: 96000 }, "The FLAC file's sample rate must be 8 to 48 kHz."],
			[{ total: 16, rate: 4000 }, "The FLAC file's sample rate must be 8 to 48 kHz."],
			[{ total: 16, bits: 32 }, 'The FLAC file must have 4 to 24 bits a sample.'],
			[{ total: 16, minBlock: 8 }, 'The FLAC file is damaged.'],
			[{ total: 16, minBlock: 4096, maxBlock: 16 }, 'The FLAC file is damaged.']
		];
		for (const [spec, message] of cases) {
			const bytes = flacOf(streaminfo(spec), constant());
			expect(() => parseFlac(bytes)).toThrow(new FlacError(message));
			expect(() => parseAudio(bytes)).toThrow(new AudioError(message));
		}
	});

	test('no frames, a block list that runs off the end', () => {
		expect(() => parseFlac(flacOf(streaminfo({ total: 16 })))).toThrow('no audio');
		const open = flacOf(streaminfo({ total: 16 }));
		open[4] &= 0x7f; // not the last block: another should follow, and none does
		expect(() => parseFlac(open)).toThrow('damaged');
		expect(() => parseFlac(open.slice(0, 30))).toThrow(FlacError);
	});

	test('a damaged frame: either CRC, a cut, a block over the largest', () => {
		const good = flacOf(streaminfo({ total: 32 }), constant(0), constant(1));
		expect(decodeFlac(good, parseFlac(good)).length).toBe(32);

		expect(damaged(flacOf(streaminfo({ total: 32 }), constant(0), frame(16, 1, (w) => w.put(0, 1).put(0, 6).put(0, 1).put(1, 16), true)))).toThrow('damaged');
		const header = flacOf(streaminfo({ total: 32 }), constant(0));
		header[header.length - 8] ^= 0x10; // inside the frame header: its CRC-8
		expect(damaged(header)).toThrow('damaged');
		expect(damaged(good.slice(0, good.length - 3))).toThrow('damaged');
		const big = flacOf(streaminfo({ total: 32, maxBlock: 16 }), frame(32, 0, (w) => w.put(0, 1).put(0, 6).put(0, 1).put(1, 16)));
		expect(damaged(big)).toThrow('damaged');
		const sync = flacOf(streaminfo({ total: 32 }), constant(0), [0x12, 0x34, 0x56, 0x78, 0x9a, 0xbc, 0xde]);
		expect(damaged(sync)).toThrow('damaged');
	});

	test('runaway codes stop at the end of the bytes', () => {
		// A Rice partition of nothing but zeros: the unary run ends at the end of the file, not past it
		const bytes = flacOf(
			streaminfo({ total: 4096 }),
			(() => {
				const w = new Writer();
				w.put(0xfff8, 16).put(12, 4).put(5, 4).put(0, 4).put(4, 3).put(0, 1).put(0, 8);
				w.put(crc8(w.bytes), 8);
				w.put(0, 1).put(8, 6).put(0, 1).put(0, 2).put(0, 4).put(0, 4);
				for (let i = 0; i < 4000; i++) w.put(0, 8);
				return w.bytes;
			})()
		);
		expect(damaged(bytes)).toThrow('damaged');
	});
});
