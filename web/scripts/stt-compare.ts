// The engine's transcripts against Cohere's reference, clip by clip:
//
//   bun web/scripts/stt-compare.ts --model-dir web/.model --fixtures
//   bun web/scripts/stt-compare.ts --model-dir web/.model --reference ref.json [--worst 5]
//
// --fixtures takes the committed test clips and the transcripts in tests/stt/fixtures/reference.json, in both
// transcript modes, with each clip's language and with the language detected. --reference takes a file that
// scripts/stt-reference/reference.py's `transcribe` wrote, and transcribes the same clips in the same language and
// mode. For each set it prints how many transcripts are the reference's to the letter, the word error rate against
// the reference as written (capitals and punctuation count) and on the words alone, and the clips furthest off.
//
// The reference is the official checkpoint in float32; the engine runs 4-bit weights. A different comma or "4" for
// "four" here and there is that. Words missing where a long clip was cut, another language, or text for silence
// would be the engine's own mistakes.
//
// It prints transcripts: keep its output out of the repository when the clips are private recordings.

import path from 'node:path';
import { parseArgs } from 'node:util';
import fs from 'node:fs';
import { ensureModel } from '../src/lib/server/stt/model.ts';
import type { TranscriptMode } from '../src/lib/server/stt/tokens.ts';
import { Transcriber } from '../src/lib/server/stt/transcriber.ts';
import { fixtureAudio, fixtures, readWav, reference, wordErrors } from '../tests/stt/clips.ts';

const { values } = parseArgs({
	options: {
		'model-dir': { type: 'string' },
		fixtures: { type: 'boolean', default: false },
		reference: { type: 'string' },
		worst: { type: 'string', default: '5' }
	}
});
if (!values['model-dir'] || (!values.fixtures && !values.reference)) {
	console.error('usage: bun web/scripts/stt-compare.ts --model-dir DIR (--fixtures | --reference FILE) [--worst 5]');
	process.exit(2);
}
const modelDir = path.resolve(values['model-dir']);
await ensureModel(modelDir, (message) => console.log(`model: ${message}`));

interface Case {
	name: string;
	audio: () => Float32Array;
	language: string | null;
	expected: string;
}

const transcribers = new Map<TranscriptMode, Transcriber>();
async function transcriber(mode: TranscriptMode): Promise<Transcriber> {
	let loaded = transcribers.get(mode);
	if (!loaded) transcribers.set(mode, (loaded = await Transcriber.load(modelDir, { mode })));
	return loaded;
}

async function compare(title: string, mode: TranscriptMode, cases: Case[]): Promise<void> {
	const engine = await transcriber(mode);
	const rows: Array<{ name: string; expected: string; text: string; errors: number; words: number }> = [];
	const total = { exact: 0, errors: 0, words: 0, plainErrors: 0, plainWords: 0 };
	for (const { name, audio, language, expected } of cases) {
		const text = await engine.transcribe(audio(), language);
		const written = wordErrors(expected, text);
		const plain = wordErrors(expected, text, true);
		if (text === expected) total.exact++;
		total.errors += written.errors;
		total.words += written.words;
		total.plainErrors += plain.errors;
		total.plainWords += plain.words;
		rows.push({ name, expected, text, ...written });
	}
	const rate = (errors: number, words: number) => `${((100 * errors) / Math.max(1, words)).toFixed(2)} %`;
	console.log(
		`\n${title}: ${total.exact} of ${cases.length} exact; word error rate ${rate(total.errors, total.words)} as written, ` +
			`${rate(total.plainErrors, total.plainWords)} on the words alone (${total.words} reference words)`
	);
	const share = (row: { errors: number; words: number }) => row.errors / Math.max(1, row.words);
	const off = rows.filter((row) => row.text !== row.expected).sort((a, b) => share(b) - share(a));
	for (const row of off.slice(0, Number(values.worst))) {
		console.log(`  ${row.name}: ${row.errors} of ${row.words}`);
		console.log(`    reference: ${row.expected}`);
		console.log(`    engine:    ${row.text}`);
	}
}

if (values.fixtures) {
	const expected = reference().clips;
	const clips = fixtures();
	for (const mode of ['verbatim', 'clean'] as const) {
		const named = clips.map((clip) => ({
			name: clip.name,
			audio: () => fixtureAudio(clip),
			language: clip.language ?? null,
			expected: expected[clip.name][mode]
		}));
		await compare(`fixtures, ${mode}, the clip's language`, mode, named);
		const detected = clips.map((clip) => ({
			name: clip.name,
			audio: () => fixtureAudio(clip),
			language: null,
			expected: expected[clip.name][mode === 'clean' ? 'detectedClean' : 'detected']
		}));
		await compare(`fixtures, ${mode}, language detected`, mode, detected);
	}
}

if (values.reference) {
	const file = JSON.parse(fs.readFileSync(values.reference, 'utf8')) as {
		language: string;
		mode: TranscriptMode;
		clips: Record<string, string>;
	};
	const cases = Object.entries(file.clips).map(([clip, expected]) => ({
		name: path.basename(clip),
		audio: () => readWav(clip),
		language: file.language === 'auto' ? null : file.language,
		expected
	}));
	await compare(`${path.basename(values.reference)}, ${file.mode}, language ${file.language}`, file.mode, cases);
}

for (const loaded of transcribers.values()) await loaded.close();
