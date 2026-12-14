// When would a recording be done? The answer decides whether it is taken at all (service.ts): a client gives up
// waiting after a fixed time, so a recording that would not make it is refused at once.
//
// The work a recording takes is its length times the cost of one second of audio, which is measured: a moving average
// over the transcriptions that finished, starting from a seed until the first has. A recording shorter than
// MIN_AUDIO_S counts as that long, since a transcription has a fixed part too.

/** A recording never counts as shorter than this, in seconds of audio. */
export const MIN_AUDIO_S = 1;
/** The weight of the newest measurement in the moving average. */
const ALPHA = 0.2;

export class CostEstimator {
	/** Seconds of work for one second of audio. */
	cost: number;
	/** How many transcriptions the cost has been measured on. */
	samples = 0;

	constructor(seed: number) {
		this.cost = seed;
	}

	/** Seconds of work a recording of this length is expected to take. */
	work(audioSeconds: number): number {
		return Math.max(audioSeconds, MIN_AUDIO_S) * this.cost;
	}

	/** A transcription finished: this much audio took this long. */
	observe(audioSeconds: number, workSeconds: number): void {
		if (!(workSeconds >= 0) || !Number.isFinite(workSeconds)) return;
		const sample = workSeconds / Math.max(audioSeconds, MIN_AUDIO_S);
		this.cost += ALPHA * (sample - this.cost);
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
