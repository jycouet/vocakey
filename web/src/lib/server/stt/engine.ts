// The speech engine the server calls: loadEngine() gives it transcribe() and close() (types.ts).
//
// The model runs in worker threads, one per slot (worker.ts), because a run holds the thread it is on for seconds:
// ONNX Runtime's Node binding computes where it is called, so on the main thread it would stop the website for as
// long. The main thread only hands clips out and takes texts back, and two transcriptions use two cores at once.
// A call that finds every slot busy waits its turn, first come first served; the server's own queue decides how
// many may wait.
//
// A model run cannot be broken off (see worker.ts), so a clip whose client has gone (its signal aborts) is given up
// by its worker at the next decoder step, or when the encoder is through with the piece it is on: some seconds at
// most. Its call fails then and not before, so that whoever hears of it can count on the slot: the server's queue
// hands out its next job when a transcription has ended, and a job handed out while the worker was still busy would
// wait here unseen, with that wait taken for its work. A clip that still waits for a slot holds none, and fails at
// once.

import { Worker } from 'node:worker_threads';
import { AudioError } from './audio.ts';
import { LANGUAGES, type Audio, type Engine, type TranscribeOptions } from './types.ts';
import type { Answer, Request } from './slot.ts';
import type { WorkerData } from './worker.ts';

interface Clip {
	audio: Audio;
	language: string | null;
	/** the caller's: aborted when the clip is to be given up */
	signal?: AbortSignal;
	resolve: (text: string) => void;
	reject: (error: unknown) => void;
	/** while a worker has it: tells that worker to give it up */
	abandon?: () => void;
}

interface Slot {
	worker: Worker;
	/** the clip it is transcribing */
	clip?: Clip;
	/** called when the worker has released the model and can be ended */
	stopped?: () => void;
	/** why its worker has ended, when it has */
	lost?: string;
}

const reason = (error: unknown) => (error instanceof Error ? error.message : String(error));

/** What an aborted call fails with: the signal's own reason, which is an AbortError unless the caller gave another. */
const abortReason = (signal: AbortSignal): unknown =>
	signal.reason ?? new DOMException('The transcription was aborted', 'AbortError');

/**
 * Loads the model in `modelDir` (ensureModel() in model.ts puts it there) into `slots` worker threads.
 *
 * - threads: the threads one transcription may use. The default, 2, with one slot fills a two-core server.
 * - slots: how many transcriptions run at once, 1 by default. Each loads the model again: on Linux a slot holds
 *   about 0.3 GB once loaded, up to 0.65 GB while it transcribes 35 s of a clip, and about 0.4 GB after
 *   (scripts/stt-bench.ts measures it).
 * - worker: the script a slot's thread runs, in place of worker.ts. For the tests, which have no model.
 *
 * Throws when the model cannot be loaded.
 */
export async function loadEngine(
	modelDir: string,
	options: { threads?: number; slots?: number; worker?: URL } = {}
): Promise<Engine> {
	const data: WorkerData = { modelDir, threads: Math.max(1, Math.floor(options.threads ?? 2)) };
	const count = Math.max(1, Math.floor(options.slots ?? 1));
	// (web/vite.config.ts replaces this line's address in the built server, and stops the build if it is not this one)
	const script = options.worker ?? new URL('./worker.ts', import.meta.url);

	const slots = new Set<Slot>();
	const idle: Slot[] = [];
	const waiting: Clip[] = [];
	let nextId = 0;
	/** why no clip can be transcribed any more: closed, or every slot lost */
	let ended: Error | undefined;
	let closed = false;
	let closing: Promise<void> | undefined;

	function give(slot: Slot, clip: Clip): void {
		slot.clip = clip;
		// The copy is the worker's to keep: the caller's samples stay the caller's, and a view into a larger buffer
		// does not take the whole buffer along. A WAV or FLAC file goes as it is, for the worker to convert.
		const given = clip.audio;
		const audio = given instanceof Float32Array ? given.slice() : { ...given, bytes: given.bytes.slice() };
		const buffer = audio instanceof Float32Array ? audio.buffer : audio.bytes.buffer;
		const id = nextId++;
		clip.abandon = () => slot.worker.postMessage({ type: 'abort', id } satisfies Request);
		// a worker at work keeps the process alive; an idle one lets it end
		slot.worker.ref();
		slot.worker.postMessage({ type: 'clip', id, audio, language: clip.language } satisfies Request, [buffer]);
	}

	/** A slot with nothing to do takes the clip that has waited longest, or waits itself. */
	function free(slot: Slot): void {
		slot.clip = undefined;
		const next = waiting.shift();
		if (next) return give(slot, next);
		slot.worker.unref();
		idle.push(slot);
	}

	/** Starts a worker and waits for its model. Resolves with the slot, not yet in use. */
	function start(): Promise<Slot> {
		return new Promise((resolve, reject) => {
			const worker = new Worker(script, { workerData: data });
			const slot: Slot = { worker };
			let loaded = false;
			worker.on('message', (answer: Answer) => {
				if (answer.type === 'ready') {
					loaded = true;
					resolve(slot);
				} else if (answer.type === 'failed') {
					reject(new Error(`speech model: ${answer.message}`));
					void worker.terminate();
				} else if (answer.type === 'stopped') {
					slot.stopped?.();
				} else {
					const clip = slot.clip;
					if (!clip) return;
					// A clip that was given up fails as that, whatever its worker made of it: the error it stopped
					// with, or the text, if the clip was through before the worker heard. The caller hears of it
					// after this, with the slot free
					if (clip.signal?.aborted) clip.reject(abortReason(clip.signal));
					else if (answer.type === 'text') clip.resolve(answer.text);
					else if (answer.type === 'refused') clip.reject(new AudioError(answer.message));
					else clip.reject(new Error(`transcription failed: ${answer.message}`));
					if (!closed) free(slot);
				}
			});
			// A worker that dies: its clip fails, and another worker takes its place. If that one's model does not
			// load, the engine goes on with a slot fewer; without any it is over.
			const lost = (why: string) => {
				if (!loaded) return reject(new Error(`speech model: ${why}`));
				slot.lost ??= why;
				if (!slots.delete(slot)) return;
				const at = idle.indexOf(slot);
				if (at >= 0) idle.splice(at, 1);
				slot.clip?.reject(new Error(`transcription failed: ${why}`));
				slot.stopped?.();
				if (closed) return;
				start().then(
					(replacement) => {
						if (closed) return void replacement.worker.terminate();
						slots.add(replacement);
						free(replacement);
					},
					(error) => {
						if (slots.size > 0 || closed) return;
						// nothing left to transcribe with: whoever waits is told, and whoever comes later
						ended = new Error(`the speech engine stopped: ${reason(error)}`);
						for (const clip of waiting.splice(0)) clip.reject(ended);
					}
				);
			};
			worker.on('error', (error) => lost(reason(error)));
			worker.on('exit', () => lost('the worker exited'));
		});
	}

	const started = await Promise.allSettled(Array.from({ length: count }, start));
	// A worker that loaded and died while another was still loading has not started either: taken into the slots,
	// it would be given clips that nothing ever answers
	const failure = started
		.map((result) => {
			if (result.status === 'rejected') return result.reason as unknown;
			return result.value.lost === undefined ? undefined : new Error(`speech model: ${result.value.lost}`);
		})
		.find((reason) => reason !== undefined);
	if (failure !== undefined) {
		closed = true;
		// a worker that loaded is idle, so it can be ended as it is
		for (const result of started) if (result.status === 'fulfilled') void result.value.worker.terminate();
		throw failure;
	}
	for (const result of started) {
		if (result.status !== 'fulfilled') continue;
		slots.add(result.value);
		free(result.value);
	}

	return {
		transcribe(audio: Audio, options: TranscribeOptions = {}): Promise<string> {
			if (ended) return Promise.reject(ended);
			if (!(audio instanceof Float32Array) && !(audio?.bytes instanceof Uint8Array && audio.format)) {
				return Promise.reject(new TypeError('transcribe: the audio must be a Float32Array or a WAV or FLAC file'));
			}
			const { signal } = options;
			if (signal?.aborted) return Promise.reject(abortReason(signal));
			const asked = options.language?.trim().toLowerCase() ?? '';
			const language = (LANGUAGES as readonly string[]).includes(asked) ? asked : null;
			return new Promise((resolve, reject) => {
				// However the clip ends, the signal is let go of: it may outlive the clip by long.
				const settled = () => signal?.removeEventListener('abort', aborted);
				const clip: Clip = {
					audio,
					language,
					signal,
					resolve: (text) => (settled(), resolve(text)),
					reject: (error) => (settled(), reject(error))
				};
				// The client has gone. A clip still waiting leaves the queue, and the caller hears of it now. One
				// in a slot is given up by its worker, and the caller hears when the worker has answered and the
				// slot is free.
				const aborted = () => {
					const at = waiting.indexOf(clip);
					if (at < 0) return clip.abandon?.();
					waiting.splice(at, 1);
					clip.reject(abortReason(signal as AbortSignal));
				};
				signal?.addEventListener('abort', aborted, { once: true });

				const slot = idle.shift();
				if (slot) give(slot, clip);
				else waiting.push(clip);
			});
		},

		/**
		 * Stops the workers and waits until they are gone. Clips waiting or in progress fail at once; a worker in
		 * the middle of a model run ends when that run does, which for the encoder on a long clip is some seconds.
		 * A server should wait for this before it exits: a process that ends in the middle of a model run takes
		 * ONNX Runtime down under it, which at best prints an error.
		 */
		close(): Promise<void> {
			if (closing) return closing;
			closed = true;
			const why = (ended = new Error('the speech engine is closed'));
			for (const clip of waiting.splice(0)) clip.reject(why);
			idle.length = 0;
			closing = Promise.all(
				[...slots].map(async (slot) => {
					slot.clip?.reject(why);
					slot.worker.ref();
					await new Promise<void>((resolve) => {
						slot.stopped = resolve;
						slot.worker.postMessage({ type: 'stop' } satisfies Request);
					});
					slots.delete(slot);
					await slot.worker.terminate();
				})
			).then(() => {});
			return closing;
		}
	};
}
