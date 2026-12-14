<!--
	The promo video's set: scripts/promo-video.mjs films it, frame by frame, into static/media/vocakey-promo.mp4
	(1920 × 1080, 30 fps, 30 s). It tells the home page's story with the home page's own parts: the 3D device playing
	the real firmware's screens, large on the right; the chat card; the story's headlines in the display face, large on
	the left. Then an end card in the share image's composition (routes/og/): the device at rest on Ready, the price
	sticker and the address. What it says and when is in #lib/promo.ts and copy.ts (copy.text.promo).

	Every frame is a function of its number. The story's stage and its screen (StageOptions.manual, advance()) and the
	chat card (manual, advance()) are stepped exactly one frame at a time; the page's CSS and Svelte animations are held
	on the film's clock (createAnimationClock); the rest is computed from t. So every run films the same frames, however
	slowly they render.

	With ?video it waits for scripts/promo-video.mjs to ask for each frame (window.__promo). Without, it plays in the
	browser in real time, the same frames as will be filmed (a slow machine skips pictures, never steps): ?t=S opens it
	paused at S seconds; a click or the space bar plays and pauses; R starts again. Two things can still differ there:
	with the system's reduced motion on, the price sticker fades in instead of landing (PriceBadge.svelte; the script
	films with it off), and in a window shorter than 600 px or narrower than landscape the chat card follows its
	smaller layouts (ComputerCard.svelte's media queries go by the window, not the artboard).

	Laid out for 1920 × 1080 only (a smaller window shows it scaled down). Not for visitors: nothing links to it.
-->
<script lang="ts">
	import { flushSync, onMount } from 'svelte';
	import { copy } from '#lib/copy.ts';
	import {
		BEATS,
		DIP_IN,
		DIP_OUT,
		END_AT,
		FPS,
		FRAMES,
		STAGGER,
		STICKER_AT,
		beatEnd,
		chapterAt,
		createAnimationClock,
		fadeAt,
		timingProblems,
		wordsAt,
		type Beat,
		type BeatId
	} from '#lib/promo.ts';
	import { loadManifest } from '#lib/screen/frames.ts';
	import { createScreenPlayer } from '#lib/screen/player.ts';
	import type { ScreenPlayer } from '#lib/screen/types.ts';
	import { SITE } from '#lib/site.ts';
	import { CASE } from '#lib/stage/device.ts';
	import type { Framing } from '#lib/stage/framing.ts';
	import { POSES } from '#lib/stage/poses.ts';
	import { createStage, type StageHandle, type Sway } from '#lib/stage/stage.ts';
	import { CHAPTERS } from '#lib/story.ts';
	import ComputerCard from '#lib/components/ComputerCard.svelte';
	import Headline from '#lib/components/Headline.svelte';
	import PriceBadge, { ON_DEVICE } from '#lib/components/PriceBadge.svelte';

	const W = 1920;
	const H = 1080;

	/**
	 * The film's own composition, fuller than the home page's: at this size the home page's layout rule keeps to its
	 * story box, 1560 px wide, and leaves wide margins. The words start at MARGIN; the device is larger and further
	 * right, where the stages are told to put it (StageOptions.framing): its centre, and its height at its usual size
	 * (a chapter's pose scales it, poses.ts). The Bluetooth chapter moves it left of there to make room for the laptop
	 * (pair.ts).
	 */
	const MARGIN = 112;
	const DEVICE = { x: 1400, y: 540, height: 700 };
	const FRAMING: Framing = {
		landscape: true,
		cx: DEVICE.x / W,
		cy: DEVICE.y / H,
		height: DEVICE.height / H,
		maxWidth: 1
	};
	/** The words' column: from the margin to GAP short of the device at its widest (its largest pose, face on). */
	const GAP = 64;
	const COLUMN = (() => {
		const widest = DEVICE.height * (CASE.w / CASE.h) * Math.max(...Object.values(POSES).map((p) => p.s));
		return { left: MARGIN, width: Math.round(DEVICE.x - widest / 2 - GAP - MARGIN) };
	})();
	/** The price sticker on the case's corner in the hero pose, as on the home page and the share image. */
	const STICKER = {
		x: Math.round(DEVICE.x + ON_DEVICE.x * DEVICE.height),
		y: Math.round(DEVICE.y + ON_DEVICE.y * DEVICE.height),
		size: 2 * Math.round((ON_DEVICE.size * DEVICE.height) / 2)
	};

	/** A headline's largest size, px; a longer one is set smaller, to fit the column (fitHeadlines). */
	const HEADLINE_MAX = 212;
	/** A beat with words alone is centred on the device; one with the chat card under it sits this far down. */
	const TOP_WITH_CARD = 168;
	/**
	 * The chat card (ComputerCard.svelte) at its home page width (px) and at this scale, so its type reads in a video:
	 * under the words, at the bottom.
	 */
	const CARD_WIDTH = 420;
	const CARD_SCALE = 1.85;
	const CARD_BOTTOM = 72;
	/** The site's address, for the last beat. */
	const ADDRESS = new URL(SITE).host;

	/**
	 * The end card's sway, as the share video's (routes/og/): a slow turn either way, the tilt and roll going with it,
	 * and a float at twice the rate. All 0 at its start, so the device comes in at the hero pose.
	 */
	const SWAY = { ry: 10, rx: 2, rz: 1.5, y: 0.8, loop: 6 } as const;
	function swayAt(t: number, out: Sway): void {
		const a = (2 * Math.PI * Math.max(0, t)) / SWAY.loop;
		out.ry = SWAY.ry * Math.sin(a);
		out.rx = SWAY.rx * Math.sin(a);
		out.rz = SWAY.rz * Math.sin(a);
		out.y = SWAY.y * Math.sin(2 * a);
	}

	/** What ?video puts on window for scripts/promo-video.mjs. */
	interface PromoHook {
		fps: number;
		/** How many frames the film has. */
		frames: number;
		/**
		 * Moves the film on to frame i (never back: a new pass loads the page again) and draws it. Once it has resolved,
		 * the next picture the browser paints is that frame, and stays so until the next call: nothing on the page
		 * moves by itself meanwhile.
		 */
		frame(i: number): Promise<void>;
	}
	type PromoWindow = Window & { __promo?: PromoHook; __promoError?: string };

	/** The frame on show, and its time, s. */
	let frame = $state(0);
	const t = $derived(frame / FPS);
	let ready = $state(false);
	let failed = $state('');
	/** Preview only: playing in real time, and the artboard's scale to fit the window. */
	let playing = $state(false);
	let video = $state(true);
	let fit = $state(1);
	/** Each beat's headline size, px, once the faces have loaded and the headlines have been measured. */
	let sizes = $state<Partial<Record<BeatId, number>>>({});

	// Outside objects, kept raw
	let playerA = $state.raw<ScreenPlayer>();
	let card = $state.raw<ReturnType<typeof ComputerCard>>();
	let artboard: HTMLDivElement;
	let hostA: HTMLDivElement;
	let hostB: HTMLDivElement;

	/** The story's chapter now: the stage and the card read it. */
	let chapter = chapterAt(0);
	const sway: Sway = { rx: 0, ry: 0, rz: 0, y: 0 };

	/** The story's stage dips to the paper before the end card, whose stage comes up out of it. */
	const storyShown = $derived(1 - fadeAt(t, END_AT - DIP_OUT, DIP_OUT));
	const endShown = $derived(fadeAt(t, END_AT, DIP_IN));

	/** A story beat whose chapter has the chat card (story.ts): its words sit higher, over the card. */
	const withCard = (b: Beat): boolean => !!b.chapter && !!CHAPTERS.find((c) => c.id === b.chapter)?.computer;

	/** Every face and weight the film uses, for its words, loaded before the first frame. */
	async function loadFonts(): Promise<void> {
		const words = [
			...Object.values(copy.text.promo).flatMap((w) => [w.headline, w.body]),
			...Object.values(copy.text.chat),
			ADDRESS,
			'VocaKey $30'
		].join(' ');
		await Promise.all([
			document.fonts.load('400 100px "Instrument Serif"', words),
			document.fonts.load('italic 400 100px "Instrument Serif"', words),
			document.fonts.load('400 40px "Inter Variable"', words),
			document.fonts.load('600 40px "Inter Variable"', words),
			document.fonts.load('450 20px "Geist Mono Variable"', words)
		]);
		await document.fonts.ready;
	}

	/** Sets each headline as large as fits the column, up to HEADLINE_MAX. */
	function fitHeadlines(): void {
		const next: Partial<Record<BeatId, number>> = {};
		for (const el of artboard.querySelectorAll<HTMLElement>('[data-beat]')) {
			const head = el.querySelector<HTMLElement>('.head');
			if (!head) continue;
			const size = parseFloat(getComputedStyle(head).fontSize);
			// In the artboard's own pixels, whatever scale a preview shows it at, so that a preview's sizes are the film's:
			// the column's width as laid out, and the lines' widths as drawn, taken back from the artboard's scale
			const scale = artboard.getBoundingClientRect().width / W;
			const room = head.offsetWidth;
			let widest = 0;
			for (const line of head.querySelectorAll('.line')) {
				const range = document.createRange();
				range.selectNodeContents(line);
				widest = Math.max(widest, range.getBoundingClientRect().width / scale);
			}
			// A little to spare for the italic's overhang
			if (widest > 0) next[el.dataset.beat as BeatId] = Math.min(HEADLINE_MAX, Math.floor((size * room * 0.97) / widest));
		}
		sizes = next;
	}

	onMount(() => {
		const params = new URLSearchParams(location.search);
		video = params.has('video');
		const a = createScreenPlayer({ reducedMotion: false });
		// The end card's screen rests on Ready, as the share image's does
		const b = createScreenPlayer({ reducedMotion: true });
		playerA = a;
		const clock = createAnimationClock();
		let stageA: StageHandle | null = null;
		let stageB: StageHandle | null = null;
		let gone = false;
		let raf = 0;
		let busy = false;
		/** Preview: performance.now() at the film's frame 0, as the real-time playback counts it. */
		let origin = 0;

		/** The preview's smallest scale: a window too short for the line under the artboard would ask for none, or less. */
		const FIT_MIN = 0.05;
		const resize = (): void => {
			fit = video ? 1 : Math.max(FIT_MIN, Math.min(1, innerWidth / W, (innerHeight - 40) / H));
		};
		resize();
		addEventListener('resize', resize);

		/** Moves the film on to frame `to`, one frame at a time, never back. */
		async function seek(to: number): Promise<void> {
			to = Math.min(FRAMES - 1, Math.max(0, Math.floor(to)));
			if (to < frame) throw new Error(`promo: frame ${to} is behind ${frame}; load the page again to go back`);
			while (frame < to && !gone) {
				frame += 1;
				chapter = chapterAt(frame / FPS);
				stageA!.advance(1 / FPS);
				card?.advance(1 / FPS);
				// Into the markup now (Svelte's transitions start their placeholders as it flushes), then on the clock
				flushSync();
				clock(frame / FPS);
				// A long fast-forward lets the browser breathe now and then
				if (frame % 30 === 0) await new Promise((resolve) => setTimeout(resolve, 0));
			}
		}

		/** Renders the frame on show; a stage that is faded out is not drawn. */
		function draw(): void {
			swayAt(frame / FPS - END_AT, sway);
			if (storyShown > 0) stageA!.draw();
			if (endShown > 0) stageB!.draw();
		}

		async function setup(): Promise<void> {
			// Both are waited for, whatever became of the other (allSettled): one that was built is never left behind
			const built = await Promise.allSettled([
				createStage(hostA, {
					player: a,
					getChapter: () => chapter,
					reducedMotion: false,
					manual: true,
					framing: FRAMING
				}),
				createStage(hostB, { player: b, getChapter: () => 0, reducedMotion: true, manual: true, sway, framing: FRAMING })
			]);
			const [sa, sb] = built.map((r) => (r.status === 'fulfilled' ? r.value : null));
			const broken = built.find((r): r is PromiseRejectedResult => r.status === 'rejected');
			// The page went while they were being built (cleanup found none to destroy), or one could not be built (no
			// WebGL 2) or failed: the other, if it was built, goes too
			if (gone || broken || !sa || !sb) {
				sa?.destroy();
				sb?.destroy();
				if (gone) return;
				throw broken ? broken.reason : new Error('no WebGL 2');
			}
			stageA = sa;
			stageB = sb;
			const [manifest] = await Promise.all([loadManifest(), a.preload(), b.preload(), loadFonts()]);
			if (gone) return;
			const problems = timingProblems((scene) => manifest.scenes[scene as keyof typeof manifest.scenes]?.duration);
			if (problems.length) throw new Error(`the beats in promo.ts need retiming: ${problems.join('; ')}`);
			fitHeadlines();
			// Frame 0. Both stages render once whether they show or not: their shaders compile and their textures upload
			// now, and the end card's screen comes on.
			card?.advance(0);
			flushSync();
			clock(0);
			stageA.draw();
			stageB.draw();
			draw();

			if (video) {
				const hook: PromoHook = {
					fps: FPS,
					frames: FRAMES,
					async frame(i: number) {
						await seek(i);
						draw();
					}
				};
				(window as PromoWindow).__promo = hook;
				ready = true;
				return;
			}

			// ?t=S opens it paused at S seconds, 0 too (and a ?t that is no time, at 0); only without ?t does it play
			const paused = params.has('t');
			const at = Number(params.get('t'));
			if (at > 0) await seek(Math.round(at * FPS));
			// The page went during the seek (a long one takes a while): no loop is started for nobody to stop
			if (gone) return;
			draw();
			ready = true;
			playing = !paused;
			origin = performance.now() - (frame / FPS) * 1000;
			const loop = (now: number): void => {
				raf = requestAnimationFrame(loop);
				if (!playing || busy) return;
				const target = Math.min(FRAMES - 1, Math.floor(((now - origin) / 1000) * FPS));
				if (target <= frame) return;
				busy = true;
				seek(target)
					.then(() => {
						draw();
						if (frame >= FRAMES - 1) playing = false;
					})
					.catch(fail)
					.finally(() => (busy = false));
			};
			raf = requestAnimationFrame(loop);
		}

		function fail(err: unknown): void {
			// The page has gone: what fails after that (a load its players' dispose() cut short) is nothing to report
			if (gone) return;
			failed = err instanceof Error ? err.message : String(err);
			(window as PromoWindow).__promoError = failed;
			console.error('promo:', err);
		}

		const toggle = (): void => {
			if (!ready || video) return;
			if (frame >= FRAMES - 1) {
				restart();
				return;
			}
			playing = !playing;
			// Resume from the frame on show, not from where the clock would have got to
			if (playing) origin = performance.now() - (frame / FPS) * 1000;
		};
		const restart = (): void => location.assign(location.pathname);
		const onKey = (e: KeyboardEvent): void => {
			// Not while it is filmed, and not the browser's own keys: Cmd+R or Ctrl+R reloads the page as it is, with
			// its ?t, and must not also start it again without
			if (video || e.metaKey || e.ctrlKey || e.altKey) return;
			if (e.key === ' ') {
				e.preventDefault();
				toggle();
			} else if (e.key === 'r' || e.key === 'R') restart();
		};
		addEventListener('keydown', onKey);
		addEventListener('click', toggle);

		setup().catch(fail);

		return () => {
			gone = true;
			cancelAnimationFrame(raf);
			removeEventListener('resize', resize);
			removeEventListener('keydown', onKey);
			removeEventListener('click', toggle);
			stageA?.destroy();
			stageB?.destroy();
			a.dispose();
			b.dispose();
			delete (window as PromoWindow).__promo;
		};
	});
</script>

<svelte:head>
	<meta name="robots" content="noindex" />
</svelte:head>

<div class="frame" class:preview={!video}>
	<div class="fit" style:width="{W * fit}px" style:height="{H * fit}px">
		<div
			class="promo"
			bind:this={artboard}
			data-promo
			data-ready={ready || null}
			data-error={failed || null}
			style:scale={fit === 1 ? null : fit}
		>
			<div
				class="stage"
				bind:this={hostA}
				style:opacity={storyShown}
				style:visibility={storyShown > 0 ? null : 'hidden'}
			></div>
			<div
				class="stage"
				bind:this={hostB}
				style:opacity={endShown}
				style:visibility={endShown > 0 ? null : 'hidden'}
			></div>

			<div
				class="price"
				style:left="{STICKER.x}px"
				style:top="{STICKER.y}px"
				style:visibility={endShown > 0 ? null : 'hidden'}
			>
				<PriceBadge show={t >= STICKER_AT} size="{STICKER.size}px" />
			</div>

			<p class="wordmark display" style:left="{COLUMN.left}px">VocaKey</p>

			{#each BEATS as beat, i (beat.id)}
				{@const until = beatEnd(i)}
				{@const head = wordsAt(t, beat.at, until)}
				{@const body = wordsAt(t, beat.at + STAGGER, until)}
				{@const address = wordsAt(t, beat.at + 2 * STAGGER, until)}
				<div
					class="beat"
					class:with-card={withCard(beat)}
					data-beat={beat.id}
					style:left="{COLUMN.left}px"
					style:width="{COLUMN.width}px"
					style:--top="{TOP_WITH_CARD}px"
					style:visibility={head.opacity > 0 || body.opacity > 0 ? null : 'hidden'}
				>
					<div
						class="head"
						style:font-size="{sizes[beat.id] ?? HEADLINE_MAX}px"
						style:opacity={head.opacity}
						style:translate="0 {head.y}px"
					>
						<Headline text={copy.text.promo[beat.id].headline} level={2} />
					</div>
					<p class="body" style:opacity={body.opacity} style:translate="0 {body.y}px">
						{copy.text.promo[beat.id].body}
					</p>
					{#if i === BEATS.length - 1}
						<p class="address" style:opacity={address.opacity} style:translate="0 {address.y}px">{ADDRESS}</p>
					{/if}
				</div>
			{/each}

			<div
				class="card-slot"
				style:left="{COLUMN.left}px"
				style:bottom="{CARD_BOTTOM}px"
				style:width="{CARD_WIDTH}px"
				style:scale={CARD_SCALE}
			>
				{#if playerA}
					<ComputerCard bind:this={card} player={playerA} getChapter={() => chapter} reducedMotion={false} manual />
				{/if}
			</div>
		</div>
	</div>

	{#if !video}
		<p class="controls mono">
			{#if failed}
				{failed}
			{:else if !ready}
				Loading…
			{:else}
				{t.toFixed(2)} s · frame {frame} of {FRAMES} · {playing ? 'click or space: pause' : 'click or space: play'} · R:
				again · ?t=S: open at S s
			{/if}
		</p>
	{/if}
</div>

<style>
	.frame {
		min-height: 100vh;
		display: grid;
		place-items: safe center;
	}
	.frame.preview {
		height: 100vh;
		overflow: hidden;
		align-content: center;
		gap: 8px;
	}

	.promo {
		position: relative;
		width: 1920px;
		height: 1080px;
		overflow: hidden;
		background: var(--paper);
	}
	/* A preview in a smaller window: shrunk to fit (the artboard keeps its size and is scaled down from its corner),
	   in a box the size it takes up once shrunk */
	.fit {
		flex: none;
	}
	.preview .promo {
		transform-origin: 0 0;
	}

	/* The stages fill the artboard, so the stage frames the device by the home page's landscape rule */
	.stage {
		position: absolute;
		inset: 0;
		pointer-events: none;
	}
	.stage :global(canvas) {
		display: block;
		width: 100%;
		height: 100%;
	}

	.price {
		position: absolute;
		translate: -50% -50%;
		display: flex;
	}

	.wordmark {
		position: absolute;
		top: 60px;
		font-size: 76px;
		letter-spacing: var(--display-tracking-small);
		line-height: 1;
	}

	/* Centred on the device; over the chat card, higher up */
	.beat {
		position: absolute;
		top: 50%;
		translate: 0 -50%;
	}
	.beat.with-card {
		top: var(--top);
		translate: none;
	}
	.head :global(.headline) {
		font-size: inherit;
		/* The face's tight leading clips accents and descenders without a little room */
		padding-block: 0.04em;
	}
	/* A headline's lines break where the copy says, never at the column's edge: fitHeadlines sizes them to fit it */
	.head :global(.line) {
		white-space: nowrap;
	}
	.body {
		margin-top: 36px;
		color: var(--ink-2);
		font-size: 54px;
		line-height: 1.2;
		letter-spacing: -0.01em;
		text-wrap: balance;
	}
	/* The address as the site's buttons are drawn (InstallSection.svelte), at a little over twice their size */
	.address {
		display: inline-flex;
		align-items: center;
		height: 120px;
		margin-top: 52px;
		padding: 0 58px;
		border-radius: 999px;
		background: var(--ink);
		color: var(--paper);
		font-size: 50px;
		font-weight: 600;
		letter-spacing: -0.005em;
	}

	/* The chat card, scaled up from its bottom left corner, which stays where the slot puts it. The card places itself
	   for the home page (under the device, centred on it); here it fills the slot instead, growing upward from it. */
	.card-slot {
		position: absolute;
		height: 0;
		transform-origin: 0 100%;
	}
	.card-slot :global(.card) {
		left: 0;
		bottom: 0;
		width: 100%;
		transform: translateY(var(--lift));
	}

	.controls {
		color: var(--ink-3);
		text-align: center;
	}
</style>
