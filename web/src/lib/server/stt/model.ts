// Which model the engine runs, and getting it onto the disk.
//
// Cohere publishes Transcribe 2.0 Nano as BF16 safetensors for PyTorch only. What runs here is a community export of
// it to ONNX with 4-bit weights (MatMulNBits), made for a browser app but built from ONNX Runtime's own operators,
// which its CPU provider has too. Every file is pinned to a commit and a SHA-256, so the weights that were compared
// with Cohere's reference (scripts/stt-compare.ts) are the weights that run. The export has no tokenizer; that one
// file is Cohere's own.
//
// Left out of the export's files: the fp16 encoder and decoder.bin (WebGPU's), and align.onnx (word timestamps,
// which a transcription for typing does not need).

import { createHash } from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';

export interface ModelFile {
	name: string;
	size: number;
	sha256: string;
	/** where it comes from, when not from MODEL's own repository */
	repo?: string;
	commit?: string;
}

export const MODEL = {
	/** what the weights are: Apache-2.0, by Cohere */
	name: 'CohereLabs/cohere-transcribe-2.0-nano',
	/** the ONNX export of them, on Hugging Face */
	repo: 'rjwittams/cohere-transcribe-2-nano-onnx-q4',
	commit: '9cc0018099d977756fb517f2f03c118a7661b661',
	files: [
		{
			name: 'encoder.onnx',
			size: 863923,
			sha256: '54c4b2730e5ab9d4aa07fe8fe5f2c12d6119be672cfe2fab8a3dab5e4caff162'
		},
		{
			name: 'encoder.onnx.data',
			size: 237529088,
			sha256: 'e16816f27c11cfb0eb1f18ea5b74cf679a46cbea73710607368637e0b7ef63ff'
		},
		{
			name: 'decoder.onnx',
			size: 36711,
			sha256: 'f08f34ae80458cd74e5a5eae16947b8eeb0f3a569c5df50ce80955e72d35748e'
		},
		{
			name: 'decoder.onnx.data',
			size: 54906880,
			sha256: '2de24f541f534126dbda64d8d4eb2aa6dac2bcd8f210143736a7383e36d5405e'
		},
		{
			name: 'tokenizer.json',
			size: 1816684,
			sha256: 'e1d0e811976d86979b8d4320d26b52c626b45588b1d9bb39846613bdb054fee5',
			repo: 'CohereLabs/cohere-transcribe-2.0-nano',
			commit: '6ae4cfe3a74eb329fc34d991e52fc027d0210ff7'
		}
	] as ModelFile[]
};

/** The file in the model's folder that says which files' hashes were checked, and what they were then. */
const VERIFIED = '.verified.json';
/** A download in progress: <name>.part-<process>-<random>. A crashed one's is cleared after this long. */
const STALE_PART_MS = 60 * 60 * 1000;
/** A download that gets no bytes for this long is given up, and tried again. */
const STALL_MS = 60 * 1000;
/** A file is tried this many times, with a pause that grows by this much each time. */
const ATTEMPTS = 3;
const RETRY_PAUSE_MS = 2000;

interface Verified {
	sha256: string;
	size: number;
	/** the file's modification time when its hash was checked: a file changed since is checked again */
	mtimeMs: number;
}

const megabytes = (bytes: number) => `${(bytes / 1e6).toFixed(bytes < 1e7 ? 1 : 0)} MB`;

/** Where a file is downloaded from: Hugging Face, at the pinned commit. */
const onHuggingFace = (file: ModelFile) =>
	`https://huggingface.co/${file.repo ?? MODEL.repo}/resolve/${file.commit ?? MODEL.commit}/${file.name}`;

async function sha256Of(file: string, signal?: AbortSignal): Promise<string> {
	const hash = createHash('sha256');
	for await (const chunk of fs.createReadStream(file)) {
		signal?.throwIfAborted();
		hash.update(chunk);
	}
	return hash.digest('hex');
}

function readVerified(dir: string): Record<string, Verified> {
	try {
		return JSON.parse(fs.readFileSync(path.join(dir, VERIFIED), 'utf8'));
	} catch {
		return {};
	}
}

/**
 * Written to a temporary name and renamed, like the model's files: a crash never leaves half a list. A folder that
 * cannot be written (a read-only mount with the model in it) just goes without: its files are hashed at every start.
 */
function writeVerified(dir: string, verified: Record<string, Verified>): void {
	const temporary = path.join(dir, `${VERIFIED}.part-${process.pid}`);
	try {
		fs.writeFileSync(temporary, `${JSON.stringify(verified, null, '\t')}\n`);
		fs.renameSync(temporary, path.join(dir, VERIFIED));
	} catch {
		fs.rmSync(temporary, { force: true });
	}
}

/**
 * Downloads a file to a temporary name, hashing it on the way, and returns that name once it is on the disk.
 * Throws on a wrong file, and when `signal` aborts (the server is stopping), and leaves nothing behind then.
 */
async function download(file: ModelFile, url: string, dir: string, signal?: AbortSignal): Promise<string> {
	signal?.throwIfAborted();
	const temporary = path.join(dir, `${file.name}.part-${process.pid}-${Math.random().toString(36).slice(2, 10)}`);
	const stalled = new AbortController();
	let timer = setTimeout(() => stalled.abort(), STALL_MS);
	const out = await fs.promises.open(temporary, 'w');
	try {
		// Ended by either: no data for too long, or the server's stop. A process that is told to stop must not
		// stay for the rest of 295 MB, nor leave what it has of them on the disk
		const ended = signal ? AbortSignal.any([stalled.signal, signal]) : stalled.signal;
		const response = await fetch(url, { signal: ended, redirect: 'follow' });
		if (!response.ok || !response.body) throw new Error(`HTTP ${response.status}`);
		const hash = createHash('sha256');
		let size = 0;
		for await (const chunk of response.body) {
			signal?.throwIfAborted();
			clearTimeout(timer);
			timer = setTimeout(() => stalled.abort(), STALL_MS);
			size += chunk.length;
			if (size > file.size) throw new Error(`longer than its ${file.size} bytes`);
			hash.update(chunk);
			await out.appendFile(chunk);
		}
		if (size !== file.size) throw new Error(`${size} bytes, not ${file.size}`);
		const sha256 = hash.digest('hex');
		if (sha256 !== file.sha256) throw new Error(`SHA-256 ${sha256}, not ${file.sha256}`);
		// on the disk before it gets its name: a power cut must not leave the name on a file without its bytes
		await out.sync();
		await out.close();
		return temporary;
	} catch (error) {
		await out.close().catch(() => {});
		fs.rmSync(temporary, { force: true });
		if (signal?.aborted) throw new Error('stopped');
		throw stalled.signal.aborted ? new Error(`no data for ${STALL_MS / 1000} s`) : error;
	} finally {
		clearTimeout(timer);
	}
}

/** A wait that the server's stop ends at once. */
function pause(ms: number, signal?: AbortSignal): Promise<void> {
	return new Promise((resolve) => {
		const over = (): void => {
			clearTimeout(timer);
			signal?.removeEventListener('abort', over);
			resolve();
		};
		const timer = setTimeout(over, ms);
		signal?.addEventListener('abort', over, { once: true });
	});
}

async function ensureFile(
	file: ModelFile,
	url: string,
	dir: string,
	verified: Record<string, Verified>,
	log: (msg: string) => void,
	pauseMs: number,
	signal?: AbortSignal
): Promise<void> {
	signal?.throwIfAborted();
	const target = path.join(dir, file.name);
	const stat = fs.statSync(target, { throwIfNoEntry: false });
	if (stat?.size === file.size) {
		// The cheap check: the list says this very file, unchanged since, had the right hash.
		const known = verified[file.name];
		if (known?.sha256 === file.sha256 && known.size === stat.size && known.mtimeMs === stat.mtimeMs) return;
		// The right size but not on the list (copied in by hand, or the list was lost): hash it once.
		log(`${file.name}: checking`);
		if ((await sha256Of(target, signal)) === file.sha256) {
			verified[file.name] = { sha256: file.sha256, size: stat.size, mtimeMs: stat.mtimeMs };
			writeVerified(dir, verified);
			return;
		}
		log(`${file.name}: not the pinned file, downloading it again`);
	}

	for (let attempt = 1; ; attempt++) {
		try {
			log(`${file.name}: downloading ${megabytes(file.size)}`);
			const temporary = await download(file, url, dir, signal);
			fs.renameSync(temporary, target);
			break;
		} catch (error) {
			// Stopped: not a download that failed, and not one to try again
			if (signal?.aborted) throw error;
			const why = error instanceof Error ? error.message : String(error);
			if (attempt === ATTEMPTS) throw new Error(`${file.name}: download failed (${why})`);
			log(`${file.name}: download failed (${why}), trying again`);
			await pause(attempt * pauseMs, signal);
		}
	}
	const now = fs.statSync(target);
	verified[file.name] = { sha256: file.sha256, size: now.size, mtimeMs: now.mtimeMs };
	writeVerified(dir, verified);
}

/**
 * ensureModel() for any files from any address: what it does, apart from which model. The tests call it with a
 * server of their own, and without the pauses between attempts.
 */
export async function ensureFiles(
	dir: string,
	files: ModelFile[],
	urlOf: (file: ModelFile) => string,
	log: (msg: string) => void = () => {},
	pauseMs = RETRY_PAUSE_MS,
	signal?: AbortSignal
): Promise<void> {
	signal?.throwIfAborted();
	fs.mkdirSync(dir, { recursive: true });
	// what a crashed download left behind (another process's download in progress is younger)
	for (const name of fs.readdirSync(dir)) {
		if (!/\.part-[\w-]+$/.test(name)) continue;
		const stat = fs.statSync(path.join(dir, name), { throwIfNoEntry: false });
		if (stat && Date.now() - stat.mtimeMs > STALE_PART_MS) fs.rmSync(path.join(dir, name), { force: true });
	}
	const verified = readVerified(dir);
	for (const file of files) await ensureFile(file, urlOf(file), dir, verified, log, pauseMs, signal);
}

/** One run at a time per folder, in this process: a second call waits for the first and then finds the files. */
const running = new Map<string, Promise<void>>();

/**
 * Makes `dir` hold the model: every file of MODEL, with the pinned size and SHA-256. Call it at every start. The
 * first downloads 295 MB from Hugging Face; later ones only look at each file's size and at the list written when
 * its hash was checked, so a restart does not read half a gigabyte. A file that is missing, short, changed or not on
 * the list is hashed or downloaded again. A download is written under a temporary name and renamed once its hash is
 * right, so a crash leaves nothing that could be taken for a model file, and two processes starting together each
 * end with whole files. Throws when a file cannot be had; the folder then still holds the files that could.
 *
 * `signal` is the server's stop: when it aborts, a download under way is broken off, what it had of the file is
 * removed, and this throws.
 */
export function ensureModel(dir: string, log: (msg: string) => void = () => {}, signal?: AbortSignal): Promise<void> {
	const folder = path.resolve(dir);
	const previous = running.get(folder) ?? Promise.resolve();
	const run = previous
		.catch(() => {})
		.then(() => ensureFiles(folder, MODEL.files, onHuggingFace, log, RETRY_PAUSE_MS, signal));
	running.set(folder, run);
	return run.finally(() => {
		if (running.get(folder) === run) running.delete(folder);
	});
}
