// An engine that transcribes nothing: it waits as long as a real one would work, then answers a fixed text. It is
// what `bun run dev` and the tests run (STT_ENGINE=mock), so that neither needs the model.

import { SAMPLE_RATE, type Engine, type TranscribeOptions } from './types.ts';

export interface MockEngineOptions {
	/** What every transcription answers. */
	text?: string;
	/** Seconds of waiting for one second of audio. */
	cost?: number;
	/** The shortest wait, in ms. */
	minMs?: number;
	/** Called as each transcription starts, with what it was given: for tests. */
	onStart?: (pcm: Float32Array, options?: TranscribeOptions) => void;
}

export const MOCK_TEXT = 'This is the mock engine. Nothing was transcribed.';

export class MockEngine implements Engine {
	readonly #text: string;
	readonly #cost: number;
	readonly #minMs: number;
	readonly #onStart?: MockEngineOptions['onStart'];
	/** Transcriptions under way now, and the most there have been at once. */
	running = 0;
	peak = 0;

	constructor(options: MockEngineOptions = {}) {
		this.#text = options.text ?? MOCK_TEXT;
		this.#cost = options.cost ?? 0.05;
		this.#minMs = options.minMs ?? 0;
		this.#onStart = options.onStart;
	}

	async transcribe(pcm: Float32Array, options?: TranscribeOptions): Promise<string> {
		this.running++;
		this.peak = Math.max(this.peak, this.running);
		try {
			this.#onStart?.(pcm, options);
			await Bun.sleep(Math.max(this.#minMs, (pcm.length / SAMPLE_RATE) * this.#cost * 1000));
			return this.#text;
		} finally {
			this.running--;
		}
	}

	async close(): Promise<void> {}
}
