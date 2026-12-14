// The transcription service's settings, from the environment. A value that cannot be used stops the server at its
// start, with the variable's name.
//
//   STT_ENGINE       onnx (the model) or mock (a fixed text after a wait; mock-engine.ts). Default: onnx, and mock
//                    under `vite dev`.
//   MODEL_DIR        where the model is downloaded to (295 MB) and loaded from. Default: ./.model, where the
//                    engine's scripts and tests keep it too.
//   STT_SLOTS        transcriptions at a time. Default 1: each slot loads its own copy of the model, and one slot on
//                    two threads holds half the memory of two slots on one (about 0.7 GB at its peak, against 1.0 to
//                    1.3 GB), answers a lone request about 1.6 times as fast, and gets through about a fifth less
//                    audio when it is busy (measured on an M3).
//   STT_THREADS      the engine's threads for each of them. Default 2, the production server's two cores.
//   STT_PER_IP       requests one address may have in flight. Default 2.
//   STT_DEADLINE_S   a request that would not be answered within this many seconds is refused at once. Default 50:
//                    the device stops waiting at 60 (STT_TIMEOUT_MS, main/stt_client.c).
//   STT_COST_SEED    seconds of work for a second of audio, until the server has measured it, and what its
//                    estimate goes back to while nothing is measured (estimate.ts). Default 0.3: the engine
//                    measured 0.09 on an M3 with one slot on two threads, and 0.155 on CI's x86-64 runner and 0.20
//                    to 0.25 in a 2-core linux/arm64 container with two slots on one thread each
//                    (scripts/stt-bench.ts), so 0.3 errs towards refusing. It must leave the shortest recording
//                    inside STT_DEADLINE_S.
//   STT_MOCK_COST    the mock engine's wait, in seconds for a second of audio. Default 0.05.
//   STT_MOCK_TEXT    what the mock engine answers.
//   VOCAKEY_KEYS     the keys a request may carry, in base64, separated by commas, in place of the built-in one
//                    (key.ts).

import path from 'node:path';
import { MIN_AUDIO_S } from './estimate.ts';
import { acceptedKeys } from './key.ts';
import { DEFAULTS, type SttConfig } from './service.ts';

export interface SttSettings {
	engine: 'onnx' | 'mock';
	modelDir: string;
	threads: number;
	service: SttConfig;
	mock: { cost: number; text?: string };
}

type Env = Record<string, string | undefined>;

/** The engine's threads for a transcription: the production server's two cores, for the one slot. */
export const DEFAULT_THREADS = 2;

function number(env: Env, name: string, fallback: number, { integer = false, min = 0 } = {}): number {
	const raw = env[name]?.trim();
	if (raw === undefined || raw === '') return fallback;
	const value = Number(raw);
	if (!Number.isFinite(value) || value < min || (integer && !Number.isInteger(value))) {
		throw new Error(`${name}=${raw}: expected ${integer ? 'a whole number' : 'a number'} of at least ${min}`);
	}
	return value;
}

export function sttSettings(env: Env, { dev = false } = {}): SttSettings {
	const engine = env.STT_ENGINE?.trim() || (dev ? 'mock' : 'onnx');
	if (engine !== 'onnx' && engine !== 'mock') throw new Error(`STT_ENGINE=${engine}: expected onnx or mock`);
	const positive = { min: Number.MIN_VALUE };
	const deadlineSeconds = number(env, 'STT_DEADLINE_S', DEFAULTS.deadlineSeconds, positive);
	const costSeed = number(env, 'STT_COST_SEED', DEFAULTS.costSeed, positive);
	// The estimate starts at the seed, and goes back to it whenever nothing is measured (estimate.ts). At a seed
	// that makes even the shortest recording too late, the server would refuse everything, and so never measure
	if (costSeed * MIN_AUDIO_S >= deadlineSeconds) {
		throw new Error(
			`STT_COST_SEED=${costSeed}: at that cost no recording would be done within STT_DEADLINE_S=${deadlineSeconds}`
		);
	}
	return {
		engine,
		modelDir: path.resolve(env.MODEL_DIR?.trim() || '.model'),
		threads: number(env, 'STT_THREADS', DEFAULT_THREADS, { integer: true, min: 1 }),
		service: {
			...DEFAULTS,
			slots: number(env, 'STT_SLOTS', DEFAULTS.slots, { integer: true, min: 1 }),
			perAddress: number(env, 'STT_PER_IP', DEFAULTS.perAddress, { integer: true, min: 1 }),
			deadlineSeconds,
			costSeed,
			keys: acceptedKeys(env.VOCAKEY_KEYS)
		},
		mock: { cost: number(env, 'STT_MOCK_COST', 0.05), text: env.STT_MOCK_TEXT || undefined }
	};
}
