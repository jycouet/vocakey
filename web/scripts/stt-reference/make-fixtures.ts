// The speech engine's test clips, spoken by macOS: `bun web/scripts/stt-reference/make-fixtures.ts`.
//
// Reads web/tests/stt/fixtures/fixtures.json and writes each clip that has a `say` (a voice and a text) or a
// `silence` (seconds) as 16 kHz mono 16-bit WAV, the format the VocaKey device records. A clip made of `parts` has no
// file: the tests and reference.py put it together from the others. The voices are Apple's, so the files are
// committed: another macOS may speak the same text differently. After a change here, run reference.py's `fixtures`
// again, which writes the transcripts the tests compare with.

import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const FIXTURES = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../../tests/stt/fixtures');
const SAMPLE_RATE = 16000;

interface Clip {
	name: string;
	file?: string;
	say?: { voice: string; text: string };
	silence?: number;
}

function run(command: string, args: string[]): void {
	const done = Bun.spawnSync([command, ...args], { stdout: 'inherit', stderr: 'inherit' });
	if (done.exitCode !== 0) throw new Error(`${command} failed (${done.exitCode})`);
}

/** A WAV file of zeros: the 44-byte header and nothing but silence. */
function silence(seconds: number): Uint8Array {
	const bytes = Math.round(seconds * SAMPLE_RATE) * 2;
	const wav = new DataView(new ArrayBuffer(44 + bytes));
	const ascii = (at: number, text: string) => [...text].forEach((c, i) => wav.setUint8(at + i, c.charCodeAt(0)));
	ascii(0, 'RIFF');
	wav.setUint32(4, 36 + bytes, true);
	ascii(8, 'WAVEfmt ');
	wav.setUint32(16, 16, true);
	wav.setUint16(20, 1, true); // PCM
	wav.setUint16(22, 1, true); // mono
	wav.setUint32(24, SAMPLE_RATE, true);
	wav.setUint32(28, SAMPLE_RATE * 2, true);
	wav.setUint16(32, 2, true);
	wav.setUint16(34, 16, true);
	ascii(36, 'data');
	wav.setUint32(40, bytes, true);
	return new Uint8Array(wav.buffer);
}

const spec: { clips: Clip[] } = JSON.parse(fs.readFileSync(path.join(FIXTURES, 'fixtures.json'), 'utf8'));
const scratch = fs.mkdtempSync(path.join(os.tmpdir(), 'stt-fixtures-'));
for (const clip of spec.clips) {
	if (!clip.file) continue;
	const out = path.join(FIXTURES, clip.file);
	if (clip.say) {
		const spoken = path.join(scratch, `${clip.name}.aiff`);
		run('say', ['-v', clip.say.voice, '-o', spoken, clip.say.text]);
		run('afconvert', ['-f', 'WAVE', '-d', `LEI16@${SAMPLE_RATE}`, '-c', '1', spoken, out]);
	} else if (clip.silence) {
		fs.writeFileSync(out, silence(clip.silence));
	}
	console.log(`${clip.file}: ${fs.statSync(out).size} bytes`);
}
fs.rmSync(scratch, { recursive: true });
