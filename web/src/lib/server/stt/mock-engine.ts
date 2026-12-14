// An engine that transcribes nothing: it waits as long as a real one would work, then answers a fixed text. It is
// what `bun run dev` and the tests run (STT_ENGINE=mock), so that neither needs the model. Like the real one
// (engine.ts), it gives a clip up when the clip's signal aborts, with the signal's reason, and close() fails the
// clips under way at once.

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
	/** Ends each wait under way with an error: for close(). */
	readonly #waits = new Set<(error: Error) => void>();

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
			await this.#wait(Math.max(this.#minMs, (pcm.length / SAMPLE_RATE) * this.#cost * 1000), options?.signal);
			return this.#text;
		} finally {
			this.running--;
		}
	}

	/** Waits, unless the signal aborts or the engine is closed first. */
	#wait(ms: number, signal?: AbortSignal): Promise<void> {
		return new Promise((resolve, reject) => {
			const end = (error?: unknown): void => {
				clearTimeout(timer);
				signal?.removeEventListener('abort', aborted);
				this.#waits.delete(end);
				if (error === undefined) resolve();
				else reject(error);
			};
			const aborted = (): void => end(signal?.reason ?? new DOMException('The transcription was aborted', 'AbortError'));
			const timer = setTimeout(end, ms);
			this.#waits.add(end);
			if (signal?.aborted) aborted();
			else signal?.addEventListener('abort', aborted, { once: true });
		});
	}

	async close(): Promise<void> {
		for (const end of [...this.#waits]) end(new Error('the speech engine is closed'));
	}
}
