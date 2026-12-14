// Samples to the encoder's input: the log-mel front end of Cohere Transcribe, as transformers computes it
// (CohereAsrFeatureExtractor in feature_extraction_cohere_asr.py, with the model's processor_config.json).
//
// In its order: dither (dither.ts), pre-emphasis 0.97, a 512-point STFT every 160 samples over a 400-sample Hann
// window with the clip zero-padded at both ends, the power spectrum through 128 Slaney mel filters (0 to 8 kHz),
// log(x + 2^-24), and each mel band normalised over the clip to zero mean and unit deviation.
//
// The reference pads the clips of a batch to one length and masks the padding. Here every clip is a batch of its own,
// so only what the mask keeps is computed: floor(samples / 160) frames, one fewer than the STFT has. The ONNX export
// was made the same way, for one clip and no mask.
//
// tests/stt/features.test.ts holds this to values from the Python extractor.

import { torchRandn } from './dither.ts';
import { SAMPLE_RATE } from './types.ts';

export const HOP = 160;
export const MELS = 128;
const FFT = 512;
const WINDOW = 400;
const BINS = FFT / 2 + 1;
const PREEMPHASIS = Math.fround(0.97);
const DITHER = Math.fround(1e-5);
const LOG_GUARD = 2 ** -24;
const DEVIATION_GUARD = 1e-5;

/**
 * The shortest clip with features: the bands are normalised over the frames, which takes two of them. Dither's
 * generator needs 16 samples, which this is well above.
 */
export const MIN_SAMPLES = 2 * HOP;

/** A symmetric Hann window, torch.hann_window(400, periodic=False). */
const HANN = Float32Array.from({ length: WINDOW }, (_, i) => 0.5 - 0.5 * Math.cos((2 * Math.PI * i) / (WINDOW - 1)));

/** One mel filter: its weights from FFT bin `first` on. The triangles are narrow, so the zeros are left out. */
interface MelFilter {
	first: number;
	weights: Float32Array;
}

/**
 * transformers.audio_utils.mel_filter_bank(257, 128, 0, 8000, 16000, norm="slaney", mel_scale="slaney"): triangles
 * between points evenly spaced on Slaney's mel scale (linear to 1 kHz, logarithmic above), each scaled to unit area.
 */
function melFilters(): MelFilter[] {
	const LOG_FROM_HZ = 1000;
	const LOG_FROM_MEL = 15;
	const LOG_STEP = Math.log(6.4) / 27;
	const toMel = (hz: number) => (hz >= LOG_FROM_HZ ? LOG_FROM_MEL + Math.log(hz / LOG_FROM_HZ) / LOG_STEP : (3 * hz) / 200);
	const toHz = (mel: number) =>
		mel >= LOG_FROM_MEL ? LOG_FROM_HZ * Math.exp(LOG_STEP * (mel - LOG_FROM_MEL)) : (200 * mel) / 3;

	const top = toMel(SAMPLE_RATE / 2);
	const points = Array.from({ length: MELS + 2 }, (_, i) => toHz((top * i) / (MELS + 1)));
	const filters: MelFilter[] = [];
	for (let m = 0; m < MELS; m++) {
		const [low, centre, high] = points.slice(m, m + 3);
		const area = 2 / (high - low);
		const row = new Float32Array(BINS);
		for (let bin = 0; bin < BINS; bin++) {
			const hz = (bin * (SAMPLE_RATE / 2)) / (BINS - 1);
			row[bin] = Math.max(0, Math.min((hz - low) / (centre - low), (high - hz) / (high - centre))) * area;
		}
		let first = 0;
		let end = BINS;
		while (first < BINS && row[first] === 0) first++;
		while (end > first && row[end - 1] === 0) end--;
		filters.push({ first, weights: row.slice(first, end) });
	}
	return filters;
}

const FILTERS = melFilters();

// The FFT's tables: a radix-2 transform of 512 points, in place.
const REVERSED = Uint16Array.from({ length: FFT }, (_, i) => {
	let reversed = 0;
	for (let bit = 0; bit < 9; bit++) reversed |= ((i >> bit) & 1) << (8 - bit);
	return reversed;
});
const COS = Float64Array.from({ length: FFT / 2 }, (_, i) => Math.cos((2 * Math.PI * i) / FFT));
const SIN = Float64Array.from({ length: FFT / 2 }, (_, i) => -Math.sin((2 * Math.PI * i) / FFT));

/** The transform of re + i·im, where the caller has already put the samples in bit-reversed order. */
function fft(re: Float64Array, im: Float64Array): void {
	for (let size = 2; size <= FFT; size *= 2) {
		const half = size / 2;
		const step = FFT / size;
		for (let start = 0; start < FFT; start += size) {
			for (let k = 0; k < half; k++) {
				const c = COS[k * step];
				const s = SIN[k * step];
				const a = start + k;
				const b = a + half;
				const tr = re[b] * c - im[b] * s;
				const ti = re[b] * s + im[b] * c;
				re[b] = re[a] - tr;
				im[b] = im[a] - ti;
				re[a] += tr;
				im[a] += ti;
			}
		}
	}
}

export interface Features {
	/** frames × MELS values, a frame after another */
	data: Float32Array;
	frames: number;
}

/**
 * The features of one clip (or one chunk of a long one): mono, 16 kHz, in [-1, 1], MIN_SAMPLES or more. A frame is
 * 10 ms.
 */
export function logMel(pcm: Float32Array): Features {
	const samples = pcm.length;
	if (samples < MIN_SAMPLES) throw new RangeError('logMel: clip too short');
	const frames = Math.floor(samples / HOP);

	// Dither, then pre-emphasis, in float32 as the reference has them. The first sample has no one before it.
	const noise = torchRandn(samples, samples);
	const signal = new Float32Array(samples);
	let previous = 0;
	for (let i = 0; i < samples; i++) {
		const dithered = Math.fround(pcm[i] + Math.fround(DITHER * noise[i]));
		signal[i] = i === 0 ? dithered : dithered - Math.fround(PREEMPHASIS * previous);
		previous = dithered;
	}

	const data = new Float32Array(frames * MELS);
	const re = new Float64Array(FFT);
	const im = new Float64Array(FFT);
	const power = new Float64Array(BINS);
	for (let frame = 0; frame < frames; frame++) {
		// Frame f is centred on sample 160·f: the window covers the 200 samples either side, zeros outside the clip.
		// torch puts the window in the middle of the 512 points; here it starts at point 0, which turns the phases
		// and leaves the power as it is.
		const from = frame * HOP - WINDOW / 2;
		re.fill(0);
		im.fill(0);
		for (let k = Math.max(0, -from); k < WINDOW && from + k < samples; k++) {
			re[REVERSED[k]] = signal[from + k] * HANN[k];
		}
		fft(re, im);
		for (let bin = 0; bin < BINS; bin++) power[bin] = re[bin] * re[bin] + im[bin] * im[bin];

		const row = frame * MELS;
		for (let m = 0; m < MELS; m++) {
			const { first, weights } = FILTERS[m];
			let sum = 0;
			for (let k = 0; k < weights.length; k++) sum += weights[k] * power[first + k];
			data[row + m] = Math.log(sum + LOG_GUARD);
		}
	}

	// Each band over the clip: zero mean, unit deviation (over frames - 1, as the reference divides).
	for (let m = 0; m < MELS; m++) {
		let mean = 0;
		for (let frame = 0; frame < frames; frame++) mean += data[frame * MELS + m];
		mean /= frames;
		let squares = 0;
		for (let frame = 0; frame < frames; frame++) squares += (data[frame * MELS + m] - mean) ** 2;
		const scale = 1 / (Math.sqrt(squares / (frames - 1)) + DEVIATION_GUARD);
		for (let frame = 0; frame < frames; frame++) data[frame * MELS + m] = (data[frame * MELS + m] - mean) * scale;
	}
	return { data, frames };
}
