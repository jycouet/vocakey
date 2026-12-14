// The front end against the Python one: the features of a fixture, the dither's noise, the cuts of the long clip.
// reference.json holds what transformers computed (scripts/stt-reference/reference.py fixtures).

import { expect, test } from 'bun:test';
import { splitAudio, joinTexts } from '../../src/lib/server/stt/chunks.ts';
import { torchRandn } from '../../src/lib/server/stt/dither.ts';
import { logMel, MELS } from '../../src/lib/server/stt/features.ts';
import { fixtureAudio, fixtures, floats, reference } from './clips.ts';

const ref = reference();
const clip = (name: string) => fixtureAudio(fixtures().find((fixture) => fixture.name === name)!);

test('the dither is torch.randn seeded with the length', () => {
	for (const [count, base64] of Object.entries(ref.dither)) {
		const expected = floats(base64);
		const noise = torchRandn(Number(count), Number(count));
		expect(noise.length).toBe(expected.length);
		let worst = 0;
		for (let i = 0; i < noise.length; i++) worst = Math.max(worst, Math.abs(noise[i] - expected[i]));
		// the same numbers, to the rounding of a float's log, sin and cos
		expect(worst).toBeLessThan(2e-6);
	}
});

test('the features are the Python extractor\'s', () => {
	const { data, frames } = logMel(clip(ref.features.clip));
	expect(frames).toBe(ref.features.frames);
	const expected = floats(ref.features.values);
	expect(expected.length).toBe(ref.features.rows.length * MELS);
	let worst = 0;
	let sum = 0;
	ref.features.rows.forEach((frame, row) => {
		for (let m = 0; m < MELS; m++) {
			const difference = Math.abs(data[frame * MELS + m] - expected[row * MELS + m]);
			worst = Math.max(worst, difference);
			sum += difference;
		}
	});
	// The values are normalised to unit deviation. torch's float32 against float64 here leaves 3e-5 at the worst
	// and 3e-7 on average; a wrong window, filter or normalisation leaves tenths, and no dither hundredths.
	expect(worst).toBeLessThan(5e-4);
	expect(sum / expected.length).toBeLessThan(1e-5);
});

test('a long clip is cut where the reference cuts it', () => {
	for (const fixture of fixtures()) {
		expect(splitAudio(fixtureAudio(fixture))).toEqual(ref.clips[fixture.name].chunks);
	}
});

test('a clip of 35 s or less is one piece, a longer one is cut in its last 5 s at the quietest tenth', () => {
	const rate = 16000;
	const tone = (seconds: number) => Float32Array.from({ length: seconds * rate }, (_, i) => Math.sin(i * 0.3) * 0.5);
	expect(splitAudio(tone(35))).toEqual([[0, 35 * rate]]);

	const long = tone(80);
	// two quiet tenths in the first piece's last 5 s (the quieter one second), one in the second piece's
	long.fill(0.01, 31 * rate, 31 * rate + 1600);
	long.fill(0, 33 * rate, 33 * rate + 1600);
	const second = 33 * rate + 31 * rate + 3200;
	long.fill(0, second, second + 1600);
	expect(splitAudio(long)).toEqual([
		[0, 33 * rate],
		[33 * rate, second],
		[second, 80 * rate]
	]);

	// without a quieter place, the first window looked at: 5 s before the end
	expect(splitAudio(new Float32Array(36 * rate))).toEqual([
		[0, 30 * rate],
		[30 * rate, 36 * rate]
	]);
});

test('the pieces join with a space, except in Chinese and Japanese', () => {
	expect(joinTexts(['One. ', '', ' Two.'], 'en')).toBe('One. Two.');
	expect(joinTexts(['One.', 'Two.'], null)).toBe('One. Two.');
	expect(joinTexts(['今日は', '会議です。'], 'ja')).toBe('今日は会議です。');
	expect(joinTexts(['你好。', '再见。'], 'zh')).toBe('你好。再见。');
	// detected: the script decides
	expect(joinTexts(['今日は', '会議です。'], null)).toBe('今日は会議です。');
	expect(joinTexts(['Tokyo の', 'meeting room'], null)).toBe('Tokyo の meeting room');
	expect(joinTexts(['', ' '], 'en')).toBe('');
});
