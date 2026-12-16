// A FLAC file's audio (RFC 9639), as wav.ts gives a WAV file's: one channel of floats at the file's own rate.
//
// Any encoder's FLAC is taken (the device's will be mono, 16-bit, fixed predictors: draft PR #51): every subframe type (constant, verbatim, fixed, LPC), wasted bits, both
// residual codings and their escapes, the three stereo decorrelations, 1 to 8 channels of 4 to 24 bits, fixed or
// variable block sizes. The STREAMINFO block must say how many samples there are: that is how the server knows a
// recording's length before it is decoded (the 120 s limit), as it does a WAV's from its header. The MD5 signature
// is not checked; both CRCs of every frame are, and a frame that fails either is a damaged file.
//
// The input is whatever a stranger posted. Every read is checked against the bytes that are really there; a frame
// may not be larger than STREAMINFO says frames are; and decoding stops at the number of samples STREAMINFO gives,
// so memory and time go by that number (which the service has held to its limit) and by the size of the upload,
// whatever the frames claim. Reading the header (parseFlac) costs nothing, and is all the server's main thread does
// with a recording; decoding (decodeFlac) is the engine's, on its own thread (slot.ts), like a WAV's conversion.

export class FlacError extends Error {}

export interface FlacFormat {
	channels: number;
	sampleRate: number;
	bitsPerSample: number;
	/** samples in each channel, as STREAMINFO says */
	frames: number;
	/** the largest a frame may be, in samples of each channel */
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

/** Where the samples are and what they are, from the file's metadata. Reads no audio. */
export function parseFlac(bytes: Uint8Array): FlacFormat {
	if (bytes.byteLength < 4 + 4 + 34 || String.fromCharCode(...bytes.subarray(0, 4)) !== 'fLaC') {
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
	if (bitsPerSample < 4 || bitsPerSample > 24) throw new FlacError('The FLAC file must have 4 to 24 bits a sample.');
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

/** Bits, most significant first, of bytes that are really there: a read past the end is a damaged file. */
class Bits {
	/** in bits */
	pos: number;
	readonly #bytes: Uint8Array;
	readonly #end: number;

	constructor(bytes: Uint8Array, byteOffset: number) {
		this.#bytes = bytes;
		this.pos = byteOffset * 8;
		this.#end = bytes.byteLength * 8;
	}

	get left(): number {
		return this.#end - this.pos;
	}

	/** n bits, 0 to 32, unsigned */
	read(n: number): number {
		if (n === 0) return 0;
		if (this.pos + n > this.#end) throw new FlacError(BROKEN);
		if (n > 24) return this.read(n - 16) * 65536 + this.read(16);
		const b = this.#bytes;
		const i = this.pos >>> 3;
		// Four bytes from where the bits start, zeros past the end (never among the n read)
		const word = ((b[i] << 24) | ((b[i + 1] ?? 0) << 16) | ((b[i + 2] ?? 0) << 8) | (b[i + 3] ?? 0)) >>> 0;
		const v = ((word << (this.pos & 7)) >>> 0) >>> (32 - n);
		this.pos += n;
		return v;
	}

	/** n bits, 1 to 32, two's complement */
	signed(n: number): number {
		const v = this.read(n);
		return v >= 2 ** (n - 1) ? v - 2 ** n : v;
	}

	/** zeros up to the next 1, which is read too */
	unary(): number {
		let count = 0;
		for (;;) {
			if (this.pos >= this.#end) throw new FlacError(BROKEN);
			const shift = this.pos & 7;
			const rest = (this.#bytes[this.pos >>> 3] << shift) & 0xff;
			if (rest === 0) {
				count += 8 - shift;
				this.pos += 8 - shift;
			} else {
				const zeros = Math.clz32(rest) - 24;
				count += zeros;
				this.pos += zeros + 1;
				return count;
			}
		}
	}

	align(): void {
		this.pos = (this.pos + 7) & ~7;
	}
}

let crc16Table: Uint16Array | undefined;
function crc16(bytes: Uint8Array, from: number, to: number): number {
	if (!crc16Table) {
		crc16Table = new Uint16Array(256);
		for (let i = 0; i < 256; i++) {
			let c = i << 8;
			for (let k = 0; k < 8; k++) c = c & 0x8000 ? ((c << 1) ^ 0x8005) & 0xffff : (c << 1) & 0xffff;
			crc16Table[i] = c;
		}
	}
	let c = 0;
	for (let i = from; i < to; i++) c = ((c << 8) & 0xffff) ^ crc16Table[(c >>> 8) ^ bytes[i]];
	return c;
}

function crc8(bytes: Uint8Array, from: number, to: number): number {
	let c = 0;
	for (let i = from; i < to; i++) {
		c ^= bytes[i];
		for (let k = 0; k < 8; k++) c = c & 0x80 ? ((c << 1) ^ 0x07) & 0xff : (c << 1) & 0xff;
	}
	return c;
}

/** The sample rates a frame header names by its code (9.1.2); 0: STREAMINFO's, -1: given after the header. */
const RATES = [0, 88200, 176400, 192000, 8000, 16000, 22050, 24000, 32000, 44100, 48000, 96000, -1, -1, -1];
/** The sample sizes by code (9.1.4); 0: STREAMINFO's, -1: reserved. */
const SIZES = [0, 8, 12, -1, 16, 20, 24, 32];

/** One subframe's samples into `out[0..n)`, at `bits` a sample (9.2). */
function subframe(r: Bits, out: Int32Array, n: number, bits: number): void {
	if (r.read(1) !== 0) throw new FlacError(BROKEN);
	const type = r.read(6);
	let wasted = 0;
	if (r.read(1)) wasted = r.unary() + 1;
	if (wasted >= bits) throw new FlacError(BROKEN);
	const width = bits - wasted;

	if (type === 0) {
		out.fill(r.signed(width), 0, n);
	} else if (type === 1) {
		for (let i = 0; i < n; i++) out[i] = r.signed(width);
	} else if (type >= 8 && type <= 12) {
		const order = type - 8;
		if (order > n) throw new FlacError(BROKEN);
		for (let i = 0; i < order; i++) out[i] = r.signed(width);
		residual(r, out, n, order);
		// The fixed predictors (9.2.5): the residual is what is left after them
		for (let i = order; i < n; i++) {
			if (order === 1) out[i] += out[i - 1];
			else if (order === 2) out[i] += 2 * out[i - 1] - out[i - 2];
			else if (order === 3) out[i] += 3 * out[i - 1] - 3 * out[i - 2] + out[i - 3];
			else if (order === 4) out[i] += 4 * out[i - 1] - 6 * out[i - 2] + 4 * out[i - 3] - out[i - 4];
		}
	} else if (type >= 32) {
		const order = type - 31;
		if (order > n) throw new FlacError(BROKEN);
		for (let i = 0; i < order; i++) out[i] = r.signed(width);
		const precision = r.read(4) + 1;
		if (precision === 16) throw new FlacError(BROKEN);
		const shift = r.signed(5);
		if (shift < 0) throw new FlacError(BROKEN);
		const coefs = new Float64Array(order);
		for (let j = 0; j < order; j++) coefs[j] = r.signed(precision);
		residual(r, out, n, order);
		// The linear predictor (9.2.6). In doubles, which hold every sum exactly: under 2^15 * 2^31 * 32
		const scale = 2 ** shift;
		for (let i = order; i < n; i++) {
			let sum = 0;
			for (let j = 0; j < order; j++) sum += coefs[j] * out[i - 1 - j];
			out[i] += Math.floor(sum / scale);
		}
	} else {
		throw new FlacError(BROKEN);
	}
	if (wasted) for (let i = 0; i < n; i++) out[i] *= 2 ** wasted;
}

/** The residual after `order` warm-up samples, into out[order..n) (9.2.7). */
function residual(r: Bits, out: Int32Array, n: number, order: number): void {
	const method = r.read(2);
	if (method > 1) throw new FlacError(BROKEN);
	const paramBits = method === 0 ? 4 : 5;
	const escape = method === 0 ? 15 : 31;
	const partitionOrder = r.read(4);
	const partitions = 2 ** partitionOrder;
	const size = n / partitions;
	if (!Number.isInteger(size) || size < order) throw new FlacError(BROKEN);
	let i = order;
	for (let p = 0; p < partitions; p++) {
		const end = (p + 1) * size;
		const k = r.read(paramBits);
		if (k === escape) {
			const raw = r.read(5);
			for (; i < end; i++) out[i] = raw === 0 ? 0 : r.signed(raw);
			continue;
		}
		const unit = 2 ** k;
		for (; i < end; i++) {
			const u = r.unary() * unit + r.read(k);
			// Folded (9.2.7.1): 0, 1, 2, 3 ... are 0, -1, 1, -2 ...
			out[i] = u % 2 ? -(u + 1) / 2 : u / 2;
		}
	}
}

/** The file's samples as one channel of floats in [-1, 1], at the file's own rate. */
export function decodeFlac(bytes: Uint8Array, flac: FlacFormat): Float32Array {
	const { channels, bitsPerSample, maxBlock, frames: total } = flac;
	if (total > 2 ** 31) throw new FlacError(BROKEN);
	const out = new Float32Array(total);
	const planes = Array.from({ length: channels }, () => new Int32Array(maxBlock));
	const scale = 1 / (channels * 2 ** (bitsPerSample - 1));
	const r = new Bits(bytes, flac.dataOffset);
	let done = 0;

	while (done < total && r.left >= 8 * 6) {
		const start = r.pos >>> 3;
		// The header (9.1)
		if (r.read(15) !== 0b111111111111100) throw new FlacError(BROKEN);
		r.read(1); // fixed or variable block size: the frame says its own either way
		const sizeCode = r.read(4);
		const rateCode = r.read(4);
		const assignment = r.read(4);
		const sizeBits = SIZES[r.read(3)];
		r.read(1);
		// The frame's or its first sample's number, coded as UTF-8 codes a character, up to 7 bytes
		const lead = r.read(8);
		let extra = 0;
		while (extra < 8 && lead & (0x80 >>> extra)) extra++;
		if (extra === 1 || extra === 8) throw new FlacError(BROKEN);
		for (let i = 1; i < extra; i++) if ((r.read(8) & 0xc0) !== 0x80) throw new FlacError(BROKEN);

		let n: number;
		if (sizeCode === 0) throw new FlacError(BROKEN);
		else if (sizeCode === 1) n = 192;
		else if (sizeCode <= 5) n = 576 * 2 ** (sizeCode - 2);
		else if (sizeCode === 6) n = r.read(8) + 1;
		else if (sizeCode === 7) n = r.read(16) + 1;
		else n = 256 * 2 ** (sizeCode - 8);

		let rate = RATES[rateCode] ?? -2;
		if (rateCode === 12) rate = r.read(8) * 1000;
		else if (rateCode === 13) rate = r.read(16);
		else if (rateCode === 14) rate = r.read(16) * 10;
		if (rate === 0) rate = flac.sampleRate;

		const stereo = assignment >= 8;
		const inFrame = stereo ? 2 : assignment + 1;
		if (assignment > 10 || inFrame !== channels) throw new FlacError(BROKEN);
		if (rate !== flac.sampleRate || (sizeBits !== 0 && sizeBits !== bitsPerSample)) throw new FlacError(BROKEN);
		if (n > maxBlock) throw new FlacError(BROKEN);
		const headerEnd = r.pos >>> 3;
		if (r.read(8) !== crc8(bytes, start, headerEnd)) throw new FlacError(BROKEN);

		// The subframes (9.2): a side channel has one bit more
		for (let c = 0; c < channels; c++) {
			const side = (assignment === 8 && c === 1) || (assignment === 9 && c === 0) || (assignment === 10 && c === 1);
			subframe(r, planes[c], n, bitsPerSample + (side ? 1 : 0));
		}
		r.align();
		const end = r.pos >>> 3;
		if (r.read(16) !== crc16(bytes, start, end)) throw new FlacError(BROKEN);

		// Back to left and right (4.2), then to one channel
		const [a, b] = planes;
		if (assignment === 8) for (let i = 0; i < n; i++) b[i] = a[i] - b[i];
		else if (assignment === 9) for (let i = 0; i < n; i++) a[i] += b[i];
		else if (assignment === 10) {
			for (let i = 0; i < n; i++) {
				const mid = a[i] * 2 + (b[i] & 1);
				a[i] = (mid + b[i]) >> 1;
				b[i] = (mid - b[i]) >> 1;
			}
		}
		const count = Math.min(n, total - done);
		for (let i = 0; i < count; i++) {
			let sum = 0;
			for (let c = 0; c < channels; c++) sum += planes[c][i];
			const v = sum * scale;
			out[done + i] = v > 1 ? 1 : v < -1 ? -1 : v;
		}
		done += count;
	}
	// A file that ends before the count it gave: what there is
	return done < total ? out.slice(0, done) : out;
}
