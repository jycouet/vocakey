// The speech engine behind /v1/audio/transcriptions, as the server sees it.

/** Cohere Transcribe 2.0 Nano's languages, ISO 639-1. */
export const LANGUAGES = ['en', 'fr', 'de', 'it', 'es', 'pt', 'el', 'nl', 'pl', 'zh', 'ja', 'ko', 'vi', 'ar'] as const;

export const SAMPLE_RATE = 16000;

export interface TranscribeOptions {
	/** one of LANGUAGES; anything else, or none, detects the language */
	language?: string;
	/** aborted when the client has gone: stop at the next chunk or decoder step */
	signal?: AbortSignal;
}

export interface Engine {
	/** pcm: mono, SAMPLE_RATE, samples in [-1, 1] */
	transcribe(pcm: Float32Array, options?: TranscribeOptions): Promise<string>;
	close(): Promise<void>;
}
