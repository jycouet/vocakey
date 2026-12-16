// Writes the FLAC fixtures of tests/fixtures/flac/ from their sources (tests/flac-sources.ts): with ffmpeg (on the
// PATH), and with the device's own encoder (core/flacenc.c, built by `make -C test/host flac_encode`, which needs a C
// compiler; it comes with draft PR #51 and is not on main yet). The files are committed; run this again only when a
// source or an encoder's settings change.
//
//   bun scripts/flac-fixtures.ts

import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { FLAC_FILES, FLAC_FIXTURES, flacSources, sourceWav } from '../tests/flac-sources.ts';

/** The file with STREAMINFO as its one metadata block. */
function streaminfoOnly(flac: Uint8Array): Uint8Array {
	let at = 4;
	for (;;) {
		const last = flac[at] & 0x80;
		at += 4 + ((flac[at + 1] << 16) | (flac[at + 2] << 8) | flac[at + 3]);
		if (last) break;
	}
	const head = flac.slice(0, 4 + 4 + 34);
	head[4] |= 0x80;
	const out = new Uint8Array(head.length + flac.length - at);
	out.set(head);
	out.set(flac.subarray(at), head.length);
	return out;
}

const root = path.resolve(import.meta.dir, '..', '..');
execFileSync('make', ['-C', path.join(root, 'test', 'host'), 'flac_encode'], { stdio: 'inherit' });
const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'flac-fixtures-'));
const sources = flacSources();
fs.mkdirSync(FLAC_FIXTURES, { recursive: true });

for (const { file, source, encoder } of FLAC_FILES) {
	const wav = path.join(tmp, `${source}.wav`);
	fs.writeFileSync(wav, sourceWav(sources[source]));
	const out = path.join(FLAC_FIXTURES, file);
	if (encoder === 'device') execFileSync(path.join(root, 'test', 'host', 'flac_encode'), [wav, out]);
	else {
		execFileSync('ffmpeg', ['-v', 'error', '-y', '-i', wav, '-c:a', 'flac', ...encoder, '-map_metadata', '-1',
			'-fflags', '+bitexact', '-flags:a', '+bitexact', out]);
		// ffmpeg adds a comment block and 8 KB of padding. One file keeps them, for the parser's walk over the
		// blocks; the others keep STREAMINFO alone, to stay small
		if (file !== 'lpc.flac') fs.writeFileSync(out, streaminfoOnly(fs.readFileSync(out)));
	}
	console.log(`${file}: ${fs.statSync(out).size} bytes`);
}
fs.rmSync(tmp, { recursive: true });
