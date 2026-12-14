// One slot of the engine: a thread with the model loaded, transcribing one clip at a time for engine.ts.
//
// A model run holds its thread until it is done, so each slot has its own (see transcriber.ts). The thread says
// 'ready' once the model is loaded, or 'failed' with the reason; then every clip sent to it is answered with its text
// or its error. engine.ts sends one clip at a time and waits for the answer.
//
// A model run cannot be broken off from outside, and a thread in the middle of one cannot be ended: Bun crashes when
// a worker is terminated inside ONNX Runtime's binding. So the engine asks, and the transcriber gives up between two
// runs: 'abort' for the clip in progress, whose client has gone (the thread answers it with an error and is free
// for the next), and 'stop' for the thread itself, which says 'stopped' once the model is released and it is safe
// to end.

import { parentPort, workerData } from 'node:worker_threads';
import { Transcriber } from './transcriber.ts';

export interface WorkerData {
	modelDir: string;
	threads: number;
}

export type Request =
	| { type: 'clip'; id: number; pcm: Float32Array; language: string | null }
	/** give up the clip with this id, if it is still the one in progress */
	| { type: 'abort'; id: number }
	| { type: 'stop' };

export type Answer =
	| { type: 'ready' }
	| { type: 'failed'; message: string }
	| { type: 'text'; text: string }
	| { type: 'error'; message: string }
	| { type: 'stopped' };

if (!parentPort) throw new Error('stt/worker.ts runs as a worker of stt/engine.ts');
const port = parentPort;
const answer = (message: Answer) => port.postMessage(message);
const reason = (error: unknown) => (error instanceof Error ? error.message : String(error));

const { modelDir, threads } = workerData as WorkerData;
let transcriber: Transcriber | undefined;
/** the clip in progress, and whether the engine has asked to give it up */
let current: number | undefined;
let abandoned = false;
let stopping = false;

async function stop(): Promise<void> {
	await transcriber?.close();
	transcriber = undefined;
	answer({ type: 'stopped' });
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
		const text = await transcriber.transcribe(request.pcm, request.language, () => stopping || abandoned);
		answer({ type: 'text', text });
	} catch (error) {
		answer({ type: 'error', message: reason(error) });
	}
	current = undefined;
	if (stopping) await stop();
});

try {
	transcriber = await Transcriber.load(modelDir, { threads });
	answer({ type: 'ready' });
} catch (error) {
	answer({ type: 'failed', message: reason(error) });
}
