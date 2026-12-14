// Films the promo video, static/media/vocakey-promo.mp4 (1920 × 1080, 30 fps, 30 s, H.264 with an AAC track), from
// the site's /promo/ page with ?video: the home page's story told with its own 3D device, screens, chat card and type,
// then an end card with the price sticker and the address. What it says and when is in src/lib/promo.ts and copy.ts
// (copy.text.promo); the page is src/routes/promo/. Open the page without ?video to watch it play in the browser with
// the frames it will be filmed with (?t=S opens it at S seconds; its header says what a preview can show otherwise).
//
// Playwright is not one of the site's dependencies (nothing else needs it), so install it without saving, once:
//
//   cd web && npm i --no-save playwright && npx playwright install chromium
//
// It also needs ffmpeg with libx264 and aac: $FFMPEG, else Homebrew's (/opt/homebrew/bin/ffmpeg), else the one on
// PATH. Then, with the dev server (npm run dev) or a preview server (npm run build && npm run preview) running:
//
//   node scripts/promo-video.mjs [url] [options]
//
//   url            the page (default http://localhost:5173/promo/)
//   --out FILE     where the video goes (default static/media/vocakey-promo.mp4)
//   --music FILE   the soundtrack: cut (or padded with silence) to the film's length and faded out over its last
//                  MUSIC_FADE_OUT seconds. Without it the video has a silent track, which every platform accepts
//   --remux        film nothing: put the soundtrack (--music, or silence) on the video already at --out
//   --still S      only the frame at S seconds, as a PNG at --out (default: vocakey-promo-S.png in the system's temp
//                  folder), to check a change in a minute instead of filming the whole
//   --frames DIR   keep the frames (PNG) in DIR; otherwise they go in a temp folder that is removed at the end
//   --encode-only  film nothing: encode the frames already in --frames DIR (0000.png, 0001.png, ... without a gap),
//                  with the soundtrack as usual. For an encode that failed after the filming, which keeps its frames
//   --jobs N       browsers filming at once, each its own run of frames (default 2)
//
// Headless Chromium has no GPU, so WebGL runs on SwiftShader (software): too slow to film in real time. So the page
// renders each frame only when asked for it (window.__promo.frame(i)): the 3D stages, the screen and the chat card are
// stepped one frame at a time and the page's animations are held on the film's clock, so the frames are the same on
// every run, and the same whichever browser films them (a job starting part way fast-forwards to its first frame).
// The whole film took 2.3 minutes with 2 jobs on an 8-core laptop; SwiftShader already uses several cores, so more
// jobs help less and less.
import { chromium } from 'playwright';
import { execFileSync } from 'node:child_process';
import { existsSync, mkdirSync, mkdtempSync, readdirSync, renameSync, rmSync, statSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { parseArgs } from 'node:util';

const W = 1920;
const H = 1080;
/**
 * The film's frame rate, for --encode-only alone, which opens no page to ask it: FPS in src/lib/promo.ts. A film
 * that is filmed takes the page's own (window.__promo.fps).
 */
const FPS = 30;
/**
 * x264's constant quality: lower is better and larger. The frames are mostly flat paper with small type and fine 3D
 * detail; at 14 the type and the device's glass look as in the frames, and the film stays a few MB.
 */
const CRF = 14;
/** The soundtrack's fade at the end, s, so music that runs on past the film does not stop dead. */
const MUSIC_FADE_OUT = 2.5;
/** SwiftShader is slow and the page loads every screen scene before it is ready: be patient before calling it stuck. */
const READY_TIMEOUT_MS = 120_000;
const SHOT_TIMEOUT_MS = 120_000;

const { values: opts, positionals } = parseArgs({
	allowPositionals: true,
	options: {
		out: { type: 'string' },
		music: { type: 'string' },
		remux: { type: 'boolean', default: false },
		still: { type: 'string' },
		frames: { type: 'string' },
		'encode-only': { type: 'boolean', default: false },
		jobs: { type: 'string', default: '2' }
	}
});

const url = new URL(positionals[0] ?? 'http://localhost:5173/promo/');
url.searchParams.set('video', '');
const ffmpeg =
	process.env.FFMPEG ?? (existsSync('/opt/homebrew/bin/ffmpeg') ? '/opt/homebrew/bin/ffmpeg' : 'ffmpeg');
const music = opts.music ? resolve(opts.music) : undefined;
if (music && !existsSync(music)) fail(`no such file: ${music}`);
if (opts['encode-only'] && !opts.frames) fail('--encode-only wants --frames DIR, the folder of frames to encode');
const jobs = Math.max(1, Math.floor(Number(opts.jobs)) || 1);

function defaultOut() {
	return fileURLToPath(new URL('../static/media/vocakey-promo.mp4', import.meta.url));
}

function fail(message) {
	console.error(`promo-video: ${message}`);
	process.exit(1);
}

/**
 * A browser on SwiftShader, as og-video.mjs and placeholder.mjs use, that paints the page itself (text, the chat card)
 * on the CPU. Painted on the GPU, a large glyph's edges came out a little differently depending on what the browser
 * had painted before (its path caches): a frame reached by fast-forward (--still, a job's first frame) differed from
 * the same frame filmed in order by a few levels on the headline's edges.
 */
function launch() {
	return chromium.launch({
		args: [
			'--use-angle=swiftshader',
			'--enable-unsafe-swiftshader',
			'--ignore-gpu-blocklist',
			'--disable-gpu-rasterization',
			'--force-color-profile=srgb'
		]
	});
}

/** Opens the page in its own browser and waits until it is ready to film. Returns the page and how to close it. */
async function open() {
	const browser = await launch();
	try {
		const page = await browser.newPage({
			viewport: { width: W, height: H },
			deviceScaleFactor: 1,
			// The page's own motion (the price sticker's landing) is what is filmed: never its reduced-motion stand-in
			reducedMotion: 'no-preference'
		});
		// The film needs nothing from other sites. The one thing the page asks of one, the analytics script (app.html),
		// gets an empty answer: it neither counts the capture nor, offline or blocked, fails it with a load error
		await page.route(
			(u) => u.origin !== url.origin,
			(route) => route.fulfill({ status: 200, contentType: 'text/javascript', body: '' })
		);
		const errors = [];
		page.on('pageerror', (e) => errors.push(e.message));
		page.on('console', (m) => {
			if (m.type() === 'error') errors.push(m.text());
		});
		await page.goto(url.href, { waitUntil: 'networkidle' });
		await page
			.waitForSelector('[data-promo][data-ready], [data-promo][data-error]', { timeout: READY_TIMEOUT_MS })
			.catch((err) => {
				throw new Error(`the page never got ready${errors.length ? `: ${errors.join(' | ')}` : ''}`, { cause: err });
			});
		const error = await page.getAttribute('[data-promo]', 'data-error');
		if (error) throw new Error(`the page could not start: ${error}`);
		checkErrors(errors);
		if ((await page.locator('[data-promo] .stage canvas').count()) !== 2) {
			throw new Error('the page has no 3D stages (no WebGL?): it would film without the device');
		}
		const hook = await page.evaluate(() => {
			const h = window.__promo;
			return h ? { fps: h.fps, frames: h.frames } : null;
		});
		if (!hook) throw new Error('the page has no window.__promo (was it opened with ?video?)');
		return { page, hook, errors, close: () => browser.close() };
	} catch (err) {
		await browser.close();
		throw err;
	}
}

/** Stops the film at the first error the page reports (a console error or an uncaught exception). */
function checkErrors(errors) {
	if (errors.length) throw new Error(`the page reported errors:\n${errors.join('\n')}`);
}

/**
 * Moves the page to frame i, waits for the browser to paint it, and photographs the artboard into `path`. A stage
 * whose WebGL context was lost (SwiftShader's process reset) draws nothing: that frame would lack the device.
 */
async function shoot(session, i, path) {
	const lost = await session.page.evaluate(
		(n) =>
			window.__promo
				.frame(n)
				.then(() => new Promise((done) => requestAnimationFrame(() => done())))
				.then(() =>
					[...document.querySelectorAll('[data-promo] .stage canvas')].some((c) =>
						c.getContext('webgl2')?.isContextLost()
					)
				),
		i
	);
	if (lost) throw new Error(`a 3D stage lost its WebGL context at frame ${i}`);
	// animations: 'allow' (the default) leaves the page's animations as it holds them; 'disabled' would end them
	await session.page.locator('[data-promo]').screenshot({ path, timeout: SHOT_TIMEOUT_MS });
	checkErrors(session.errors);
}

/** Films every frame into `dir` as 0000.png, 0001.png, ... with `jobs` browsers; returns how many, and their rate. */
async function film(dir) {
	// One page first, to learn the film's length and fail early if the page cannot start
	const first = await open();
	const { frames: count, fps } = first.hook;
	const share = Math.ceil(count / jobs);
	const runs = Array.from({ length: jobs }, (_, k) => [k * share, Math.min(count, (k + 1) * share)]).filter(
		([a, b]) => a < b
	);
	let done = 0;
	/** One job failed, at its page's start or at a frame: the others stop at their next frame instead of filming on. */
	let failed = false;
	const progress = setInterval(() => process.stdout.write(`\r${done} / ${count} frames`), 2000);
	let results;
	try {
		// Every job is waited for, whatever became of another (allSettled, not all, which would return at the first
		// failure): when this is over no browser is still open, or still writing frames into a folder about to go
		results = await Promise.allSettled(
			runs.map(async ([from, to], k) => {
				let session;
				try {
					session = k === 0 ? first : await open();
					for (let i = from; i < to && !failed; i++) {
						await shoot(session, i, join(dir, `${String(i).padStart(4, '0')}.png`));
						done++;
					}
				} catch (err) {
					failed = true;
					throw err;
				} finally {
					await session?.close();
				}
			})
		);
	} finally {
		clearInterval(progress);
		process.stdout.write('\n');
		if (runs.length === 0) await first.close();
	}
	const broken = results.find((r) => r.status === 'rejected');
	if (broken) throw broken.reason;
	return { count, fps };
}

/**
 * How many frames `dir` holds for --encode-only: 0000.png, 0001.png, ... as a film leaves them, with none missing
 * (ffmpeg would stop at the gap and encode a shorter film without a word).
 */
function framesIn(dir) {
	if (!existsSync(dir)) fail(`--encode-only: no such folder: ${dir}`);
	const names = new Set(readdirSync(dir).filter((name) => /^\d{4,}\.png$/.test(name)));
	if (names.size === 0) fail(`--encode-only: no frames (0000.png, 0001.png, ...) in ${dir}`);
	for (let i = 0; i < names.size; i++) {
		const name = `${String(i).padStart(4, '0')}.png`;
		if (!names.has(name)) {
			fail(`--encode-only: ${dir} has ${names.size} frames but no ${name}: they must run from 0000.png without a gap`);
		}
	}
	return names.size;
}

async function still(at, out) {
	const session = await open();
	try {
		const { frames, fps } = session.hook;
		const i = Math.min(frames - 1, Math.round(at * fps));
		mkdirSync(dirname(out), { recursive: true });
		await shoot(session, i, out);
	} finally {
		await session.close();
	}
}

/** The soundtrack's input and filter: the music cut or padded to `length` s and faded out, or silence. */
function soundtrack(length) {
	if (!music) {
		return { input: ['-f', 'lavfi', '-t', String(length), '-i', 'anullsrc=r=48000:cl=stereo'], filter: [] };
	}
	const fadeFrom = Math.max(0, length - MUSIC_FADE_OUT);
	return {
		input: ['-i', music],
		filter: ['-af', `apad,atrim=0:${length},afade=t=out:st=${fadeFrom}:d=${length - fadeFrom}`]
	};
}

const AUDIO = ['-c:a', 'aac', '-b:a', '192k', '-ar', '48000', '-ac', '2'];

/** Encodes the frames in `dir` to `out`, by way of a file beside it, so that a failed encode leaves `out` as it was. */
function encode(dir, count, fps, out) {
	const length = count / fps;
	const audio = soundtrack(length);
	mkdirSync(dirname(out), { recursive: true });
	const tmp = `${out}.encoding.mp4`;
	try {
		// prettier-ignore
		ffmpegTo(tmp, [
			'-framerate', String(fps), '-i', join(dir, '%04d.png'),
			...audio.input,
			'-map', '0:v', '-map', '1:a',
			// The frames are sRGB PNGs: convert with BT.709's matrix to limited range, and say so in the stream, as
			// og-video.mjs does (setparams: ffmpeg's -color_* options leave them untagged)
			'-vf', 'scale=out_color_matrix=bt709:out_range=tv,format=yuv420p,setparams=range=tv:colorspace=bt709:color_primaries=bt709:color_trc=iec61966-2-1',
			'-c:v', 'libx264', '-preset', 'veryslow', '-crf', String(CRF),
			'-profile:v', 'high', '-level:v', '4.0',
			...audio.filter, ...AUDIO,
			'-t', String(length)
		]);
		renameSync(tmp, out);
	} finally {
		rmSync(tmp, { force: true });
	}
}

/** Runs ffmpeg on `args` (inputs, then the output's options) into `file`, quietly, laid out for streaming. */
function ffmpegTo(file, args) {
	execFileSync(ffmpeg, ['-hide_banner', '-loglevel', 'error', '-y', ...args, '-movflags', '+faststart', file], {
		stdio: 'inherit'
	});
}

/** Puts the soundtrack on the video at `out`, keeping its picture as it is. */
function remux(out) {
	const length = Number(probe(out, 'format=duration'));
	if (!(length > 0)) fail(`could not read the length of ${out}`);
	const audio = soundtrack(length);
	const tmp = `${out}.remux.mp4`;
	try {
		// prettier-ignore
		ffmpegTo(tmp, [
			'-i', out, ...audio.input,
			'-map', '0:v', '-map', '1:a', '-c:v', 'copy',
			...audio.filter, ...AUDIO,
			'-t', String(length)
		]);
		renameSync(tmp, out);
	} finally {
		rmSync(tmp, { force: true });
	}
}

/** Fails now, before minutes of filming, if this ffmpeg cannot encode H.264 and AAC. */
function checkFfmpeg() {
	try {
		// prettier-ignore
		execFileSync(ffmpeg, [
			'-hide_banner', '-loglevel', 'error',
			'-f', 'lavfi', '-i', 'color=s=64x64:d=0.1', '-f', 'lavfi', '-i', 'anullsrc=r=48000:cl=stereo',
			'-t', '0.1', '-c:v', 'libx264', ...AUDIO, '-f', 'null', '-'
		], { stdio: ['ignore', 'ignore', 'pipe'] });
	} catch (err) {
		fail(`${ffmpeg} cannot encode H.264 with AAC (set $FFMPEG to one that can): ${String(err.stderr ?? err.message).trim()}`);
	}
}

/** One value from ffprobe (next to ffmpeg), or '' without it. */
function probe(file, entry, stream) {
	const ffprobe = ffmpeg.replace(/ffmpeg(\.exe)?$/, 'ffprobe$1');
	try {
		// prettier-ignore
		return execFileSync(ffprobe, [
			'-v', 'error', ...(stream ? ['-select_streams', stream] : []),
			'-show_entries', entry, '-of', 'default=nw=1:nk=1', file
		], { encoding: 'utf8' }).trim();
	} catch {
		return '';
	}
}

function report(out) {
	const frames = probe(out, 'stream=nb_frames', 'v:0');
	const duration = Number(probe(out, 'format=duration'));
	const audio = music ? `music from ${music}` : 'a silent track';
	console.log(
		`${out} (${W} × ${H}, ${frames || '?'} frames, ${duration ? duration.toFixed(2) : '?'} s, ${audio}, ` +
			`${(statSync(out).size / 1e6).toFixed(2)} MB)`
	);
}

async function main() {
	if (opts.still !== undefined) {
		const at = Number(opts.still);
		if (!Number.isFinite(at) || at < 0) fail(`--still wants a time in seconds, not "${opts.still}"`);
		const out = resolve(opts.out ?? join(tmpdir(), `vocakey-promo-${opts.still}.png`));
		await still(at, out);
		console.log(out);
	} else if (opts.remux) {
		const out = resolve(opts.out ?? defaultOut());
		if (!existsSync(out)) fail(`--remux: no video at ${out} to put the soundtrack on`);
		remux(out);
		report(out);
	} else {
		checkFfmpeg();
		const out = resolve(opts.out ?? defaultOut());
		const frames = opts.frames ? resolve(opts.frames) : mkdtempSync(join(tmpdir(), 'promo-video-'));
		// A temp folder of frames goes however the run ends: Ctrl-C included, where Playwright closes the browsers and
		// exits without returning here (during the encode, ffmpeg gets the same signal: below)
		let keep = !!opts.frames;
		process.on('exit', () => {
			if (!keep) rmSync(frames, { recursive: true, force: true });
		});
		process.on('SIGINT', () => process.exit(130));
		let count = 0;
		let fps = FPS;
		if (opts['encode-only']) {
			count = framesIn(frames);
		} else {
			mkdirSync(frames, { recursive: true });
			const started = Date.now();
			({ count, fps } = await film(frames));
			console.log(`filmed ${count} frames in ${((Date.now() - started) / 60_000).toFixed(1)} min`);
		}
		try {
			encode(frames, count, fps, out);
		} catch (err) {
			// Ctrl-C: the terminal sends it to ffmpeg as well, which stops with status 255 (or dies of the signal), and
			// this process hears of its own only after ffmpeg has returned. An interrupt, not a failed encode: the temp
			// frames go, as when the filming is interrupted
			if (err.signal === 'SIGINT' || err.status === 255) process.exit(130);
			// Minutes of filming are not thrown away for an encode that can be run again
			keep = true;
			fail(
				`the encode failed, the frames are kept in ${frames} ` +
					`(to encode them again: --frames ${frames} --encode-only): ${err.message}`
			);
		}
		report(out);
	}
}

await main();
