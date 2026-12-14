// How fast the speech engine is on this machine, and what it takes:
//
//   bun web/scripts/stt-bench.ts --model-dir web/.model [--threads 2] [--slots 1] [--text] [clips.wav ...]
//
// Downloads the model into --model-dir if it is not there (295 MB), loads the engine, and for each clip (16 kHz mono
// 16-bit WAV; without any, two of the test fixtures, 4.5 s and 52 s) transcribes it once alone and then once in
// every slot at the same time. It prints:
// - how long the model took to load, and the process's memory (RSS) after loading and at its peak;
// - per clip, the seconds of computing per second of audio, alone and with every slot busy. Slots that really run
//   side by side take about as long together as one alone; slots sharing a core take that many times longer;
// - the longest a 10 ms timer on the main thread was late while clips were transcribed: whether the website, which
//   the same process serves, stays responsive.
// --text also prints what was transcribed.

import os from 'node:os';
import path from 'node:path';
import { parseArgs } from 'node:util';
import { loadEngine } from '../src/lib/server/stt/engine.ts';
import { ensureModel } from '../src/lib/server/stt/model.ts';
import { SAMPLE_RATE } from '../src/lib/server/stt/types.ts';
import { fixtureAudio, fixtures, readWav } from '../tests/stt/clips.ts';

const { values, positionals } = parseArgs({
	options: {
		'model-dir': { type: 'string' },
		threads: { type: 'string', default: '2' },
		slots: { type: 'string', default: '1' },
		language: { type: 'string' },
		text: { type: 'boolean', default: false }
	},
	allowPositionals: true
});
if (!values['model-dir']) {
	console.error(
		'usage: bun web/scripts/stt-bench.ts --model-dir DIR [--threads 2] [--slots 1] [--language en] [--text] [clips.wav ...]'
	);
	process.exit(2);
}
const modelDir = path.resolve(values['model-dir']);
const threads = Number(values.threads);
const slots = Number(values.slots);

const megabytes = (bytes: number) => `${Math.round(bytes / 2 ** 20)} MB`;
const seconds = (ms: number) => `${(ms / 1000).toFixed(2)} s`;

/** The process's memory, sampled: the peak is what the server must have free. */
let peakRss = 0;
const sampleRss = () => (peakRss = Math.max(peakRss, process.memoryUsage().rss));
const rssTimer = setInterval(sampleRss, 50);

/** The main thread's lateness: a timer every 10 ms, and the most it was late since the last reset. */
const TICK_MS = 10;
let lastTick = performance.now();
let worstLag = 0;
const lagTimer = setInterval(() => {
	const now = performance.now();
	worstLag = Math.max(worstLag, now - lastTick - TICK_MS);
	lastTick = now;
}, TICK_MS);
const resetLag = () => {
	lastTick = performance.now();
	worstLag = 0;
};

const cpu = os.cpus();
console.log(`${os.platform()}/${os.arch()}, ${cpu.length} × ${cpu[0]?.model ?? 'cpu'}, Bun ${Bun.version}`);
console.log(`threads per slot: ${threads}, slots: ${slots}`);

await ensureModel(modelDir, (message) => console.log(`model: ${message}`));
const before = process.memoryUsage().rss;
let started = performance.now();
const engine = await loadEngine(modelDir, { threads, slots });
console.log(`loaded in ${seconds(performance.now() - started)}; RSS ${megabytes(before)} -> ${megabytes(sampleRss())}`);

const clips: Array<{ name: string; audio: Float32Array; language?: string }> =
	positionals.length > 0
		? positionals.map((file) => ({ name: path.basename(file), audio: readWav(file), language: values.language }))
		: fixtures()
				.filter((clip) => clip.name === 'en-samantha' || clip.name === 'en-long')
				.map((clip) => ({ name: clip.name, audio: fixtureAudio(clip), language: values.language ?? clip.language }));

// The first run of a model is slower than the rest (its memory is not there yet): one short clip per slot first.
await Promise.all(Array.from({ length: slots }, () => engine.transcribe(clips[0].audio.subarray(0, 2 * SAMPLE_RATE))));

let audioSeconds = 0;
let aloneMs = 0;
let togetherMs = 0;
let aloneLag = 0;
let togetherLag = 0;
/** A line of the table: the clip, its length, and the time and the time per second of audio, alone and together. */
const row = (clip: string, audio: string, alone: string, aloneRate: string, together: string, togetherRate: string) =>
	console.log(
		`${clip.slice(0, 28).padEnd(28)} ${audio.padStart(8)} ${alone.padStart(9)} ${aloneRate.padStart(7)} ` +
			`${together.padStart(10)} ${togetherRate.padStart(7)}`
	);
console.log('');
row('clip', 'audio', 'alone', 'per s', `${slots} at once`, 'per s');
for (const clip of clips) {
	const length = clip.audio.length / SAMPLE_RATE;
	const options = { language: clip.language };

	resetLag();
	started = performance.now();
	const text = await engine.transcribe(clip.audio, options);
	const alone = performance.now() - started;
	aloneLag = Math.max(aloneLag, worstLag);

	resetLag();
	started = performance.now();
	await Promise.all(Array.from({ length: slots }, () => engine.transcribe(clip.audio, options)));
	const together = performance.now() - started;
	togetherLag = Math.max(togetherLag, worstLag);

	audioSeconds += length;
	aloneMs += alone;
	togetherMs += together;
	const rate = (ms: number) => (ms / 1000 / length).toFixed(3);
	row(clip.name, `${length.toFixed(1)} s`, seconds(alone), rate(alone), seconds(together), rate(together));
	if (values.text) console.log(`  ${text}`);
}

clearInterval(lagTimer);
clearInterval(rssTimer);
console.log(
	`\nall clips: ${(aloneMs / 1000 / audioSeconds).toFixed(3)} s of computing per second of audio alone, ` +
		`${(togetherMs / 1000 / audioSeconds).toFixed(3)} with ${slots} at once ` +
		`(${slots} at once took ${(togetherMs / aloneMs).toFixed(2)}× as long as one alone; 1× is fully parallel)`
);
console.log(
	`main thread: a 10 ms timer was at most ${aloneLag.toFixed(0)} ms late with one clip, ` +
		`${togetherLag.toFixed(0)} ms with ${slots}`
);
console.log(`memory: peak RSS ${megabytes(sampleRss())}, now ${megabytes(process.memoryUsage().rss)}`);
await engine.close();
