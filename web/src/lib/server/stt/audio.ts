// The recordings the API takes, told apart by their first bytes as OpenAI's API tells them (the file name and the
// part's Content-Type are not looked at): a PCM WAV (wav.ts), or FLAC (flac.ts), the same samples in about half the
// bytes. Anything else is a 400 whose message says what is accepted.
//
// As for a WAV, the main thread reads the header alone (parseAudio), which says how long the recording is; the
// engine's thread converts it, when its turn comes (decodeAudio, from slot.ts). A FLAC is decoded only then, and can
// turn out to be damaged only then: that is an AudioError too, and the client's 400 as one from the header is.

import { decodeFlac, FlacError, flacSeconds, parseFlac, type FlacFormat } from './flac.ts';
import { SAMPLE_RATE } from './types.ts';
import { parseWav, resample, toMono, WavError, wavSeconds, type WavFormat } from './wav.ts';

export type AudioFormat = ({ container: 'wav' } & WavFormat) | ({ container: 'flac' } & FlacFormat);

const NOT_AUDIO = 'Only WAV or FLAC audio is accepted.';

/** An upload's message for the client, when it is a recording the server cannot take. */
export class AudioError extends Error {}

const starts = (bytes: Uint8Array, tag: string): boolean =>
	bytes.byteLength >= 4 && String.fromCharCode(...bytes.subarray(0, 4)) === tag;

/** What the recording is and how long, from its header. Reads no audio. */
export function parseAudio(bytes: Uint8Array): AudioFormat {
	try {
		if (starts(bytes, 'fLaC')) return { container: 'flac', ...parseFlac(bytes) };
		if (starts(bytes, 'RIFF')) return { container: 'wav', ...parseWav(bytes) };
	} catch (error) {
		if (error instanceof WavError || error instanceof FlacError) throw new AudioError(error.message);
		throw error;
	}
	throw new AudioError(NOT_AUDIO);
}

/** How long the audio is, in seconds. */
export const audioSeconds = (format: AudioFormat): number =>
	format.container === 'flac' ? flacSeconds(format) : wavSeconds(format);

/** The whole way: a parsed recording's audio as the engine takes it, mono at SAMPLE_RATE. */
export async function decodeAudio(bytes: Uint8Array, format: AudioFormat): Promise<Float32Array> {
	let mono: Float32Array;
	try {
		mono = format.container === 'flac' ? await decodeFlac(bytes, format) : toMono(bytes, format);
	} catch (error) {
		if (error instanceof FlacError) throw new AudioError(error.message);
		throw error;
	}
	return resample(mono, format.sampleRate, SAMPLE_RATE);
}
