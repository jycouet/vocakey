// A FLAC file's audio, as wav.ts gives a WAV file's: one channel of floats at the file's own rate.
//
// libFLAC decodes it: Xiph's reference decoder, compiled to WebAssembly (@wasm-audio-decoders/flac). What is here
// reads the headers around the audio (RFC 9639), as wav.ts reads a WAV file's, and holds the decoding to them:
//
// - STREAMINFO says how many samples there are, so the server knows how long a recording is before anything is
//   decoded (the 120 s limit), as it does a WAV's from its header. A FLAC that does not say is refused. Reading it
//   (parseFlac) costs nothing, and is all the server's main thread does with a recording.
// - Each frame's header says how many samples the frame holds. Decoding (decodeFlac, on the engine's thread, like a
//   WAV's conversion: slot.ts) gives libFLAC one frame at a time and stops at the count STREAMINFO gave, whatever the
//   frames claim, and no frame may hold more than STREAMINFO says frames do. So memory and time go by that count,
//   which the service has held to its limit, and by the size of the upload: a few bytes of FLAC can claim hours.
//
// libFLAC takes a stream a whole frame at a time, and a FLAC frame does not say how long it is: it ends where its
// CRC-16 holds and the next frame's header starts. frames() finds that place in one pass, the CRC kept as it goes.
// (The library's own frame finder, codec-parser, computes the CRC again from the frame's start at every place that
// looks like a header: a crafted 512 KB of them took it 5 s, and an upload holds eight.) Frames follow each other
// with nothing between them and are numbered in order; libFLAC checks both CRCs again, and every frame must come out
// as the samples its header said, with no error, or the file is damaged.
//
// The samples come out exact: see decodeFlac.

import { FLACDecoder, type FLACDecodedAudio } from '@wasm-audio-decoders/flac';

export class FlacError extends Error {}

export interface FlacFormat {
	channels: number;
	sampleRate: number;
	bitsPerSample: number;
	/** samples in each channel, as STREAMINFO says */
	frames: number;
	/** the most samples a frame may hold, in each channel */
	maxBlock: number;
	/** where the first frame starts */
	dataOffset: number;
}

const NOT_FLAC = 'Only WAV or FLAC audio is accepted.';
const BROKEN = 'The FLAC file is damaged.';

const MAX_CHANNELS = 8;
/** As for a WAV file (wav.ts): from a telephone's rate to a sound card's. */
const MIN_RATE = 8000;
const MAX_RATE = 48_000;
/** The sample sizes the library gives exactly (see decodeFlac): any other comes out of it as infinities, and 32 bits
 *  do not fit in a float. */
const BITS = [8, 16, 24];
/** "fLaC", and STREAMINFO with its own header: 4 + 4 + 34 bytes. */
const STREAMINFO_END = 42;

/** Where the samples are and what they are, from the file's metadata. Reads no audio. */
export function parseFlac(bytes: Uint8Array): FlacFormat {
	if (bytes.byteLength < STREAMINFO_END || String.fromCharCode(...bytes.subarray(0, 4)) !== 'fLaC') {
		throw new FlacError(NOT_FLAC);
	}
	const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
	// The first block is STREAMINFO, 34 bytes (8.2)
	const first = view.getUint32(4);
	if (((first >>> 24) & 0x7f) !== 0 || (first & 0xffffff) !== 34) throw new FlacError(BROKEN);
	const at = 8;
	const minBlock = view.getUint16(at);
	const maxBlock = view.getUint16(at + 2);
	const packed = view.getUint32(at + 10); // rate (20 bits), channels - 1 (3), bits - 1 (5), and 4 bits of the count
	const sampleRate = packed >>> 12;
	const channels = ((packed >>> 9) & 7) + 1;
	const bitsPerSample = ((packed >>> 4) & 31) + 1;
	const frames = (packed & 15) * 2 ** 32 + view.getUint32(at + 14);

	if (minBlock < 16 || maxBlock < minBlock) throw new FlacError(BROKEN);
	if (channels > MAX_CHANNELS) throw new FlacError('The FLAC file has too many channels.');
	if (!BITS.includes(bitsPerSample)) throw new FlacError('The FLAC file must have 8, 16 or 24 bits a sample.');
	if (sampleRate < MIN_RATE || sampleRate > MAX_RATE) {
		throw new FlacError("The FLAC file's sample rate must be 8 to 48 kHz.");
	}
	if (frames === 0) throw new FlacError('The FLAC file must say how long it is.');

	// The other blocks, to where the frames start
	let offset = 4;
	for (;;) {
		if (offset + 4 > bytes.byteLength) throw new FlacError(BROKEN);
		const head = view.getUint32(offset);
		const type = (head >>> 24) & 0x7f;
		if (type === 127) throw new FlacError(BROKEN);
		offset += 4 + (head & 0xffffff);
		if (head & 0x80000000) break;
	}
	if (offset >= bytes.byteLength) throw new FlacError('The FLAC file has no audio in it.');
	return { channels, sampleRate, bitsPerSample, frames, maxBlock, dataOffset: offset };
}

/** How long the audio is, in seconds. */
export const flacSeconds = (flac: FlacFormat): number => flac.frames / flac.sampleRate;

const CRC8 = new Uint8Array(256);
const CRC16 = new Uint16Array(256);
for (let i = 0; i < 256; i++) {
	let c8 = i;
	let c16 = i << 8;
	for (let k = 0; k < 8; k++) {
		c8 = c8 & 0x80 ? ((c8 << 1) ^ 0x07) & 0xff : (c8 << 1) & 0xff;
		c16 = c16 & 0x8000 ? ((c16 << 1) ^ 0x8005) & 0xffff : (c16 << 1) & 0xffff;
	}
	CRC8[i] = c8;
	CRC16[i] = c16;
}

/** The sample rates a frame header names by its code (9.1.2); 0: STREAMINFO's, -1: given after the header. */
const RATES = [0, 88200, 176400, 192000, 8000, 16000, 22050, 24000, 32000, 44100, 48000, 96000, -1, -1, -1, -1];
/** The sample sizes by code (9.1.4); 0: STREAMINFO's, -1: reserved. */
const SIZES = [0, 8, 12, -1, 16, 20, 24, 32];

interface FrameHeader {
	/** samples in each channel */
	samples: number;
	/** blocking strategy: the number is the first sample's (variable) or the frame's (fixed) */
	variable: boolean;
	number: number;
	channels: number;
	/** 0: STREAMINFO's */
	sampleRate: number;
	/** 0: STREAMINFO's */
	bitsPerSample: number;
	/** bytes, with the CRC-8 */
	length: number;
}

/** The frame header at `at` (9.1), if one is there: its codes valid and its CRC-8 right. Reads nothing past the end. */
function frameHeader(bytes: Uint8Array, at: number): FrameHeader | undefined {
	const end = bytes.byteLength;
	if (at + 6 > end || bytes[at] !== 0xff || (bytes[at + 1] & 0xfe) !== 0xf8 || bytes[at + 3] & 1) return undefined;
	const variable = (bytes[at + 1] & 1) === 1;
	const sizeCode = bytes[at + 2] >>> 4;
	const rateCode = bytes[at + 2] & 15;
	const assignment = bytes[at + 3] >>> 4;
	const bitsPerSample = SIZES[(bytes[at + 3] >>> 1) & 7];
	if (sizeCode === 0 || rateCode === 15 || assignment > 10 || bitsPerSample < 0) return undefined;

	// The number, coded as UTF-8 codes a character, up to 7 bytes
	const lead = bytes[at + 4];
	let ones = 0;
	while (ones < 8 && lead & (0x80 >>> ones)) ones++;
	if (ones === 1 || ones === 8) return undefined;
	const extra = ones === 0 ? 0 : ones - 1;
	let i = at + 5;
	if (i + extra > end) return undefined;
	let number = lead & (0x7f >>> ones);
	for (let k = 0; k < extra; k++, i++) {
		if ((bytes[i] & 0xc0) !== 0x80) return undefined;
		number = number * 64 + (bytes[i] & 0x3f);
	}

	// The block size and the rate, when they follow, then the CRC-8 of all of it
	const after = (sizeCode === 6 ? 1 : sizeCode === 7 ? 2 : 0) + (rateCode === 12 ? 1 : rateCode >= 13 ? 2 : 0);
	if (i + after + 1 > end) return undefined;
	let samples: number;
	if (sizeCode === 1) samples = 192;
	else if (sizeCode <= 5) samples = 576 * 2 ** (sizeCode - 2);
	else if (sizeCode === 6) samples = bytes[i++] + 1;
	else if (sizeCode === 7) samples = ((bytes[i++] << 8) | bytes[i++]) + 1;
	else samples = 256 * 2 ** (sizeCode - 8);
	let sampleRate = RATES[rateCode];
	if (rateCode === 12) sampleRate = bytes[i++] * 1000;
	else if (rateCode === 13) sampleRate = (bytes[i++] << 8) | bytes[i++];
	else if (rateCode === 14) sampleRate = ((bytes[i++] << 8) | bytes[i++]) * 10;
	let crc = 0;
	for (let k = at; k < i; k++) crc = CRC8[crc ^ bytes[k]];
	if (crc !== bytes[i]) return undefined;

	const channels = assignment < 8 ? assignment + 1 : 2;
	return { samples, variable, number, channels, sampleRate, bitsPerSample, length: i + 1 - at };
}

/** Whether a frame with this header may follow `last` in this stream: its channels, rate and sample size (or
 *  STREAMINFO's), no more samples than its largest block, and the next number (the first frame's may be any). */
function fits(header: FrameHeader, flac: FlacFormat, last?: FrameHeader): boolean {
	const { channels, sampleRate, bitsPerSample, samples, variable, number } = header;
	if (channels !== flac.channels || samples > flac.maxBlock) return false;
	if (sampleRate !== 0 && sampleRate !== flac.sampleRate) return false;
	if (bitsPerSample !== 0 && bitsPerSample !== flac.bitsPerSample) return false;
	if (!last) return true;
	return variable === last.variable && number === (variable ? last.number + last.samples : last.number + 1);
}

interface Frame {
	start: number;
	end: number;
	/** in each channel */
	samples: number;
}

/**
 * The frames, in order, from where the metadata ends. Each starts where the last ended, and ends at the first place
 * where its CRC-16 holds (the CRC of a frame with its own CRC at its end is 0) and a frame header starts, or the
 * bytes end. That header must be the next frame's, of this stream: anything else is a damaged file. One pass over the
 * bytes, however many places look like a header.
 */
function* frames(bytes: Uint8Array, flac: FlacFormat): Generator<Frame> {
	const length = bytes.byteLength;
	let start = flac.dataOffset;
	let header = frameHeader(bytes, start);
	if (!header || !fits(header, flac)) throw new FlacError(BROKEN);
	for (;;) {
		let crc = 0;
		let p = start;
		let next: FrameHeader | undefined;
		for (; p < start + header.length; p++) crc = ((crc << 8) & 0xffff) ^ CRC16[(crc >>> 8) ^ bytes[p]];
		while (p < length) {
			crc = ((crc << 8) & 0xffff) ^ CRC16[(crc >>> 8) ^ bytes[p++]];
			if (crc === 0 && p < length && bytes[p] === 0xff && (next = frameHeader(bytes, p))) break;
		}
		// The bytes end inside the frame, or what follows it is not the next frame of this stream
		if (crc !== 0 || (next && !fits(next, flac, header))) throw new FlacError(BROKEN);
		yield { start, end: p, samples: header.samples };
		if (!next) return;
		start = p;
		header = next;
	}
}

/**
 * The file's samples as one channel of floats in [-1, 1], at the file's own rate, exactly as wav.ts gives the same
 * samples in a WAV file. No more than STREAMINFO's count: a file that ends sooner gives what there is.
 *
 * The library gives a sample s of b bits as the single-precision float s / (2^(b-1) - 1): 0x7F, 0x7FFF and 0x7FFFFF
 * for 8, 16 and 24 bits (write_cb in its flac_decoder.c, which leaves the divisor unset for any other size but 32: it
 * comes out as 0, and the samples as infinities). s and the divisor are exact in a float, and the division rounds
 * once, so the float is within 2^-24 of the quotient, relatively: multiplied back (exactly, in a double), within
 * |s| * 2^-24 < 0.5 of s for b up to 24, and Math.round() gives s again. Each s is then scaled as wav.ts scales an
 * integer sample (s / 2^(b-1)), and the channels are averaged in the same order with the same operations: the floats
 * are the WAV's to the bit.
 */
export async function decodeFlac(bytes: Uint8Array, flac: FlacFormat): Promise<Float32Array> {
	const { channels, bitsPerSample: bits, frames: total } = flac;
	if (total > 2 ** 31) throw new FlacError(BROKEN);
	const out = new Float32Array(total);
	const divisor = 2 ** (bits - 1) - 1;
	const full = 2 ** (bits - 1);

	const decoder = new FLACDecoder();
	await decoder.ready;
	try {
		// STREAMINFO first, marked as the last block: a frame header may leave its rate and sample size to it
		const info = bytes.slice(0, STREAMINFO_END);
		info[4] |= 0x80;
		await decode(decoder, info, 0, channels, bits);

		let done = 0;
		for (const frame of frames(bytes, flac)) {
			const piece = bytes.subarray(frame.start, frame.end);
			const { channelData } = await decode(decoder, piece, frame.samples, channels, bits);
			const count = Math.min(frame.samples, total - done);
			for (let i = 0; i < count; i++) {
				let sum = 0;
				for (let c = 0; c < channels; c++) sum += Math.round(channelData[c][i] * divisor) / full;
				const v = sum / channels;
				out[done + i] = v > 1 ? 1 : v < -1 ? -1 : v;
			}
			done += count;
			if (done === total) break;
		}
		// A file that ends before the count it gave: what there is
		return done < total ? out.slice(0, done) : out;
	} finally {
		decoder.free();
	}
}

/** One whole frame (or STREAMINFO) through libFLAC: its samples, which must be the `samples` its header said. */
async function decode(
	decoder: FLACDecoder,
	frame: Uint8Array,
	samples: number,
	channels: number,
	bits: number
): Promise<FLACDecodedAudio> {
	// The library writes every error it meets to console.error, on top of returning it. A damaged upload is refused,
	// and the log has no line for a refused request: so it is quiet for the call, which does all its work before it
	// returns (the promise is settled already)
	const error = console.error;
	console.error = () => {};
	let decoding: Promise<FLACDecodedAudio>;
	try {
		decoding = decoder.decodeFrames([frame]);
	} finally {
		console.error = error;
	}
	const decoded = await decoding;
	// The count too: frames() hands over one whole frame each time, and libFLAC decodes one frame a call. If a piece
	// ever held a part of a frame, or two, libFLAC would wait for the rest, or fall a frame behind, and say nothing
	const whole =
		decoded.errors.length === 0 &&
		decoded.samplesDecoded === samples &&
		(samples === 0 || (decoded.channelData.length === channels && decoded.bitDepth === bits));
	if (!whole) throw new FlacError(BROKEN);
	return decoded;
}
