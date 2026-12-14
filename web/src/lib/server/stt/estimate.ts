// When would a recording be done? The answer decides whether it is taken at all (service.ts): a client gives up
// waiting after a fixed time, so a recording that would not make it is refused at once.
//
// The work a recording takes is its length times the cost of one second of audio, which is measured: a moving average
// over the transcriptions that finished, starting from a seed until the first has. A recording shorter than
// MIN_AUDIO_S counts as that long, since a transcription has a fixed part too.
//
// The measurements are whatever strangers' recordings took, and the estimate decides who is let in, so it must not
// be theirs to steer, nor able to shut the service by itself:
//
// - A recording shorter than MIN_AUDIO_S is not a measurement. What it took is the fixed part, not what a second of
//   audio costs; under a tenth of a second the model is not even run (transcriber.ts). Counted, 25 such clips took
//   the estimate from 0.3 to 0.001, and with it the reason to refuse anything.
// - One measurement moves the estimate by a step of limited size (STEP): it counts as twice the estimate at most,
//   and as half of it at least. One transcription that was slow for a reason of its own (a busy host, a run on
//   noise) is no ground to refuse the long recordings that follow.
// - The estimate goes back towards the seed while nothing is measured, half the way every HALF_LIFE_S. An estimate
//   that has gone up refuses the recordings that would correct it, and one that refuses them all would otherwise
//   stay for good: an idle server answering 503. The seed is the operator's figure for this server, and one that
//   lets recordings in (config.ts).

/** A recording never counts as shorter than this, in seconds of audio; one that is shorter is not measured. */
export const MIN_AUDIO_S = 1;
/** The weight of the newest measurement in the moving average. */
const ALPHA = 0.2;
/** A measurement counts as this many times the estimate at most, and as the estimate divided by it at least. */
const STEP = 2;
/** With no new measurement, the estimate is half the way back at the seed after this many seconds. */
export const HALF_LIFE_S = 60;

export class CostEstimator {
	readonly #seed: number;
	readonly #now: () => number;
	/** The estimate as it was at the last measurement, and when that was (ms). */
	#cost: number;
	#measured: number;
	/** How many transcriptions the cost has been measured on. */
	samples = 0;

	/** `now` is the clock, in ms: performance.now, unless a test brings its own. */
	constructor(seed: number, now: () => number = () => performance.now()) {
		this.#seed = seed;
		this.#now = now;
		this.#cost = seed;
		this.#measured = now();
	}

	/** Seconds of work for one second of audio, as estimated now. */
	get cost(): number {
		const idle = Math.max(0, this.#now() - this.#measured) / 1000;
		return this.#seed + (this.#cost - this.#seed) * 0.5 ** (idle / HALF_LIFE_S);
	}

	/** Seconds of work a recording of this length is expected to take. */
	work(audioSeconds: number): number {
		return Math.max(audioSeconds, MIN_AUDIO_S) * this.cost;
	}

	/** A transcription finished: this much audio took this long. */
	observe(audioSeconds: number, workSeconds: number): void {
		if (!(workSeconds >= 0) || !Number.isFinite(workSeconds)) return;
		if (!(audioSeconds >= MIN_AUDIO_S)) return;
		const cost = this.cost;
		const sample = Math.min(cost * STEP, Math.max(cost / STEP, workSeconds / audioSeconds));
		this.#cost = cost + ALPHA * (sample - cost);
		this.#measured = this.#now();
		this.samples++;
	}
}

/**
 * How many seconds from now a new job would be done, with this many transcriptions at a time.
 *
 * running: for each transcription under way, the seconds of work it still has (0 for one that has overrun its
 * estimate). waiting: the work of each job ahead in the queue, in the order they will start. work: the new job's own.
 * Each waiting job takes the slot that frees first, as the queue hands them out.
 */
export function finishIn(slots: number, running: number[], waiting: number[], work: number): number {
	const free = new Array<number>(Math.max(1, slots)).fill(0);
	// More running than slots cannot happen; if it ever does, the extra ones only make the answer later
	running.forEach((left, i) => {
		const at = i < free.length ? i : free.indexOf(Math.min(...free));
		free[at] += Math.max(0, left);
	});
	const next = (): number => free.indexOf(Math.min(...free));
	for (const w of waiting) free[next()] += w;
	return free[next()] + work;
}
