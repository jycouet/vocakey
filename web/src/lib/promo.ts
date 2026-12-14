// The promo video's script: what it says when, and where the story's 3D device is meanwhile. The words are in
// copy.ts (copy.text.promo, keyed by beat), the set that plays it is routes/promo/, and scripts/promo-video.mjs films
// that page frame by frame into static/media/vocakey-promo.mp4.
//
// The video is the home page's story told in 30 s: one beat per chapter (story.ts) from the hero to Bluetooth, each
// with the chapter's pose and screen scene, then an end card (the share image's composition: the hero pose at rest
// on Ready, the price sticker) with two beats of its own. Everything on screen is a function of the film's time t, or
// (the 3D stage, the screen, the chat card) a simulation stepped exactly one frame at a time, so every run of the
// capture gives the same frames.

import { CHAPTERS, type ChapterId } from '#lib/story.ts';

/** Frames per second, and the film's length, s. */
export const FPS = 30;
export const LENGTH = 30;
export const FRAMES = Math.round(LENGTH * FPS);

export type BeatId = 'hello' | 'talk' | 'type' | 'send' | 'undo' | 'usb' | 'pair' | 'open' | 'get';

export interface Beat {
	id: BeatId;
	/**
	 * When the beat begins, s: its words come in. In the story (a beat with a chapter) it is also when the 3D story
	 * reaches the chapter and the device's screen starts the chapter's scene, so the next beat must not come before
	 * that scene has played (its length is in src/lib/screen/frames/manifest.json; tools/video/README.md says where
	 * each is cut from). The story's last scene must have played sooner still: by when the story's device starts to
	 * fade, DIP_OUT before the end card. A beat lasts until the next one begins.
	 */
	at: number;
	/** The story chapter of the same id (story.ts), for the beats of the story; none on the end card. */
	chapter?: ChapterId;
}

/**
 * The beats, in order. The story's must follow the chapters in order, one after the other (the 3D story moves on one
 * chapter at a time, as when scrolled); the end card's come after them.
 *
 * Scene lengths, s (manifest.json): talk 3.52, type 3.28, send 3.0, undo 2.12, usb 2.6, pair 4.03. The end card
 * comes 4.4 s after pair: its scene, and then the dip (DIP_OUT), which must not begin on a screen still playing.
 */
export const BEATS: readonly Beat[] = [
	{ id: 'hello', at: 0.3, chapter: 'hello' },
	{ id: 'talk', at: 3.6, chapter: 'talk' },
	{ id: 'type', at: 7.2, chapter: 'type' },
	{ id: 'send', at: 10.6, chapter: 'send' },
	{ id: 'undo', at: 13.7, chapter: 'undo' },
	{ id: 'usb', at: 16.0, chapter: 'usb' },
	{ id: 'pair', at: 18.7, chapter: 'pair' },
	// The end card
	{ id: 'open', at: 23.1 },
	{ id: 'get', at: 26.3 }
];

/** The story's beats, each with its chapter's index in story.ts. */
const STORY = BEATS.flatMap((b) => {
	if (!b.chapter) return [];
	const index = CHAPTERS.findIndex((c) => c.id === b.chapter);
	if (index < 0) throw new Error(`promo: no chapter ${b.chapter} in story.ts`);
	return [{ ...b, index }];
});
for (let i = 1; i < STORY.length; i++) {
	if (STORY[i].index !== STORY[i - 1].index + 1) {
		throw new Error(`promo: ${STORY[i].id} must be the chapter after ${STORY[i - 1].id} (story.ts)`);
	}
}
for (let i = 1; i < BEATS.length; i++) {
	if (BEATS[i].at <= BEATS[i - 1].at) throw new Error(`promo: ${BEATS[i].id} begins before ${BEATS[i - 1].id}`);
	if (BEATS[i].chapter && !BEATS[i - 1].chapter) throw new Error(`promo: ${BEATS[i].id} comes after the end card`);
}

/**
 * When the end card comes: the first beat after the story. The story's stage dips to the paper before it and the end
 * card's stage comes up out of it.
 */
export const END_AT = BEATS.find((b) => !b.chapter)?.at ?? LENGTH;
/** The dip: the story's device fades out over this long before the end card's beat, the end card's in over this. */
export const DIP_OUT = 0.35;
export const DIP_IN = 0.35;
/** After the end card begins, the price sticker lands (PriceBadge's own landing, 0.9 s). */
export const STICKER_AT = END_AT + 0.5;

/**
 * How long the 3D story takes from one chapter to the next, s, centred on the beat. The chapter number passes the half
 * way at the beat's `at` (the player switches scenes at the nearest chapter), and the pose eases within it (poses.ts).
 */
const RAMP = 1.0;

/** The 3D story's chapter number at time t: what the scroll position would be on the home page. */
export function chapterAt(t: number): number {
	let c = STORY[0]?.index ?? 0;
	for (let i = 1; i < STORY.length; i++) c += clamp01((t - STORY[i].at + RAMP / 2) / RAMP);
	return c;
}

/** Words come in over this long, rising this far (px), and go over this long, ending this long before the next beat. */
const ENTER = 0.6;
const RISE = 36;
const EXIT = 0.35;
const EXIT_GAP = 0.05;
/** The line under a headline comes a little after it, as on the home page's hero. */
export const STAGGER = 0.1;

/** How the words of a beat begun at `at` and ended at `until` look at time t: opacity and a lift, px. */
export function wordsAt(t: number, at: number, until: number): { opacity: number; y: number } {
	const enter = easeOut(clamp01((t - at) / ENTER));
	const exit = until >= LENGTH ? 0 : easeInOut(clamp01((t - (until - EXIT_GAP - EXIT)) / EXIT));
	return { opacity: enter * (1 - exit), y: (1 - enter) * RISE - exit * RISE * 0.6 };
}

/** When a beat ends: the next one's start, or the film's end. */
export function beatEnd(index: number): number {
	return BEATS[index + 1]?.at ?? LENGTH;
}

/** 0 → 1 over [from, from + length], eased in and out; for fades. */
export function fadeAt(t: number, from: number, length: number): number {
	return easeInOut(clamp01((t - from) / length));
}

function clamp01(x: number): number {
	return x <= 0 ? 0 : x >= 1 ? 1 : x;
}

/** A CSS cubic-bezier timing function, as a function of progress (0..1). */
function cubicBezier(x1: number, y1: number, x2: number, y2: number): (x: number) => number {
	const bx = (s: number) => 3 * x1 * s * (1 - s) ** 2 + 3 * x2 * s * s * (1 - s) + s ** 3;
	const by = (s: number) => 3 * y1 * s * (1 - s) ** 2 + 3 * y2 * s * s * (1 - s) + s ** 3;
	return (x) => {
		if (x <= 0 || x >= 1) return clamp01(x);
		// x(s) rises monotonically for these curves: halve the interval until it is found
		let lo = 0;
		let hi = 1;
		for (let i = 0; i < 40; i++) {
			const mid = (lo + hi) / 2;
			if (bx(mid) < x) lo = mid;
			else hi = mid;
		}
		return by((lo + hi) / 2);
	};
}

/** The site's own curves (styles/tokens.css: --ease-out, --ease-in-out). */
const easeOut = cubicBezier(0.22, 1, 0.36, 1);
const easeInOut = cubicBezier(0.65, 0, 0.35, 1);

/**
 * Problems with the beats' timing, given each screen scene's length (s, from the frames' manifest): a story beat that
 * ends before its chapter's scene has played, which would cut the scene short. The story's last beat ends, for this,
 * where the story's stage starts to fade (END_AT - DIP_OUT), not at the end card's beat: the end of its scene would
 * otherwise play on a device that is fading out. The first beat's scene is not played (the screen comes on at rest).
 * Checked when the page starts, so a scene cut again longer stops the film early.
 */
export function timingProblems(sceneLength: (scene: string) => number | undefined): string[] {
	const problems: string[] = [];
	for (let i = 1; i < STORY.length; i++) {
		const beat = STORY[i];
		const scene = CHAPTERS[beat.index].screen;
		const length = sceneLength(scene);
		const last = i === STORY.length - 1;
		const room = (last ? END_AT - DIP_OUT : STORY[i + 1].at) - beat.at;
		if (length !== undefined && room < length) {
			problems.push(
				`${beat.id} lasts ${room.toFixed(2)} s${last ? ' until the story fades' : ''} ` +
					`but its screen scene (${scene}) ${length.toFixed(2)} s`
			);
		}
	}
	return problems;
}

/**
 * The page's own animations on the film's clock. The chat card's messages slide in with Svelte transitions, its keys
 * and its caret run CSS transitions and animations, and the price sticker lands with a CSS animation: all of them run
 * on the document's timeline, in real time, however slowly the frames are rendered. Called once per frame, after the
 * frame's changes are in the markup (flushSync), this holds each one at the film's time since the frame it first
 * showed in, so a frame shows them as they are that long after they began on the site.
 *
 * One that has run its course is finished, and its finish handler, if it has one, is called at once rather than at
 * the browser's next animation frame (whenever a slow capture gets to it). Only Svelte's transitions have one, and
 * they depend on it: Svelte starts a transition with a zero-length placeholder (to hold the first keyframe until the
 * next paint) and creates the real animation in the placeholder's handler, and tidies up after the real one in its.
 * Called now, the real animation is created within this call, and the next pass holds it at its start: it begins on
 * the frame its message first shows, in a film filmed frame by frame and in one fast-forwarded alike.
 */
export function createAnimationClock(): (t: number) => void {
	const born = new WeakMap<Animation, number>();
	/** Passes over the animations, at most: a handler that starts another animation calls for one more. */
	const PASSES = 4;
	return (t) => {
		for (let pass = 0; pass < PASSES; pass++) {
			let started = false;
			for (const a of document.getAnimations()) {
				let b = born.get(a);
				if (b === undefined) {
					b = t;
					born.set(a, b);
				}
				const ms = (t - b) * 1000;
				const end = a.effect?.getComputedTiming().endTime;
				if (typeof end === 'number' && Number.isFinite(end) && ms >= end) {
					if (a.playState !== 'finished') a.finish();
					const done = a.onfinish;
					if (done) {
						// Once only: the browser's own finish event, when it comes, finds no handler
						a.onfinish = null;
						done.call(a, new AnimationPlaybackEvent('finish', { currentTime: a.currentTime }));
						started = true;
					}
				} else {
					a.pause();
					a.currentTime = ms;
				}
			}
			if (!started) return;
		}
	};
}
