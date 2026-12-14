// A WAV file's audio as the engine takes it: mono, 16 kHz, Float32 in [-1, 1].
//
// The device sends 16 kHz mono 16-bit PCM (core/wav.c), which is only converted to floats. Any other PCM WAV is
// accepted too: 8-bit unsigned, 16-, 24- or 32-bit signed, or 32-bit float; any number of channels, averaged into one;
// a rate from 8 to 48 kHz, resampled. Nothing else is: a compressed WAV (ADPCM, µ-law, MP3 in a WAV), RF64, or a file
// that is not a WAV at all gets a WavError, whose message goes to the client as it is.
//
// The input is whatever a stranger posted, so every length and offset in it is checked against the bytes that are
// really there before it is used. Reading the header (parseWav) costs nothing, and is all the server's main thread
// does with a recording. Converting one (decodeWav) is work: a quarter of a second for the largest upload at a rate
// that has to be resampled. The engine does it, on the thread that then transcribes the recording (slot.ts), so
// that it never holds up the website, and only for a recording whose turn has come.

import { SAMPLE_RATE } from './types.ts';

export class WavError extends Error {}

export interface WavFormat {
	/** 1 = integer PCM, 3 = IEEE float */
	format: 1 | 3;
	channels: number;
	sampleRate: number;
	bitsPerSample: number;
	/** bytes in one frame (one sample of every channel) */
	blockAlign: number;
	/** where the samples start in the file, and how many frames of them there are */
	dataOffset: number;
	frames: number;
}

const NOT_WAV = 'Only WAV audio is accepted.';
const NOT_PCM = 'Only uncompressed PCM WAV audio is accepted.';
const BROKEN = 'The WAV file is damaged.';

const FORMAT_PCM = 1;
const FORMAT_FLOAT = 3;
const FORMAT_EXTENSIBLE = 0xfffe;
/** The rest of an extensible format's GUID, after the two bytes that are the format tag: KSDATAFORMAT_SUBTYPE_*. */
const SUBTYPE_TAIL = [0x00, 0x00, 0x00, 0x00, 0x10, 0x00, 0x80, 0x00, 0x00, 0xaa, 0x00, 0x38, 0x9b, 0x71];

const MAX_CHANNELS = 64;
/**
 * The rates that are taken: from a telephone's to a sound card's. No recording of speech has another, and outside
 * them what the resampler costs is the sender's to choose: at 383,999 Hz its kernel is 800,000 weights, for a file
 * of 45 bytes.
 */
const MIN_RATE = 8000;
const MAX_RATE = 48_000;

const tag = (view: DataView, at: number): string =>
	String.fromCharCode(view.getUint8(at), view.getUint8(at + 1), view.getUint8(at + 2), view.getUint8(at + 3));

/** Where the samples are and what they are, from the file's header. Reads no samples. */
export function parseWav(bytes: Uint8Array): WavFormat {
	const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
	if (bytes.byteLength < 12 || tag(view, 0) !== 'RIFF' || tag(view, 8) !== 'WAVE') throw new WavError(NOT_WAV);

	let fmt: Omit<WavFormat, 'dataOffset' | 'frames'> | undefined;
	let at = 12;
	// Chunks: a 4-byte name, a 4-byte length, the data, and a pad byte after an odd length
	while (at + 8 <= bytes.byteLength) {
		const name = tag(view, at);
		const length = view.getUint32(at + 4, true);
		const start = at + 8;

		if (name === 'fmt ') {
			if (length < 16 || start + length > bytes.byteLength) throw new WavError(BROKEN);
			let format = view.getUint16(start, true);
			const channels = view.getUint16(start + 2, true);
			const sampleRate = view.getUint32(start + 4, true);
			const blockAlign = view.getUint16(start + 12, true);
			const bitsPerSample = view.getUint16(start + 14, true);
			if (format === FORMAT_EXTENSIBLE) {
				// cbSize (22), valid bits, channel mask, then the GUID whose first two bytes are the real format
				if (length < 40) throw new WavError(BROKEN);
				format = view.getUint16(start + 24, true);
				for (let i = 0; i < SUBTYPE_TAIL.length; i++) {
					if (view.getUint8(start + 26 + i) !== SUBTYPE_TAIL[i]) throw new WavError(NOT_PCM);
				}
			}
			if (format !== FORMAT_PCM && format !== FORMAT_FLOAT) throw new WavError(NOT_PCM);
			const bitsOk = format === FORMAT_FLOAT ? bitsPerSample === 32 : [8, 16, 24, 32].includes(bitsPerSample);
			if (!bitsOk) throw new WavError(NOT_PCM);
			if (channels < 1 || channels > MAX_CHANNELS) throw new WavError('The WAV file has too many channels.');
			if (sampleRate < MIN_RATE || sampleRate > MAX_RATE) {
				throw new WavError("The WAV file's sample rate must be 8 to 48 kHz.");
			}
			if (blockAlign !== channels * (bitsPerSample / 8)) throw new WavError(BROKEN);
			fmt = { format, channels, sampleRate, bitsPerSample, blockAlign };
		} else if (name === 'data') {
			if (!fmt) throw new WavError(BROKEN);
			// A streamed WAV (ffmpeg into a pipe) says 0 or 0xFFFFFFFF, or more than there is: the samples are then
			// whatever follows
			const there = bytes.byteLength - start;
			const said = length === 0 || length === 0xffffffff ? there : Math.min(length, there);
			return { ...fmt, dataOffset: start, frames: Math.floor(said / fmt.blockAlign) };
		}

		at = start + length + (length & 1);
	}
	throw new WavError(fmt ? 'The WAV file has no audio in it.' : NOT_WAV);
}

/** How long the audio is, in seconds. */
export const wavSeconds = (wav: WavFormat): number => wav.frames / wav.sampleRate;

/** The file's samples as one channel of floats, at the file's own rate. */
export function toMono(bytes: Uint8Array, wav: WavFormat): Float32Array {
	const { channels, bitsPerSample, blockAlign, frames, format } = wav;
	const view = new DataView(bytes.buffer, bytes.byteOffset + wav.dataOffset, frames * blockAlign);
	const out = new Float32Array(frames);
	const width = bitsPerSample / 8;

	let read: (at: number) => number;
	if (format === FORMAT_FLOAT) {
		read = (at) => {
			const v = view.getFloat32(at, true);
			return Number.isFinite(v) ? v : 0;
		};
	} else if (bitsPerSample === 8) read = (at) => (view.getUint8(at) - 128) / 128;
	else if (bitsPerSample === 16) read = (at) => view.getInt16(at, true) / 32768;
	else if (bitsPerSample === 24) {
		read = (at) => ((view.getInt8(at + 2) << 16) | view.getUint16(at, true)) / 8388608;
	} else read = (at) => view.getInt32(at, true) / 2147483648;

	if (channels === 1 && format === FORMAT_PCM && bitsPerSample === 16) {
		// What the device sends, without the indirection
		for (let i = 0; i < frames; i++) out[i] = view.getInt16(i * 2, true) / 32768;
		return out;
	}
	for (let i = 0; i < frames; i++) {
		let sum = 0;
		const at = i * blockAlign;
		for (let c = 0; c < channels; c++) sum += read(at + c * width);
		const v = sum / channels;
		out[i] = v > 1 ? 1 : v < -1 ? -1 : v;
	}
	return out;
}

const gcd = (a: number, b: number): number => (b === 0 ? a : gcd(b, a % b));

/** Zero crossings of the sinc on each side of its centre: 16 puts the stopband some 90 dB down. */
const ZERO_CROSSINGS = 16;
/** Where the low-pass starts to roll off, as a share of the lower rate's Nyquist frequency. */
const ROLLOFF = 0.945;
/** The kernel is kept for this many positions between two input samples at most; a ratio that needs more gets the
 *  nearest. */
const MAX_PHASES = 1024;

/**
 * One channel from one rate to another, by a windowed sinc (Kaiser, β = 9): a low-pass at the lower rate's Nyquist
 * frequency, so that going down in rate does not fold what is above it back into the speech.
 */
export function resample(input: Float32Array, from: number, to: number): Float32Array {
	if (from === to || input.length === 0) return input;
	const g = gcd(from, to);
	// Output sample n sits at input position n * step / up
	const up = to / g;
	const step = from / g;
	const length = Math.floor((input.length * up) / step);
	// Too short to come out as one sample: no kernel is made for it
	if (length === 0) return new Float32Array(0);
	const phases = Math.min(up, MAX_PHASES);
	// Below 1 when going down: the cutoff, and the kernel widens by as much
	const scale = Math.min(1, to / from) * ROLLOFF;
	const half = Math.ceil(ZERO_CROSSINGS / scale);
	const taps = 2 * half;

	// kernel[p * taps + j]: the weight of input sample (k - half + 1 + j) for an output at k + p / phases
	const kernel = new Float32Array(phases * taps);
	const beta = 9;
	const i0 = (x: number): number => {
		let sum = 1;
		let term = 1;
		for (let k = 1; k < 32; k++) {
			term *= (x / (2 * k)) ** 2;
			sum += term;
			if (term < 1e-12 * sum) break;
		}
		return sum;
	};
	const i0Beta = i0(beta);
	for (let p = 0; p < phases; p++) {
		const frac = p / phases;
		let total = 0;
		for (let j = 0; j < taps; j++) {
			const x = j - half + 1 - frac;
			const r = x / half;
			const window = Math.abs(r) >= 1 ? 0 : i0(beta * Math.sqrt(1 - r * r)) / i0Beta;
			const t = Math.PI * x * scale;
			const w = (t === 0 ? 1 : Math.sin(t) / t) * window;
			kernel[p * taps + j] = w;
			total += w;
		}
		// Unity gain at 0 Hz for every phase, so a steady level stays steady
		for (let j = 0; j < taps; j++) kernel[p * taps + j] /= total;
	}

	const out = new Float32Array(length);
	const last = input.length - 1;
	for (let n = 0; n < length; n++) {
		const position = n * step;
		const k = Math.floor(position / up);
		const phase = up === phases ? position % up : Math.round(((position % up) / up) * phases);
		// The nearest phase may be the next sample's first
		const base = (phase === phases ? k + 1 : k) - half + 1;
		const row = (phase === phases ? 0 : phase) * taps;
		let sum = 0;
		for (let j = 0; j < taps; j++) {
			const i = base + j;
			// Past either end the signal is held at its first or last sample
			sum += input[i < 0 ? 0 : i > last ? last : i] * kernel[row + j];
		}
		out[n] = sum > 1 ? 1 : sum < -1 ? -1 : sum;
	}
	return out;
}

/** The whole way: a parsed WAV file's audio as the engine takes it. */
export function decodeWav(bytes: Uint8Array, wav: WavFormat): Float32Array {
	return resample(toMono(bytes, wav), wav.sampleRate, SAMPLE_RATE);
}
