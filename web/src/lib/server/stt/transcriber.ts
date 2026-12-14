// One clip through the model: features, the encoder, a greedy decode, text. Everything here runs on the thread that
// calls it and holds it for as long as the model computes (ONNX Runtime's Node binding runs a session where it is
// called), which is why the engine gives each of these a worker of its own (worker.ts) and the server never calls
// this file directly.
//
// The model is the 4-bit ONNX export model.ts pins: an encoder from features to the decoder's cross-attention keys
// and values, and a decoder that takes the tokens so far (first the prompt, then one at a time, with its own keys and
// values handed back in) and returns the next token's logits. The steps around the two graphs are transformers'
// (see features.ts, chunks.ts, tokens.ts): the token with the highest logit, until <|endoftext|> or 512 tokens.

import fs from 'node:fs';
import path from 'node:path';
import * as ort from 'onnxruntime-node';
import { joinTexts, splitAudio } from './chunks.ts';
import { logMel, MELS } from './features.ts';
import { MAX_TOKENS, Vocabulary, type TranscriptMode } from './tokens.ts';
import { SAMPLE_RATE } from './types.ts';

/**
 * The style asked of the model. Its default, "verbatim", writes fillers and repeated words as they were spoken
 * ("uh", "or, or"); "clean" leaves them out, and Cohere's model card recommends it for dictation, which is what a
 * VocaKey does: the text is typed. On twenty recordings from a device the two modes differed on six, each time by
 * such words alone.
 */
export const TRANSCRIPT_MODE: TranscriptMode = 'clean';

/**
 * The shortest clip the model is asked about: a tenth of a second. Nothing shorter holds a word, and the model, which
 * never saw such a clip, writes for it what is not there. For under 80 ms (not one whole frame of the encoder) the
 * reference answers a burst of noise with nothing or "[a]", and the 4-bit export with hundreds of tokens of it. Such
 * a clip is empty text here, without the model. (From 0.1 s to about 0.3 s a burst of noise can still come out as
 * "Okay." or "Thank you.", from the reference as from the export.)
 */
const SHORTEST_CLIP = SAMPLE_RATE / 10;

/** The decoder's own keys and values, a pair per layer: [1, heads, tokens so far, head size]. */
const LAYERS = 4;
const CACHE_HEADS = 4;
const HEAD_SIZE = 128;

export interface TranscriberOptions {
	/** threads one model run may use */
	threads?: number;
	mode?: TranscriptMode;
}

export class Transcriber {
	private constructor(
		private readonly encoder: ort.InferenceSession,
		private readonly decoder: ort.InferenceSession,
		private readonly vocabulary: Vocabulary,
		private readonly mode: TranscriptMode
	) {}

	/** Loads the model from a folder that ensureModel() (model.ts) has filled. About a second and a half. */
	static async load(modelDir: string, options: TranscriberOptions = {}): Promise<Transcriber> {
		const { threads = 1, mode = TRANSCRIPT_MODE } = options;
		const session: ort.InferenceSession.SessionOptions = {
			executionProviders: ['cpu'],
			graphOptimizationLevel: 'all',
			intraOpNumThreads: threads,
			interOpNumThreads: 1,
			executionMode: 'sequential',
			// errors only: the graphs carry warnings about initializers they do not use
			logSeverityLevel: 3,
			// ONNX Runtime would keep the most memory a run ever took (its arena), and a plan of the allocations for
			// every length of clip it has seen. Without them a run's memory goes back when it is done: a slot at rest
			// holds about 0.4 GB and not 0.8 GB, the peak is no higher, and no run is slower (measured on Linux).
			enableCpuMemArena: false,
			enableMemPattern: false,
			// With more than one thread, ONNX Runtime's threads wait for work by spinning, which takes a core from
			// the website between two runs. They sleep instead.
			extra: { session: { intra_op: { allow_spinning: '0' } } }
		};
		const vocabulary = new Vocabulary(fs.readFileSync(path.join(modelDir, 'tokenizer.json'), 'utf8'));
		// From a path, so that ONNX Runtime finds each graph's weights beside it (<name>.data).
		const encoder = await ort.InferenceSession.create(path.join(modelDir, 'encoder.onnx'), session);
		const decoder = await ort.InferenceSession.create(path.join(modelDir, 'decoder.onnx'), session);
		return new Transcriber(encoder, decoder, vocabulary, mode);
	}

	/**
	 * The text of a clip: mono, 16 kHz, samples in [-1, 1]. `language` is one of the model's codes, or null to have
	 * it detected. A clip too short to hold a word (SHORTEST_CLIP) is empty text.
	 *
	 * `stopped` is asked between two runs of the model (every few milliseconds while decoding, a few seconds apart
	 * around the encoder); once it says yes, the clip is given up with an error.
	 */
	async transcribe(pcm: Float32Array, language: string | null, stopped: () => boolean = () => false): Promise<string> {
		if (pcm.length < SHORTEST_CLIP) return '';
		const texts: string[] = [];
		// (a piece of a long clip is never short: the cut leaves more than a tenth of a second after it)
		for (const [start, end] of splitAudio(pcm)) {
			const tokens = await this.decodePiece(pcm.subarray(start, end), language, stopped);
			texts.push(this.vocabulary.decode(tokens));
		}
		return joinTexts(texts, language);
	}

	/** The tokens the model writes for one piece of 35 s or less, without the prompt and the end. */
	private async decodePiece(pcm: Float32Array, language: string | null, stopped: () => boolean): Promise<number[]> {
		const giveUp = () => {
			if (stopped()) throw new Error('stopped');
		};
		giveUp();
		const { data, frames } = logMel(pcm);
		const encoded = await this.encoder.run({ features: new ort.Tensor('float32', data, [1, frames, MELS]) }, [
			'cross_k',
			'cross_v'
		]);

		const empty = () => new ort.Tensor('float32', new Float32Array(0), [1, CACHE_HEADS, 0, HEAD_SIZE]);
		const feeds: Record<string, ort.Tensor> = { cross_k: encoded.cross_k, cross_v: encoded.cross_v };
		for (let layer = 0; layer < LAYERS; layer++) {
			feeds[`past_k_${layer}`] = empty();
			feeds[`past_v_${layer}`] = empty();
		}

		const prompt = this.vocabulary.prompt(language, this.mode);
		const written: number[] = [];
		let input = prompt;
		let past = 0;
		while (prompt.length + written.length < MAX_TOKENS) {
			giveUp();
			const total = past + input.length;
			feeds.input_ids = new ort.Tensor('int64', BigInt64Array.from(input, BigInt), [1, input.length]);
			// what the decoder's attention kernel asks for: the last position, and the length with the new tokens
			feeds.seqlens_k = new ort.Tensor('int32', Int32Array.of(total - 1), [1]);
			feeds.total_seq_len = new ort.Tensor('int32', Int32Array.of(total), []);
			const step = await this.decoder.run(feeds);
			past = total;
			for (let layer = 0; layer < LAYERS; layer++) {
				feeds[`past_k_${layer}`] = step[`present_k_${layer}`];
				feeds[`past_v_${layer}`] = step[`present_v_${layer}`];
			}

			const logits = step.logits.data as Float32Array;
			let best = 0;
			for (let i = 1; i < logits.length; i++) if (logits[i] > logits[best]) best = i;
			if (best === this.vocabulary.endOfText) break;
			written.push(best);
			input = [best];
		}
		return written;
	}

	async close(): Promise<void> {
		await this.encoder.release();
		await this.decoder.release();
	}
}
