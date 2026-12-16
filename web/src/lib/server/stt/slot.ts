// What one of the engine's threads does, whatever it transcribes with: worker.ts runs this with the model, and the
// engine's tests with a stand-in that needs none (tests/stt/stand-in-worker.ts).
//
// The thread says 'ready' once its transcriber is loaded, or 'failed' with the reason; then every clip sent to it is
// answered with its text or its error. engine.ts sends one clip at a time and waits for the answer. A clip that
// comes as a WAV or FLAC file is converted here first (audio.ts): on this thread, not on the server's. A recording
// that turns out to be damaged then is 'refused', with the message for the client.
//
// A model run cannot be broken off from outside, and a thread in the middle of one cannot be ended (worker.ts). So
// the engine asks, and the transcriber gives up between two runs: 'abort' for the clip in progress, whose client has
// gone (the thread answers it with an error and is free for the next), and 'stop' for the thread itself, which says
// 'stopped' once the model is released and it is safe to end.

import type { Audio } from './types.ts';
import { AudioError, decodeAudio } from './audio.ts';

export type Request =
	| { type: 'clip'; id: number; audio: Audio; language: string | null }
	/** give up the clip with this id, if it is still the one in progress */
	| { type: 'abort'; id: number }
	| { type: 'stop' };

export type Answer =
	| { type: 'ready' }
	| { type: 'failed'; message: string }
	| { type: 'text'; text: string }
	| { type: 'error'; message: string }
	/** the clip's recording cannot be used: the message is the client's (audio.ts's AudioError) */
	| { type: 'refused'; message: string }
	| { type: 'stopped' };

/** What transcribes the thread's clips: transcriber.ts's Transcriber, with the model. */
export interface ClipTranscriber {
	/** `stopped` is asked between two runs of the model; once it says yes, the clip is given up with an error. */
	transcribe(pcm: Float32Array, language: string | null, stopped: () => boolean): Promise<string>;
	close(): Promise<void>;
}

/** The thread's end of its line to engine.ts: a worker's parentPort. */
export interface SlotPort {
	on(event: 'message', listener: (request: Request) => void): unknown;
	postMessage(answer: Answer): void;
}

const reason = (error: unknown) => (error instanceof Error ? error.message : String(error));

/** Loads the transcriber, says so, and from then on answers what engine.ts sends. */
export async function serveSlot(port: SlotPort, load: () => Promise<ClipTranscriber>): Promise<void> {
	const answer = (message: Answer) => port.postMessage(message);
	let transcriber: ClipTranscriber | undefined;
	/** the clip in progress, and whether the engine has asked to give it up */
	let current: number | undefined;
	let abandoned = false;
	let stopping = false;

	async function stop(): Promise<void> {
		try {
			await transcriber?.close();
		} catch {
			// The thread ends in any case, and the model with it
		} finally {
			transcriber = undefined;
			// Said whatever became of the model: the engine waits for this word before it ends the thread
			answer({ type: 'stopped' });
		}
	}

	port.on('message', async (request: Request) => {
		if (request.type === 'stop') {
			stopping = true;
			// a clip in progress sees `stopping` at its next step, and stops the thread when it has answered
			if (current === undefined) await stop();
			return;
		}
		if (request.type === 'abort') {
			// an abort that crossed its clip's answer on the way names a clip that is done: nothing to give up
			if (request.id === current) abandoned = true;
			return;
		}
		current = request.id;
		abandoned = false;
		try {
			if (!transcriber) throw new Error('the model is not loaded');
			const { audio } = request;
			const pcm = audio instanceof Float32Array ? audio : await decodeAudio(audio.bytes, audio.format);
			const text = await transcriber.transcribe(pcm, request.language, () => stopping || abandoned);
			answer({ type: 'text', text });
		} catch (error) {
			answer({ type: error instanceof AudioError ? 'refused' : 'error', message: reason(error) });
		}
		current = undefined;
		if (stopping) await stop();
	});

	try {
		transcriber = await load();
		answer({ type: 'ready' });
	} catch (error) {
		answer({ type: 'failed', message: reason(error) });
	}
}
