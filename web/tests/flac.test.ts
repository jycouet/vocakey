// FLAC files in, the engine's audio out. libFLAC decodes (flac.ts); what is tested here is what the server holds it
// to: the fixtures (the device's own encoding and other encoders': LPC, stereo in all four decorrelations, 24-bit with
// wasted bits, rates FLAC has a code for and one it has not), each decoded sample for sample to what it was made of
// and to the bit to what the WAV of the same samples gives; frames built here bit by bit for what no encoder at hand
// writes; the count STREAMINFO gives, at which decoding stops whatever the frames hold; and everything a stranger
// could send instead.
import { describe, expect, spyOn, test } from 'bun:test';
import fs from 'node:fs';
import path from 'node:path';
import { FLACDecoder } from '@wasm-audio-decoders/flac';
import { AudioError, audioSeconds, decodeAudio, parseAudio } from '#lib/server/stt/audio.ts';
import { decodeFlac, FlacError, parseFlac } from '#lib/server/stt/flac.ts';
import { SAMPLE_RATE } from '#lib/server/stt/types.ts';
import { parseWav, toMono } from '#lib/server/stt/wav.ts';
import { FLAC_FILES, FLAC_FIXTURES, flacSources, sourceWav, type Source } from './flac-sources.ts';
import { makeWav } from './helpers.ts';

const read = (file: string): Uint8Array => new Uint8Array(fs.readFileSync(path.join(FLAC_FIXTURES, file)));
const decode = (bytes: Uint8Array): Promise<Float32Array> => decodeFlac(bytes, parseFlac(bytes));

/** The same floats, bit for bit: compared as the integers their bits make (toEqual takes -0 for 0). */
function expectBits(got: Float32Array, want: Float32Array): void {
	const bits = (a: Float32Array) => new Uint32Array(a.buffer, a.byteOffset, a.length);
	expect(bits(got)).toEqual(bits(want));
}

/** What wav.ts makes of a source's samples in a WAV file: the floats a FLAC of them must give. */
function asWav(source: Source): Float32Array {
	const wav = sourceWav(source);
	return toMono(wav, parseWav(wav));
}

/** How many times libFLAC was given something to decode, while `run` ran: STREAMINFO, then one call a frame. */
async function counted<T>(run: () => Promise<T>): Promise<{ result: T; calls: number }> {
	const spy = spyOn(FLACDecoder.prototype, 'decodeFrames');
	try {
		const result = await run();
		return { result, calls: spy.mock.calls.length };
	} finally {
		spy.mockRestore();
	}
}

describe('the fixtures', () => {
	const sources = flacSources();
	for (const { file, source } of FLAC_FILES) {
		test(`${file}: every sample as it was, and the WAV's floats to the bit`, async () => {
			const bytes = read(file);
			const flac = parseFlac(bytes);
			const want = sources[source];
			expect(flac).toMatchObject({
				channels: want.channels.length,
				sampleRate: want.rate,
				bitsPerSample: want.bits,
				frames: want.channels[0].length
			});
			const got = await decodeFlac(bytes, flac);
			expectBits(got, asWav(want));
			// and each sample of a mono source is its integer again
			if (want.channels.length === 1) {
				const full = 2 ** (want.bits - 1);
				const back = Array.from(got, (v) => v * full);
				expect(back).toEqual(Array.from(want.channels[0]));
			}
		});
	}

	test('what the engine gets from a FLAC is what it gets from its WAV, resampled or not', async () => {
		for (const [file, source] of [
			['device.flac', 'mono'],
			['mid-side.flac', 'stereo'],
			['24-bit.flac', 'wide'],
			['44k1.flac', 'mono-44k1']
		] as const) {
			const flac = read(file);
			const wav = sourceWav(sources[source]);
			expectBits(await decodeAudio(flac, parseAudio(flac)), await decodeAudio(wav, parseAudio(wav)));
		}
	});

	test("the device's: what parseAudio and decodeAudio make of it", async () => {
		const bytes = read('device.flac');
		const format = parseAudio(bytes);
		expect(format.container).toBe('flac');
		expect(audioSeconds(format)).toBe(0.75);
		expect((await decodeAudio(bytes, format)).length).toBe(12000);
	});

	test('other rates come out at 16 kHz', async () => {
		for (const [file, rate] of [['8k.flac', 8000], ['44k1.flac', 44100], ['11025.flac', 11025]] as const) {
			const bytes = read(file);
			const format = parseAudio(bytes);
			expect(format.sampleRate).toBe(rate);
			expect((await decodeAudio(bytes, format)).length).toBe(Math.floor((12000 * SAMPLE_RATE) / rate));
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

interface FrameSpec {
	/** 16 by default, coded in the header; 0 leaves it to STREAMINFO */
	bits?: number;
	sizeCode?: number;
	/** the rate's code: 5 (16 kHz) by default, 0 for STREAMINFO's */
	rateCode?: number;
	channels?: number;
	/** the number is the first sample's, not the frame's */
	variable?: boolean;
	/** its CRC-16 wrong */
	damage?: boolean;
}

const SIZE_CODES: Record<number, number> = { 8: 1, 12: 2, 16: 4, 20: 5, 24: 6 };

/** A frame of n samples at 16 kHz, numbered `number`, each channel's subframe written by `body`. */
function frame(n: number, number: number, body: (w: Writer, channel: number) => void, spec: FrameSpec = {}): number[] {
	const { bits = 16, channels = 1 } = spec;
	const w = new Writer();
	w.put(spec.variable ? 0xfff9 : 0xfff8, 16).put(7, 4).put(spec.rateCode ?? 5, 4);
	w.put(channels - 1, 4).put(spec.sizeCode ?? SIZE_CODES[bits], 3).put(0, 1);
	// The number as UTF-8 codes a character
	if (number < 0x80) w.put(number, 8);
	else if (number < 0x800) w.put(0xc0 | (number >> 6), 8).put(0x80 | (number & 0x3f), 8);
	else w.put(0xe0 | (number >> 12), 8).put(0x80 | ((number >> 6) & 0x3f), 8).put(0x80 | (number & 0x3f), 8);
	w.put(n - 1, 16);
	w.put(crc8(w.bytes), 8);
	for (let c = 0; c < channels; c++) body(w, c);
	w.align();
	const c = crc16(w.bytes);
	w.put(spec.damage ? c ^ 1 : c, 16);
	return w.bytes;
}

/** A constant subframe: every sample `value`. */
const constant =
	(value: number, bits = 16) =>
	(w: Writer) =>
		w.put(0, 1).put(0, 6).put(0, 1).put(value < 0 ? value + 2 ** bits : value, bits);

/** A verbatim subframe of these samples, per channel. */
const verbatim =
	(values: number[][], bits = 16) =>
	(w: Writer, channel: number) => {
		w.put(0, 1).put(1, 6).put(0, 1);
		for (const v of values[channel]) w.put(v < 0 ? v + 2 ** bits : v, bits);
	};

const flacOf = (...parts: number[][]): Uint8Array => new Uint8Array(parts.flat());
const asFloats = (values: number[]): number[] => values.map((v) => v / 32768);

describe('frames no encoder at hand writes', () => {
	test('a constant subframe, wasted bits, an escaped partition', async () => {
		const first = frame(16, 0, constant(-1234));
		// Verbatim, with 3 wasted bits: 13 bits each, shifted back up
		const wasted = frame(16, 1, (w) => {
			w.put(0, 1).put(1, 6).put(1, 1).put(0, 2).put(1, 1); // wasted: unary 2 zeros then 1 = 3 bits
			for (let i = 0; i < 16; i++) w.put((i - 8) & 0x1fff, 13);
		});
		// Fixed order 1, Rice with 5-bit parameters, two partitions: the first escaped to 6-bit raw values, the
		// second an ordinary parameter of 2
		const escaped = frame(16, 2, (w) => {
			w.put(0, 1).put(9, 6).put(0, 1); // fixed, order 1
			w.put(100, 16); // warm-up
			w.put(1, 2).put(1, 4); // 5-bit parameters, 2 partitions of 8
			w.put(31, 5).put(6, 5); // escaped, 6 bits each: 7 residuals
			for (let i = 1; i < 8; i++) w.put(-i & 0x3f, 6);
			w.put(2, 5); // parameter 2: residuals of +1: folded 2 = 0b10 -> unary 0, then '1', then '10'
			for (let i = 8; i < 16; i++) w.put(1, 1).put(2, 2);
		});
		const got = [...(await decode(flacOf(streaminfo({ total: 48 }), first, wasted, escaped)))];
		const want: number[] = [];
		for (let i = 0; i < 16; i++) want.push(-1234);
		for (let i = 0; i < 16; i++) want.push((i - 8) * 8);
		let v = 100;
		want.push(v);
		for (let i = 1; i < 8; i++) want.push((v -= i));
		for (let i = 8; i < 16; i++) want.push((v += 1));
		expect(got).toEqual(asFloats(want));
	});

	test('numbers past 127, the frame\'s or its first sample\'s: two bytes', async () => {
		// 130 frames numbered 0 to 129
		const fixed = Array.from({ length: 130 }, (_, i) => frame(16, i, constant(i)));
		const got = await decode(flacOf(streaminfo({ total: 130 * 16 }), ...fixed));
		expect(got.length).toBe(130 * 16);
		expect([got[0], got[16 * 128], got[16 * 129 + 15]]).toEqual(asFloats([0, 128, 129]));
		// Variable block sizes: each frame numbered by its first sample, 16 more each time
		const variable = Array.from({ length: 10 }, (_, i) => frame(16, i * 16, constant(i), { variable: true }));
		const decoded = await decode(flacOf(streaminfo({ total: 160 }), ...variable));
		expect([decoded[16 * 8], decoded[16 * 9]]).toEqual(asFloats([8, 9]));
	});

	test('8, 16 and 24 bits at their extremes: each sample exact, and the WAV\'s floats to the bit', async () => {
		for (const bits of [8, 16, 24] as const) {
			const max = 2 ** (bits - 1) - 1;
			const min = -(2 ** (bits - 1));
			const left = [0, 1, -1, 2, -2, max, min, max - 1, min + 1, 3, -3, 1000 % max, -1000 % max, 5, -5, 0];
			const right = left.map((v) => (v === min ? max : -v)).reverse();
			for (const channels of [1, 2]) {
				const values = [left, right].slice(0, channels);
				const one = frame(16, 0, verbatim(values, bits), { bits, channels });
				const bytes = flacOf(streaminfo({ total: 16, bits, channels }), one);
				const got = await decode(bytes);
				expectBits(got, asWav({ rate: 16000, bits, channels: values.map((v) => Int32Array.from(v)) }));
				if (channels === 1) expect([...got]).toEqual(left.map((v) => v / 2 ** (bits - 1)));
			}
		}
	});

	test('a rate and a sample size left to STREAMINFO', async () => {
		const bytes = flacOf(streaminfo({ total: 16 }), frame(16, 0, constant(7), { rateCode: 0, sizeCode: 0 }));
		expect([...(await decode(bytes))]).toEqual(asFloats(new Array(16).fill(7)));
	});
});

describe('the count STREAMINFO gives', () => {
	test('a file that ends before its count: what there is', async () => {
		const one = frame(16, 0, constant(7));
		expect((await decode(flacOf(streaminfo({ total: 1000 }), one))).length).toBe(16);
	});

	test('frames that hold more than the count: decoding stops at it', async () => {
		const bytes = flacOf(streaminfo({ total: 10 }), frame(16, 0, constant(7)), frame(16, 1, constant(8)));
		const { result, calls } = await counted(() => decode(bytes));
		expect([...result]).toEqual(asFloats(new Array(10).fill(7)));
		// STREAMINFO and the first frame: the second is never decoded
		expect(calls).toBe(2);

		// The device's file, claiming 5,000 of its 12,000 samples: the first 5,000, from two of its three frames
		const device = read('device.flac');
		const whole = await decode(device);
		const short = device.slice();
		new DataView(short.buffer).setUint32(22, 5000);
		const claimed = await counted(() => decode(short));
		expectBits(claimed.result, whole.subarray(0, 5000));
		expect(claimed.calls).toBe(1 + 2);
	});

	test('a bomb: hours of constant frames in a few hundred kilobytes, claiming one second, decode one frame', async () => {
		// 20,000 frames of 65,535 samples, 13 bytes each: 1.3 billion samples, 23 hours at 16 kHz, in 260 kB. Decoded
		// whole, that is 5 GB of floats. STREAMINFO says 16,000 samples, and a frame may hold 65,535.
		const frames = Array.from({ length: 20_000 }, (_, i) => frame(65535, i, constant(1)));
		const bytes = flacOf(streaminfo({ total: 16000, maxBlock: 65535 }), ...frames);
		expect(bytes.length).toBeLessThan(300_000);
		const started = performance.now();
		const { result, calls } = await counted(() => decode(bytes));
		expect(result.length).toBe(16000);
		expect(calls).toBe(2);
		// one frame decoded, and one frame's header read past it: milliseconds, on any machine
		expect(performance.now() - started).toBeLessThan(2000);
	});
});

describe('refused', () => {
	const one = (number = 0, spec: FrameSpec = {}) => frame(16, number, constant(1), spec);
	/** Decoding refuses it as damaged. */
	const damaged = (bytes: Uint8Array) =>
		expect(decode(bytes)).rejects.toThrow(new FlacError('The FLAC file is damaged.'));

	test('neither WAV nor FLAC, by parseAudio', () => {
		const ogg = new TextEncoder().encode('OggS\u0000\u0002\u0000\u0000\u0000\u0000\u0000\u0000 opus');
		for (const bytes of [ogg, new Uint8Array(0), new Uint8Array([0x66, 0x4c])]) {
			expect(() => parseAudio(bytes)).toThrow(new AudioError('Only WAV or FLAC audio is accepted.'));
		}
		expect(parseAudio(makeWav()).container).toBe('wav');
	});

	test('a STREAMINFO that says no length, or what this server does not take', () => {
		const bits = 'The FLAC file must have 8, 16 or 24 bits a sample.';
		const cases: Array<[StreamSpec, string]> = [
			[{ total: 0 }, 'The FLAC file must say how long it is.'],
			[{ total: 16, rate: 96000 }, "The FLAC file's sample rate must be 8 to 48 kHz."],
			[{ total: 16, rate: 4000 }, "The FLAC file's sample rate must be 8 to 48 kHz."],
			// what libFLAC's wrapper turns into floats with no divisor: infinities
			[{ total: 16, bits: 32 }, bits],
			[{ total: 16, bits: 20 }, bits],
			[{ total: 16, bits: 12 }, bits],
			[{ total: 16, bits: 4 }, bits],
			[{ total: 16, minBlock: 8 }, 'The FLAC file is damaged.'],
			[{ total: 16, minBlock: 4096, maxBlock: 16 }, 'The FLAC file is damaged.']
		];
		for (const [spec, message] of cases) {
			const bytes = flacOf(streaminfo(spec), one());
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

	test('a damaged frame: either CRC, a cut, a block over the largest, lost sync, a frame missing', async () => {
		const good = flacOf(streaminfo({ total: 32 }), one(0), one(1));
		expect((await decode(good)).length).toBe(32);

		await damaged(flacOf(streaminfo({ total: 32 }), one(0), one(1, { damage: true })));
		await damaged(flacOf(streaminfo({ total: 32 }), one(0, { damage: true }), one(1)));
		const header = flacOf(streaminfo({ total: 32 }), one(0));
		header[header.length - 8] ^= 0x10; // inside the frame header: its CRC-8
		await damaged(header);
		await damaged(good.slice(0, good.length - 3));
		await damaged(flacOf(streaminfo({ total: 32, maxBlock: 16 }), frame(32, 0, constant(1))));
		await damaged(flacOf(streaminfo({ total: 32 }), one(0), [0x12, 0x34, 0x56, 0x78, 0x9a, 0xbc, 0xde]));
		// bytes after the last frame that are not a frame (a tag some programs append), the count complete or not:
		// nothing then says where that frame ends
		await damaged(flacOf(streaminfo({ total: 32 }), one(0), one(1), [0x54, 0x41, 0x47, 0x01]));
		await damaged(flacOf(streaminfo({ total: 32 }), one(0), [0x12, 0x34], one(1)));
		// frame 1 is missing, or comes twice
		await damaged(flacOf(streaminfo({ total: 32 }), one(0), one(2)));
		await damaged(flacOf(streaminfo({ total: 48 }), one(0), one(0), one(1)));
		// a frame of another stream: two channels, 24 bits, 44.1 kHz
		await damaged(flacOf(streaminfo({ total: 32 }), one(0), one(1, { channels: 2 })));
		await damaged(flacOf(streaminfo({ total: 32 }), one(0), frame(16, 1, constant(1, 24), { bits: 24 })));
		await damaged(flacOf(streaminfo({ total: 32 }), one(0), one(1, { rateCode: 9 })));
	});

	test('a frame whose CRCs hold but which libFLAC cannot decode; and libFLAC says nothing in the log', async () => {
		// A reserved subframe type (2), in a frame whose CRC-16 is right
		const reserved = frame(16, 0, (w) => w.put(0, 1).put(2, 6).put(0, 1).put(0, 16));
		const logged = spyOn(console, 'error');
		try {
			await damaged(flacOf(streaminfo({ total: 16 }), reserved));
			expect(logged).not.toHaveBeenCalled();
		} finally {
			logged.mockRestore();
		}
		// The same through decodeAudio: an AudioError, the client's 400
		const bytes = flacOf(streaminfo({ total: 16 }), reserved);
		await expect(decodeAudio(bytes, parseAudio(bytes))).rejects.toThrow(new AudioError('The FLAC file is damaged.'));
	});

	test('a frame larger than libFLAC takes at once: refused, not decoded in part', async () => {
		// Four channels of 24-bit verbatim, 65,535 samples: 786 kB, over the 512 kB the library hands libFLAC at a
		// time. Valid FLAC, which no recorder writes
		const n = 65535;
		const head = [0xff, 0xf8, 0x75, (3 << 4) | (6 << 1), 0, (n - 1) >> 8, (n - 1) & 0xff];
		head.push(crc8(head));
		const body = new Uint8Array(4 * (1 + n * 3));
		for (let c = 0; c < 4; c++) body[c * (1 + n * 3)] = 0x02; // verbatim, every sample 0
		const all = [...head, ...body];
		const crc = crc16(all);
		const info = streaminfo({ total: n, maxBlock: n, channels: 4, bits: 24 });
		const bytes = new Uint8Array([...info, ...all, crc >> 8, crc & 0xff]);
		await damaged(bytes);
	});

	test('runaway codes stop at the end of the bytes', async () => {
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
		await damaged(bytes);
	});

	test('a crafted run of frame headers: refused in one pass, not one pass for each', async () => {
		// A real header, then 4 MB of headers whose CRC-8 holds and whose frames never do: what took codec-parser,
		// the library's own frame finder, seconds for each 512 kB
		const fake = (number: number) => {
			const h = [0xff, 0xf8, 0xc5, 0x08, number & 0x7f];
			return [...h, crc8(h)];
		};
		const info = streaminfo({ total: 16000 });
		const bytes = new Uint8Array(info.length + 4_000_002);
		bytes.set(info);
		for (let i = 0, at = info.length; at < bytes.length; i++, at += 6) bytes.set(fake(i), at);
		const started = performance.now();
		await damaged(bytes);
		expect(performance.now() - started).toBeLessThan(2000);
	});
});
