// ONNX Runtime, as it is installed here, loads and runs a model: `bun run check:runtime`.
//
//   bun scripts/check-runtime.ts
//
// CI runs it in the image it is about to publish. The image keeps one platform's ONNX Runtime of the five that
// onnxruntime-node comes with (Dockerfile), and everything else that is checked there runs the mock engine, which
// never loads it: without this, an image whose runtime was cut away wrongly, or does not load on its base image,
// would be published, and say so only when the server tried to load the speech model.
//
// It needs no model on the disk. The one it runs is the smallest there is, y = x + x, written out below as the
// protobuf an .onnx file is. It runs it twice: here, and on a worker thread, which is where the engine runs the
// speech model (src/lib/server/stt/engine.ts).

import { isMainThread, parentPort, Worker } from 'node:worker_threads';

// --- An .onnx file by hand: protobuf's fields are a key (number and kind), then a number or a length and bytes ----

const varint = (value: number): number[] => (value < 128 ? [value] : [(value & 127) | 128, ...varint(value >>> 7)]);
const number = (field: number, value: number): number[] => [...varint(field << 3), ...varint(value)];
const bytes = (field: number, payload: number[]): number[] => [
	...varint((field << 3) | 2),
	...varint(payload.length),
	...payload
];
const text = (field: number, value: string): number[] => bytes(field, [...new TextEncoder().encode(value)]);

/** ValueInfoProto: a name, and its type: a tensor (1) of floats (elem_type 1) with one dimension of 2. */
const vector = (name: string): number[] => [
	...text(1, name),
	...bytes(2, bytes(1, [...number(1, 1), ...bytes(2, bytes(1, number(1, 2)))]))
];

/** ModelProto: ir_version 8, opset 13, and a graph of one node: y = Add(x, x). */
const MODEL = Uint8Array.from([
	...number(1, 8),
	...bytes(8, number(2, 13)),
	...bytes(7, [
		...bytes(1, [...text(1, 'x'), ...text(1, 'x'), ...text(2, 'y'), ...text(4, 'Add')]),
		...text(2, 'check'),
		...bytes(11, vector('x')),
		...bytes(12, vector('y'))
	])
]);

/**
 * Loads the runtime and the model, and runs it: the runtime's version. Throws if the runtime does not load (it is
 * loaded here and not at the top, so that this is said in the check's own words), or answers anything but x + x.
 */
async function run(): Promise<string> {
	const ort = await import('onnxruntime-node');
	const session = await ort.InferenceSession.create(MODEL, { executionProviders: ['cpu'], logSeverityLevel: 3 });
	try {
		const { y } = await session.run({ x: new ort.Tensor('float32', Float32Array.of(1.5, -2), [2]) });
		const answer = Array.from(y.data as Float32Array);
		if (answer.length !== 2 || answer[0] !== 3 || answer[1] !== -4) {
			throw new Error(`1.5 + 1.5 and -2 + -2 came out as ${JSON.stringify(answer)}`);
		}
	} finally {
		await session.release();
	}
	return ort.env.versions.common;
}

const reason = (error: unknown): string => (error instanceof Error ? error.message : String(error));

if (!isMainThread) {
	// The second run, on a thread of its own: its outcome goes back as a message
	run().then(
		() => parentPort?.postMessage({ ok: true }),
		(error: unknown) => parentPort?.postMessage({ ok: false, why: reason(error) })
	);
} else {
	const where = `${process.platform}/${process.arch}`;
	try {
		const version = await run();
		await new Promise<void>((resolve, reject) => {
			const worker = new Worker(new URL(import.meta.url));
			worker.on('message', (said: { ok: boolean; why?: string }) => {
				if (said.ok) resolve();
				else reject(new Error(`on a worker thread: ${said.why}`));
				void worker.terminate();
			});
			worker.on('error', (error) => reject(new Error(`on a worker thread: ${reason(error)}`)));
			worker.on('exit', (code) => reject(new Error(`on a worker thread: it ended (${code}) without an answer`)));
		});
		console.log(`check-runtime: ONNX Runtime ${version} runs a model on ${where}, here and on a worker thread`);
	} catch (error) {
		console.error(`check-runtime: ONNX Runtime does not run a model on ${where}: ${reason(error)}`);
		process.exit(1);
	}
}
