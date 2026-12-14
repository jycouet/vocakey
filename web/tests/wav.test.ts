// WAV files in, the engine's audio out: every PCM kind, channel counts and rates; what is not a PCM WAV is refused.
import { describe, expect, test } from 'bun:test';
import { SAMPLE_RATE } from '#lib/server/stt/types.ts';
import { decodeWav, parseWav, resample, toMono, wavSeconds, WavError } from '#lib/server/stt/wav.ts';
import { makeWav, toneLevel } from './helpers.ts';

const decode = (bytes: Uint8Array): Float32Array => decodeWav(bytes, parseWav(bytes));

describe('parseWav', () => {
	test('what the device sends: 16 kHz mono 16-bit', () => {
		const wav = parseWav(makeWav({ seconds: 2 }));
		expect(wav).toEqual({
			format: 1,
			channels: 1,
			sampleRate: 16000,
			bitsPerSample: 16,
			blockAlign: 2,
			dataOffset: 44,
			frames: 32000
		});
		expect(wavSeconds(wav)).toBe(2);
	});

	test('chunks before the data are skipped, odd ones with their pad byte', () => {
		const wav = parseWav(makeWav({ listBytes: 13 }));
		expect(wav.dataOffset).toBe(44 + 8 + 14);
		expect(wav.frames).toBe(16000);
	});

	test('a streamed file, whose data chunk does not say how long it is', () => {
		for (const dataLength of [0, 0xffffffff]) {
			expect(parseWav(makeWav({ dataLength, seconds: 0.5 })).frames).toBe(8000);
		}
	});

	test('a data chunk that says more than there is', () => {
		const bytes = makeWav({ seconds: 1 }).slice(0, 44 + 1001);
		expect(parseWav(bytes).frames).toBe(500);
	});

	test('extensible format', () => {
		const wav = parseWav(makeWav({ bits: 24, channels: 2, extensible: true }));
		expect([wav.format, wav.bitsPerSample, wav.channels]).toEqual([1, 24, 2]);
	});

	test('not a WAV at all', () => {
		const cases: Uint8Array[] = [
			new Uint8Array(0),
			new TextEncoder().encode('hello'),
			new TextEncoder().encode('ID3\u0003\u0000\u0000\u0000\u0000\u0000\u0000 an mp3, by its tag'),
			new TextEncoder().encode('OggS\u0000\u0002 an ogg file, long enough to have a header'),
			new TextEncoder().encode('fLaC\u0000\u0000\u0000" a flac file, long enough too'),
			new TextEncoder().encode('RF64ÿÿÿÿWAVEds64'),
			new TextEncoder().encode('RIFF\u0010\u0000\u0000\u0000AVI LIST')
		];
		for (const bytes of cases) {
			expect(() => parseWav(bytes)).toThrow(new WavError('Only WAV audio is accepted.'));
		}
	});

	test('a compressed WAV', () => {
		for (const tag of [2 /* ADPCM */, 6 /* A-law */, 7 /* µ-law */, 0x55 /* MP3 */]) {
			const bytes = makeWav();
			new DataView(bytes.buffer).setUint16(20, tag, true);
			expect(() => parseWav(bytes)).toThrow('Only uncompressed PCM WAV audio is accepted.');
		}
		// 64-bit floats, and a 12-bit file
		const double = makeWav({ float: true });
		new DataView(double.buffer).setUint16(34, 64, true);
		expect(() => parseWav(double)).toThrow('Only uncompressed PCM WAV');
		const twelve = makeWav();
		new DataView(twelve.buffer).setUint16(34, 12, true);
		expect(() => parseWav(twelve)).toThrow('Only uncompressed PCM WAV');
	});

	test('a header that does not add up', () => {
		const align = makeWav();
		new DataView(align.buffer).setUint16(32, 3, true);
		expect(() => parseWav(align)).toThrow('damaged');

		const noChannels = makeWav();
		new DataView(noChannels.buffer).setUint16(22, 0, true);
		expect(() => parseWav(noChannels)).toThrow('channels');

		const rate = makeWav();
		new DataView(rate.buffer).setUint32(24, 0, true);
		expect(() => parseWav(rate)).toThrow('sample rate');

		// fmt cut short, and a file that ends before its data chunk
		expect(() => parseWav(makeWav().slice(0, 30))).toThrow(WavError);
		expect(() => parseWav(makeWav().slice(0, 36))).toThrow('no audio');

		// a chunk whose length runs past the end of the file
		const runaway = makeWav({ listBytes: 8 });
		new DataView(runaway.buffer).setUint32(40, 0xfffffff0, true);
		expect(() => parseWav(runaway)).toThrow(WavError);
	});
});

describe('the sample rate', () => {
	const at = (rate: number): Uint8Array => {
		const wav = makeWav({ seconds: 0.01 });
		new DataView(wav.buffer).setUint32(24, rate, true);
		return wav;
	};

	test('8 to 48 kHz is taken', () => {
		for (const rate of [8000, 8001, 11025, 16000, 22050, 32000, 44100, 47999, 48000]) {
			expect(parseWav(at(rate)).sampleRate).toBe(rate);
		}
	});

	test('any other is refused, in words a device can show', () => {
		// 383,999 Hz once made the server build a kernel of 800,000 weights for a file of 45 bytes
		for (const rate of [0, 1, 1000, 7999, 48001, 96000, 192000, 383999, 384000, 0xffffffff]) {
			expect(() => parseWav(at(rate))).toThrow(new WavError("The WAV file's sample rate must be 8 to 48 kHz."));
		}
	});
});

describe('toMono', () => {
	test('every sample width gives the same tone', () => {
		const want = 0.5;
		for (const spec of [{ bits: 8 }, { bits: 16 }, { bits: 24 }, { bits: 32 }, { float: true }]) {
			const pcm = decode(makeWav({ ...spec, seconds: 0.5, hz: 400, level: want }));
			expect(pcm.length).toBe(8000);
			// 8 bits are coarse: 1/128 a step
			expect(Math.abs(toneLevel(pcm, 16000, 400) - want)).toBeLessThan(spec.bits === 8 ? 0.01 : 0.001);
			expect(Math.max(...pcm)).toBeLessThanOrEqual(1);
		}
	});

	test('the extremes of each width stay in [-1, 1]', () => {
		const bytes = makeWav({ bits: 16, seconds: 4 / 16000 });
		const view = new DataView(bytes.buffer);
		view.setInt16(44, -32768, true);
		view.setInt16(46, 32767, true);
		const pcm = decode(bytes);
		expect(pcm[0]).toBe(-1);
		expect(pcm[1]).toBeCloseTo(32767 / 32768, 6);
	});

	test('channels are averaged into one', () => {
		const stereo = makeWav({ channels: 2, perChannel: [0.8, 0.2], hz: 400, seconds: 0.5 });
		expect(toneLevel(decode(stereo), 16000, 400)).toBeCloseTo(0.5, 3);
		const six = makeWav({ channels: 6, perChannel: [0.6, 0, 0, 0, 0, 0], hz: 400, seconds: 0.5, bits: 24 });
		expect(toneLevel(decode(six), 16000, 400)).toBeCloseTo(0.1, 3);
	});

	test('floats out of range and not numbers', () => {
		const bytes = makeWav({ float: true, seconds: 4 / 16000 });
		const view = new DataView(bytes.buffer);
		view.setFloat32(44, 3, true);
		view.setFloat32(48, -7, true);
		view.setFloat32(52, NaN, true);
		view.setFloat32(56, Infinity, true);
		expect([...toMono(bytes, parseWav(bytes))]).toEqual([1, -1, 0, 0]);
	});
});

describe('resample', () => {
	test('the same rate is left alone', () => {
		const input = new Float32Array([0.1, 0.2, 0.3]);
		expect(resample(input, 16000, 16000)).toBe(input);
	});

	test('the length follows the rate', () => {
		for (const [rate, seconds] of [
			[8000, 1],
			[11025, 1],
			[22050, 1],
			[44100, 1],
			[48000, 1],
			[47999, 0.5],
			[12345, 1]
		]) {
			const pcm = decode(makeWav({ rate, seconds }));
			expect(pcm.length).toBe(Math.floor(Math.round(rate * seconds) * (SAMPLE_RATE / rate)));
		}
	});

	test('a tone in the speech band comes through at its level, from every rate', () => {
		for (const rate of [8000, 11025, 22050, 32000, 44100, 48000, 47999, 12345]) {
			const pcm = decode(makeWav({ rate, hz: 1000, level: 0.5, seconds: 1 }));
			expect(Math.abs(toneLevel(pcm, SAMPLE_RATE, 1000) - 0.5)).toBeLessThan(0.005);
		}
	});

	test('going down in rate, what is above the new Nyquist frequency is removed, not folded back', () => {
		// 12 kHz at 48 kHz would land on 4 kHz at 16 kHz if it were only decimated
		const pcm = decode(makeWav({ rate: 48000, hz: 12000, level: 0.5, seconds: 1 }));
		expect(toneLevel(pcm, SAMPLE_RATE, 4000)).toBeLessThan(0.0005);
		expect(Math.max(...pcm.slice(1000, -1000).map(Math.abs))).toBeLessThan(0.001);
		// and 10 kHz at 44.1 kHz on 6 kHz
		const other = decode(makeWav({ rate: 44100, hz: 10000, level: 0.5, seconds: 1 }));
		expect(toneLevel(other, SAMPLE_RATE, 6000)).toBeLessThan(0.0005);
	});

	test('going up in rate adds no image of the tone', () => {
		// 3 kHz at 8 kHz has its image at 5 kHz
		const pcm = decode(makeWav({ rate: 8000, hz: 3000, level: 0.5, seconds: 1 }));
		expect(toneLevel(pcm, SAMPLE_RATE, 3000)).toBeCloseTo(0.5, 2);
		expect(toneLevel(pcm, SAMPLE_RATE, 5000)).toBeLessThan(0.0005);
	});

	test('a clip too short to come out as one sample is empty, and no kernel is made for it', () => {
		// One sample at 383,999 Hz: the kernel alone took 20 ms, and was thrown away
		const started = performance.now();
		for (let i = 0; i < 50; i++) expect(resample(new Float32Array(1), 383_999, 16000).length).toBe(0);
		expect(performance.now() - started).toBeLessThan(50);
		expect(resample(new Float32Array(2), 47_999, 16000).length).toBe(0);
		expect(resample(new Float32Array(3), 47_999, 16000).length).toBe(1);
		const wav = makeWav({ rate: 48000, seconds: 0 });
		expect(decode(wav).length).toBe(0);
	});

	test('a steady level stays steady, ends included', () => {
		const pcm = resample(new Float32Array(4410).fill(0.25), 44100, 16000);
		for (const v of pcm) expect(v).toBeCloseTo(0.25, 5);
	});
});
