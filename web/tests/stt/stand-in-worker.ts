// A slot's thread without the model: the engine's own loop (slot.ts) around a transcriber that only waits. It is
// what slots.test.ts gives loadEngine() as its `worker`, so that the engine's handling of its threads (who gets
// which clip, a clip given up, a thread that dies, the stop) is tested in every run, with no model.
//
// Like a model run, a step here holds the thread and cannot be broken off: the transcriber is asked to stop only
// between two steps. The "model folder" the engine is given is a folder with the stand-in's settings (standIn()
// below writes them), where each thread also takes its number: 0 for the first to start, 1 for the next.

import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { parentPort, workerData } from 'node:worker_threads';
import { serveSlot, type ClipTranscriber } from '../../src/lib/server/stt/slot.ts';
import type { WorkerData } from '../../src/lib/server/stt/worker.ts';

export interface StandIn {
	/** A clip takes this many steps for each second of audio (one at least), each of `stepMs`. */
	stepsPerSecond?: number;
	stepMs?: number;
	/** How long each thread's "model" takes to load, by the thread's number; 0 for one not named. */
	loadMs?: number[];
	/** The threads whose model does not load. */
	failLoad?: number[];
	/** The threads that die, and how many ms after they said 'ready'. */
	dieAfterMs?: Record<number, number>;
	/** The threads that die when they are given a clip. */
	dieOnClip?: number[];
	/** Releasing the model throws. */
	closeThrows?: boolean;
}

/** A folder for loadEngine() to take as its model's, with these settings in it. The caller removes it. */
export function standIn(settings: StandIn = {}): string {
	const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'stt-stand-in-'));
	fs.writeFileSync(path.join(dir, 'settings.json'), JSON.stringify(settings));
	return dir;
}

export const STAND_IN_WORKER = new URL(import.meta.url);

/** What the stand-in answers for a clip: its length, its language, and the thread that took it. */
export const standInText = (samples: number, language: string | null, thread: number): string =>
	`${samples} samples in ${language ?? 'any language'} by thread ${thread}`;

if (parentPort) {
	const dir = (workerData as WorkerData).modelDir;
	const settings = JSON.parse(fs.readFileSync(path.join(dir, 'settings.json'), 'utf8')) as StandIn;
	// The thread's number: the first folder of that name it can make is its own
	let thread = 0;
	for (; ; thread++) {
		try {
			fs.mkdirSync(path.join(dir, `thread-${thread}`));
			break;
		} catch {
			// taken by a thread that started before
		}
	}
	const { stepsPerSecond = 10, stepMs = 5 } = settings;
	/** Lets the thread take its messages, as the wait for a model run's result does. */
	const turn = () => new Promise<void>((resolve) => setImmediate(resolve));

	const transcriber: ClipTranscriber = {
		async transcribe(pcm, language, stopped) {
			if (settings.dieOnClip?.includes(thread)) process.exit(1);
			const steps = Math.max(1, Math.round((pcm.length / 16000) * stepsPerSecond));
			for (let step = 0; step < steps; step++) {
				await turn();
				if (stopped()) throw new Error('stopped');
				Bun.sleepSync(stepMs);
			}
			return standInText(pcm.length, language, thread);
		},
		async close() {
			if (settings.closeThrows) throw new Error('the model would not be released');
		}
	};

	await serveSlot(parentPort, async () => {
		await Bun.sleep(settings.loadMs?.[thread] ?? 0);
		if (settings.failLoad?.includes(thread)) throw new Error('no model here');
		const die = settings.dieAfterMs?.[thread];
		if (die !== undefined) setTimeout(() => process.exit(1), die);
		return transcriber;
	});
}
