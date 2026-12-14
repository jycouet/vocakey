// The built server, started for a test: on a free port, with the mock engine unless the settings say otherwise.
import fs from 'node:fs';
import path from 'node:path';
import { until } from '../tests/helpers.ts';

export const BUILD = path.resolve(import.meta.dir, '..', 'build');

export interface Site {
	origin: string;
	api: string;
	/** Ends the server at once (SIGKILL is not used: it stops as `docker stop` stops it). */
	stop(): Promise<void>;
	/** Sends the process a signal. */
	signal(name: 'SIGTERM' | 'SIGINT'): void;
	/** Resolves with the exit code when the process has ended. */
	exited: Promise<number>;
	/** Everything the server has written so far. */
	log(): string;
}

/** Starts the build with these settings, and waits until it listens. `startMs`: how long that may take. */
export async function serve(env: Record<string, string> = {}, startMs = 20_000): Promise<Site> {
	if (!fs.existsSync(path.join(BUILD, 'index.js'))) throw new Error('no build/index.js: run bun run build first');
	const child = Bun.spawn(['bun', path.join(BUILD, 'index.js')], {
		env: { ...process.env, STT_ENGINE: 'mock', STT_MOCK_COST: '0', PORT: '0', HOST: '127.0.0.1', ...env },
		stdout: 'pipe',
		stderr: 'pipe'
	});
	let log = '';
	const collect = async (stream: ReadableStream<Uint8Array>): Promise<void> => {
		for await (const chunk of stream) log += new TextDecoder().decode(chunk);
	};
	void collect(child.stdout);
	void collect(child.stderr);
	let origin: string | undefined;
	await until(() => {
		origin = log.match(/Listening on (http:\/\/[^\s/]+)/)?.[1];
		return origin !== undefined || child.exitCode !== null;
	}, startMs);
	if (!origin) throw new Error(`the server did not start:\n${log}`);
	return {
		origin,
		api: `${origin}/v1/audio/transcriptions`,
		log: () => log,
		signal: (name) => child.kill(name),
		exited: child.exited,
		async stop() {
			child.kill();
			await child.exited;
		}
	};
}

/** A transcription request's form: the fields, then the file. */
export const form = (wav: Uint8Array<ArrayBuffer>, fields: Record<string, string> = {}): FormData => {
	const data = new FormData();
	for (const [name, value] of Object.entries(fields)) data.set(name, value);
	data.set('file', new File([wav], 'audio.wav', { type: 'audio/wav' }));
	return data;
};

export const health = async (site: Site): Promise<{ ready: boolean; running: number; waiting: number }> =>
	(await fetch(`${site.origin}/v1/health`)).json() as Promise<{ ready: boolean; running: number; waiting: number }>;
