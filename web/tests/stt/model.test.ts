// The model's download, against a server of the test's own: what ensureModel() does at a first start, at a later
// one, and when a file on the disk or on the way is not the pinned one. No model and no internet.

import { afterAll, afterEach, beforeEach, expect, test } from 'bun:test';
import { createHash } from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { ensureFiles, MODEL, type ModelFile } from '../../src/lib/server/stt/model.ts';

const bytes = (length: number, seed: number) => Uint8Array.from({ length }, (_, i) => (i * 31 + seed) & 0xff);
const sha256 = (data: Uint8Array) => createHash('sha256').update(data).digest('hex');

/** What the server holds, by file name: the tests change it to serve a wrong file. */
const served = new Map<string, Uint8Array<ArrayBuffer>>([
	['weights.bin', bytes(300_000, 1)],
	['graph.onnx', bytes(5_000, 2)]
]);
const files: ModelFile[] = [...served].map(([name, data]) => ({ name, size: data.length, sha256: sha256(data) }));
const requests: string[] = [];
/** A file whose download never ends: its first bytes come, and then nothing more. */
const STALLING = 'stalling.bin';
const server = Bun.serve({
	port: 0,
	fetch(request) {
		const name = new URL(request.url).pathname.slice(1);
		requests.push(name);
		if (name === STALLING) {
			return new Response(
				new ReadableStream({
					start(controller) {
						controller.enqueue(bytes(20_000, 3));
					}
				})
			);
		}
		const data = served.get(name);
		return data ? new Response(data) : new Response('not here', { status: 404 });
	}
});
const urlOf = (file: ModelFile) => `http://localhost:${server.port}/${file.name}`;
afterAll(() => server.stop(true));
/** ensureFiles() from the test's server, a failed download tried again at once. */
const ensure = (dir: string, log?: (message: string) => void) => ensureFiles(dir, files, urlOf, log, 0);

let dir: string;
beforeEach(() => {
	dir = fs.mkdtempSync(path.join(os.tmpdir(), 'stt-model-'));
	requests.length = 0;
});
afterEach(() => fs.rmSync(dir, { recursive: true, force: true }));
const onDisk = (name: string) => new Uint8Array(fs.readFileSync(path.join(dir, name)));
const leftovers = () => fs.readdirSync(dir).filter((name) => name.includes('.part-'));

test('a first start downloads every file; a later one asks for nothing and reads nothing', async () => {
	await ensure(dir);
	expect(requests).toEqual(['weights.bin', 'graph.onnx']);
	for (const [name, data] of served) expect(sha256(onDisk(name))).toBe(sha256(data));
	expect(leftovers()).toEqual([]);

	// the second time the list of checked files is enough: nothing is hashed, so nothing is logged
	const log: string[] = [];
	await ensure(dir, (message) => log.push(message));
	expect(requests.length).toBe(2);
	expect(log).toEqual([]);
});

test('a file put there by hand is hashed once, not downloaded', async () => {
	for (const [name, data] of served) fs.writeFileSync(path.join(dir, name), data);
	const log: string[] = [];
	await ensure(dir, (message) => log.push(message));
	expect(requests).toEqual([]);
	expect(log).toEqual(['weights.bin: checking', 'graph.onnx: checking']);
	log.length = 0;
	await ensure(dir, (message) => log.push(message));
	expect(log).toEqual([]);
});

test('a file that is short, changed or gone is fetched again', async () => {
	await ensure(dir);
	// the same size with other bytes: its time of change gives it away, and then its hash
	const changed = onDisk('weights.bin');
	changed[1000] ^= 0xff;
	fs.writeFileSync(path.join(dir, 'weights.bin'), changed);
	fs.utimesSync(path.join(dir, 'weights.bin'), new Date(), new Date(Date.now() + 5000));
	fs.truncateSync(path.join(dir, 'graph.onnx'), 100);
	requests.length = 0;
	await ensure(dir);
	expect(requests).toEqual(['weights.bin', 'graph.onnx']);
	for (const [name, data] of served) expect(sha256(onDisk(name))).toBe(sha256(data));

	fs.rmSync(path.join(dir, 'graph.onnx'));
	requests.length = 0;
	await ensure(dir);
	expect(requests).toEqual(['graph.onnx']);
});

test('a download that is not the pinned file is never kept', async () => {
	const right = served.get('graph.onnx')!;
	const log: string[] = [];
	try {
		// the right length, other bytes: every attempt fails on the hash, and nothing is left under any name
		served.set('graph.onnx', bytes(right.length, 9));
		const failed = ensure(dir, (message) => log.push(message));
		await expect(failed).rejects.toThrow('graph.onnx: download failed (SHA-256');
		expect(requests.filter((name) => name === 'graph.onnx').length).toBe(3);
		expect(fs.existsSync(path.join(dir, 'graph.onnx'))).toBe(false);
		expect(leftovers()).toEqual([]);
		// the file before it is whole and stays
		expect(sha256(onDisk('weights.bin'))).toBe(files[0].sha256);

		served.set('graph.onnx', bytes(right.length + 1, 2));
		await expect(ensure(dir)).rejects.toThrow('longer than');
		served.delete('graph.onnx');
		await expect(ensure(dir)).rejects.toThrow('HTTP 404');
		expect(leftovers()).toEqual([]);
	} finally {
		served.set('graph.onnx', right);
	}
	await ensure(dir);
	expect(sha256(onDisk('graph.onnx'))).toBe(sha256(right));
});

test('a stop while a file is on its way: the download ends there and leaves nothing behind', async () => {
	const stalling: ModelFile = { name: STALLING, size: 300_000, sha256: files[0].sha256 };
	const stop = new AbortController();
	const log: string[] = [];
	const ended = ensureFiles(dir, [files[1], stalling, files[0]], urlOf, (message) => log.push(message), 0, stop.signal).then(
		() => 'downloaded',
		(error: unknown) => error
	);
	// Its first bytes are on the disk, under its temporary name
	const arrived = (): boolean =>
		leftovers().some((name) => name.startsWith(STALLING) && (fs.statSync(path.join(dir, name), { throwIfNoEntry: false })?.size ?? 0) > 0);
	while (!arrived()) await Bun.sleep(5);
	const asked = performance.now();
	stop.abort();
	expect(await ended).toBeInstanceOf(Error);
	// At once: not when the download has stalled for a minute, or been tried again
	expect(performance.now() - asked).toBeLessThan(1000);
	expect(leftovers()).toEqual([]);
	// The file before it is whole and stays; the stopped one has no name, and the one after it was not asked for
	expect(fs.readdirSync(dir).sort()).toEqual(['.verified.json', 'graph.onnx']);
	expect(requests).toEqual(['graph.onnx', STALLING]);
	expect(log).toEqual(['graph.onnx: downloading 0.0 MB', `${STALLING}: downloading 0.3 MB`]);
	// And once stopped, nothing is even looked at
	requests.length = 0;
	await expect(ensureFiles(dir, files, urlOf, undefined, 0, stop.signal)).rejects.toBeInstanceOf(Error);
	expect(requests).toEqual([]);
});

test('what a crashed download left is cleared once it is old', async () => {
	const old = path.join(dir, 'weights.bin.part-123-abcdefgh');
	const young = path.join(dir, 'weights.bin.part-456-ijklmnop');
	fs.writeFileSync(old, 'half');
	fs.utimesSync(old, new Date(0), new Date(0));
	fs.writeFileSync(young, 'half');
	await ensure(dir);
	expect(fs.existsSync(old)).toBe(false);
	// another process may still be writing this one
	expect(fs.existsSync(young)).toBe(true);
});

test('the pinned model is the 4-bit export and Cohere\'s tokenizer, 295 MB', () => {
	expect(MODEL.files.map((file) => file.name)).toEqual([
		'encoder.onnx',
		'encoder.onnx.data',
		'decoder.onnx',
		'decoder.onnx.data',
		'tokenizer.json'
	]);
	for (const file of MODEL.files) expect(file.sha256).toMatch(/^[0-9a-f]{64}$/);
	expect(MODEL.commit).toMatch(/^[0-9a-f]{40}$/);
	expect(MODEL.files.reduce((sum, file) => sum + file.size, 0)).toBe(295_153_286);
});
