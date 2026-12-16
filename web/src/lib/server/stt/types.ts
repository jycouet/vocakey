// The speech engine behind /v1/audio/transcriptions, as the server sees it.

import type { AudioFormat } from './audio.ts';

/** Cohere Transcribe 2.0 Nano's languages, ISO 639-1. */
export const LANGUAGES = ['en', 'fr', 'de', 'it', 'es', 'pt', 'el', 'nl', 'pl', 'zh', 'ja', 'ko', 'vi', 'ar'] as const;

export const SAMPLE_RATE = 16000;

/** A recording as it was uploaded: a WAV or FLAC file's bytes, and what parseAudio() read from its header
 *  (audio.ts). */
export interface AudioFile {
	bytes: Uint8Array;
	format: AudioFormat;
}

/**
 * What an engine is given to transcribe: samples (mono, SAMPLE_RATE, in [-1, 1]), or a WAV or FLAC file, which the
 * engine converts to such samples itself. The server gives it the file: converting one is work, and the engine has
 * the threads for it.
 */
export type Audio = Float32Array | AudioFile;

export interface TranscribeOptions {
	/** one of LANGUAGES; anything else, or none, detects the language */
	language?: string;
	/**
	 * Aborted when the client has gone: the clip is given up, at the next chunk or decoder step if it is being
	 * transcribed. The call then fails with the signal's reason, once the engine has let go of the clip.
	 */
	signal?: AbortSignal;
}

export interface Engine {
	transcribe(audio: Audio, options?: TranscribeOptions): Promise<string>;
	close(): Promise<void>;
}
