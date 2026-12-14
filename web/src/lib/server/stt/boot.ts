// The server's one transcription service, and its start.
//
// The site must answer from the first moment, so nothing here is waited for: the queue starts, then the model is
// downloaded if it is not there yet (model.ts checks it at every start) and loaded, which takes a while. Until then
// the API answers 503. If the engine does not start (no network for the download, say), it is tried again, ever more
// rarely, and the site goes on without it.

import { MockEngine } from './mock-engine.ts';
import type { SttSettings } from './config.ts';
import { SttService } from './service.ts';
import type { Engine } from './types.ts';

/** What gets the model onto the disk and loads it: model.ts's and engine.ts's. */
export interface EngineModules {
	ensureModel: (dir: string, log?: (message: string) => void) => Promise<void>;
	loadEngine: (dir: string, options?: { threads?: number; slots?: number }) => Promise<Engine>;
}

/** The real ones. Imported only when asked for, so that the mock needs neither the model nor the runtime that runs it. */
async function engineModules(): Promise<EngineModules> {
	const [{ ensureModel }, { loadEngine }] = await Promise.all([import('./model.ts'), import('./engine.ts')]);
	return { ensureModel, loadEngine };
}

interface Running {
	service: SttService;
	/** Ends the tries to start the engine. */
	stop: AbortController;
}

// Kept on globalThis: under `vite dev` this module is loaded again on every edit, and the service must stay the one
const KEY = Symbol.for('vocakey.stt');
const slot = globalThis as { [KEY]?: Running };

/** The service, once startStt() has run. */
export const sttService = (): SttService | undefined => slot[KEY]?.service;

export interface StartOptions {
	/** Where the lines for the log go. */
	log?: (message: string) => void;
	/** Seconds to wait before try n + 1 of starting the engine: 10, 20, 40… and 5 minutes at most. */
	retrySeconds?: (attempt: number) => number;
	/** In place of model.ts and engine.ts: for the tests, which have no model. */
	modules?: () => Promise<EngineModules>;
}

/** Starts the service, once; returns at once. */
export function startStt(settings: SttSettings, options: StartOptions = {}): SttService {
	const running = slot[KEY];
	if (running) return running.service;
	const log = options.log ?? ((message: string) => console.log(message));
	const retrySeconds = options.retrySeconds ?? ((attempt: number) => Math.min(300, 10 * 2 ** attempt));
	const service = new SttService(settings.service, { log });
	const stop = new AbortController();
	slot[KEY] = { service, stop };
	void boot(service, settings, log, retrySeconds, options.modules ?? engineModules, stop.signal);
	return service;
}

/**
 * Stops the service: whoever waits or is being transcribed is answered 503, and the engine's threads are ended. It
 * is over only when they are, which the process must wait for (engine.ts: a thread cannot be cut off in the middle
 * of a model run). Safe to call more than once.
 */
export async function stopStt(): Promise<void> {
	const running = slot[KEY];
	if (!running) return;
	delete slot[KEY];
	running.stop.abort();
	await running.service.stop();
}

/** The engine the settings name, loaded. */
async function engineFor(
	settings: SttSettings,
	log: (message: string) => void,
	modules: () => Promise<EngineModules>
): Promise<Engine> {
	if (settings.engine === 'mock') return new MockEngine(settings.mock);
	const { ensureModel, loadEngine } = await modules();
	await ensureModel(settings.modelDir, log);
	return loadEngine(settings.modelDir, { threads: settings.threads, slots: settings.service.slots });
}

async function boot(
	service: SttService,
	settings: SttSettings,
	log: (message: string) => void,
	retrySeconds: (attempt: number) => number,
	modules: () => Promise<EngineModules>,
	stopped: AbortSignal
): Promise<void> {
	const started = performance.now();
	for (let attempt = 0; !stopped.aborted; attempt++) {
		try {
			await service.start();
			const engine = await engineFor(settings, log, modules);
			if (stopped.aborted) {
				await engine.close();
				return;
			}
			service.setEngine(engine);
			const seconds = ((performance.now() - started) / 1000).toFixed(1);
			log(`stt: ready after ${seconds} s: ${settings.engine} engine, ${settings.service.slots} at a time`);
			return;
		} catch (error) {
			const wait = retrySeconds(attempt);
			const message = error instanceof Error ? error.message : String(error);
			log(`stt: not started: ${message.split('\n')[0].slice(0, 200)}; trying again in ${wait} s`);
			await new Promise<void>((resolve) => {
				const timer = setTimeout(resolve, wait * 1000);
				// Neither a reason to stay up nor one to wait at shutdown
				timer.unref?.();
				stopped.addEventListener('abort', () => (clearTimeout(timer), resolve()), { once: true });
			});
		}
	}
}
