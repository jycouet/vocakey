// One slot of the engine: a thread with the model loaded, transcribing one clip at a time for engine.ts.
//
// A model run holds its thread until it is done, so each slot has its own (see transcriber.ts). What the thread says
// to engine.ts and what it is told is in slot.ts, which this file runs with the model.
//
// A model run cannot be broken off from outside, and a thread in the middle of one cannot be ended: Bun crashes when
// a worker is terminated inside ONNX Runtime's binding. So the engine asks, and the transcriber gives up between two
// runs (slot.ts).

import { parentPort, workerData } from 'node:worker_threads';
import { serveSlot } from './slot.ts';
import { Transcriber } from './transcriber.ts';

export interface WorkerData {
	modelDir: string;
	threads: number;
}

if (!parentPort) throw new Error('stt/worker.ts runs as a worker of stt/engine.ts');

const { modelDir, threads } = workerData as WorkerData;
await serveSlot(parentPort, () => Transcriber.load(modelDir, { threads }));
