// One slot of the engine: a thread with the model loaded, transcribing one clip at a time for engine.ts.
//
// A model run holds its thread until it is done, so each slot has its own (see transcriber.ts). The thread says
// 'ready' once the model is loaded, or 'failed' with the reason; then every clip sent to it is answered with its text
// or its error. engine.ts sends one clip at a time and waits for the answer.
//
// A thread in the middle of a model run cannot be ended from outside: Bun crashes when a worker is terminated inside
// ONNX Runtime's binding. So the engine asks ('stop'), the transcriber gives up between two runs, and the thread
// says 'stopped' once the model is released and it is safe to end.

import { parentPort, workerData } from 'node:worker_threads';
import { Transcriber } from './transcriber.ts';

export interface WorkerData {
	modelDir: string;
	threads: number;
}

export type Request = { type: 'clip'; id: number; pcm: Float32Array; language: string | null } | { type: 'stop' };

export type Answer =
	| { type: 'ready' }
	| { type: 'failed'; message: string }
	| { type: 'text'; id: number; text: string }
	| { type: 'error'; id: number; message: string }
	| { type: 'stopped' };

if (!parentPort) throw new Error('stt/worker.ts runs as a worker of stt/engine.ts');
const port = parentPort;
const answer = (message: Answer) => port.postMessage(message);
const reason = (error: unknown) => (error instanceof Error ? error.message : String(error));

const { modelDir, threads } = workerData as WorkerData;
let transcriber: Transcriber | undefined;
let busy = false;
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
		if (!busy) await stop();
		return;
	}
	busy = true;
	try {
		if (!transcriber) throw new Error('the model is not loaded');
		const text = await transcriber.transcribe(request.pcm, request.language, () => stopping);
		answer({ type: 'text', id: request.id, text });
	} catch (error) {
		answer({ type: 'error', id: request.id, message: reason(error) });
	}
	busy = false;
	if (stopping) await stop();
});

try {
	transcriber = await Transcriber.load(modelDir, { threads });
	answer({ type: 'ready' });
} catch (error) {
	answer({ type: 'failed', message: reason(error) });
}
