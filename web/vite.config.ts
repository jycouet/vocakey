import { createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import adapter from '@sveltejs/adapter-bun';
import { sveltekit } from '@sveltejs/kit/vite';
import { defineConfig, type Plugin } from 'vite';

// The site is served from the root of its domain (https://vocakey.dev/), as is local dev.
// BASE_PATH (/prefix) builds it for a host that serves it under a path instead.
const base = (process.env.BASE_PATH ?? '') as '' | `/${string}`;

// What Bun reads of a request's body before it answers 413 by itself, with no handler asked. The transcription API
// refuses a recording over 4 MiB with an error of its own (src/lib/server/stt/service.ts), so this is only the
// ceiling on what a request can make the server hold. The adapter's default, 512 KiB, is less than one recording.
const MAX_BODY_BYTES = 8 * 1024 * 1024;

// Bun closes a connection on which nothing has moved for this many seconds: an upload that has stalled, or a
// connection kept open after its answer. Its default is 10 s; this is twice what a device waits for anything (60 s,
// STT_TIMEOUT_MS, main/stt_client.c), so that on a slow upload it is the device that gives up, never the server.
// It is not what ends a wait for a transcription. Measured on Bun 1.4.5, on macOS and on the image's Linux, with 4 s
// here (CONNECTION_IDLE_TIMEOUT=4): an upload that stalls is cut off after 4 s, and a request whose upload is in,
// waiting in the queue or being transcribed, is answered after 15 s all the same. That wait ends when the client
// hangs up, or the proxy in front of the server does; the server sets no time on it (src/lib/server/stt/service.ts).
const IDLE_TIMEOUT_S = 120;

// ESP Web Tools' last step after a successful install, the reset that should start the new firmware, leaves this board
// in its ROM bootloader with the screen dark. src/lib/install-reset.ts takes its place: this swaps it into
// esp-web-tools/dist/flash.js for that one call (the error paths keep ESP Web Tools' reset), in the build and in the
// dev server's prebundled copy alike. If ESP Web Tools' code there is not exactly the code replaced, the build stops;
// so does a build that takes in ESP Web Tools without the swap (a new version that moved flash.js), so that the
// replacement is checked against the new code before it ships.
const FLASH_JS = /[\\/]esp-web-tools[\\/]dist[\\/]flash\.js$/;
const INSTALL_RESET = fileURLToPath(new URL('./src/lib/install-reset.ts', import.meta.url));
const SUCCESS_RESET = `    await hardResetDevice(transport, esploader);
    console.log("DISCONNECT");`;

function espWebToolsReset(): Plugin {
	let espWebTools = false;
	let swapped = false;
	return {
		// The dev server's prebundle is kept until its config changes, plugin names included: so the name carries
		// install-reset.ts's own hash, and an edit to it makes a new prebundle
		name: `vocakey-esp-web-tools-reset-${createHash('sha256').update(readFileSync(INSTALL_RESET)).digest('hex').slice(0, 8)}`,
		buildStart() {
			espWebTools = swapped = false;
		},
		transform(code, id) {
			const file = id.split('?')[0];
			if (/[\\/]esp-web-tools[\\/]/.test(file)) espWebTools = true;
			if (!FLASH_JS.test(file)) return null;
			if (code.split(SUCCESS_RESET).length !== 2) {
				throw new Error(`${id}: the successful install's reset is not the one src/lib/install-reset.ts replaces`);
			}
			swapped = true;
			return [
				`import { startNewFirmware } from ${JSON.stringify(INSTALL_RESET)};`,
				code.replace(SUCCESS_RESET, SUCCESS_RESET.replace('hardResetDevice', 'startNewFirmware'))
			].join('\n');
		},
		buildEnd(err) {
			if (!err && espWebTools && !swapped) {
				throw new Error('esp-web-tools was bundled without src/lib/install-reset.ts: dist/flash.js was not found');
			}
		}
	};
}

// The speech engine runs the model in worker threads, and starts each from a file, which it names as
// `new URL('./worker.ts', import.meta.url)` in src/lib/server/stt/engine.ts. From the sources (the dev
// server, the tests, the engine's scripts) Bun runs that as it stands. The built server is bundled, though, and
// there is no worker.ts beside the chunk the engine ends up in. So in the server's build the worker becomes a chunk
// of its own, with what it imports (the model's front end; ONNX Runtime stays a package the image installs), and
// the engine's line names that chunk, by its path from the chunk the line is in. If the engine's line is not the
// one replaced, or the build takes the engine in without the worker, the build stops.
const STT_ENGINE = /[\\/]src[\\/]lib[\\/]server[\\/]stt[\\/]engine\.ts$/;
const STT_WORKER = fileURLToPath(new URL('./src/lib/server/stt/worker.ts', import.meta.url));
const WORKER_URL = /new URL\((['"])\.\/worker\.ts\1,\s*import\.meta\.url\)/g;
/** Stands in for the worker chunk's path until the chunks have their names. */
const WORKER_PATH = '__VOCAKEY_STT_WORKER_PATH__';

function sttWorker(): Plugin {
	/** The worker's chunk, once the engine has been seen; and whether its path was put in. */
	let worker: string | undefined;
	let placed = false;
	return {
		name: 'vocakey-stt-worker',
		apply: 'build',
		buildStart() {
			worker = undefined;
			placed = false;
		},
		transform(code, id) {
			if (!STT_ENGINE.test(id.split('?')[0])) return null;
			if ([...code.matchAll(WORKER_URL)].length !== 1) {
				throw new Error(`${id}: the line that starts the worker is not the one vite.config.ts replaces`);
			}
			worker = this.emitFile({ type: 'chunk', id: STT_WORKER });
			return code.replace(WORKER_URL, `new URL(${JSON.stringify(WORKER_PATH)}, import.meta.url)`);
		},
		renderChunk(code, chunk) {
			if (!worker || !code.includes(WORKER_PATH)) return null;
			const from = path.posix.dirname(chunk.fileName);
			const to = path.posix.relative(from, this.getFileName(worker));
			placed = true;
			return { code: code.replaceAll(WORKER_PATH, to.startsWith('.') ? to : `./${to}`), map: null };
		},
		generateBundle() {
			if (worker && !placed) throw new Error('the speech engine was bundled without its worker\'s path');
		}
	};
}

export default defineConfig({
	plugins: [
		espWebToolsReset(),
		sttWorker(),
		sveltekit({
			compilerOptions: {
				runes: ({ filename }) =>
					filename.split(/[/\\]/).includes('node_modules') ? undefined : true
			},
			// A Bun server (`bun ./build`): the pages, all prerendered, with .br and .gz copies beside them and the
			// assets; and the transcription API (src/routes/v1/), the one thing it does not answer from a file.
			// src/instrumentation.server.ts puts the site's headers and the firmware around it.
			adapter: adapter({
				precompress: true,
				serverOptions: { maxRequestBodySize: MAX_BODY_BYTES, idleTimeout: IDLE_TIMEOUT_S }
			}),
			paths: { base, relative: true },
			// SvelteKit refuses a form posted from another origin, or from none, which is what the API's clients do
			// (a device, curl, an OpenAI client). The check protects forms that act for someone logged in; this site
			// has no login, no cookies and no form actions, so nothing is given up by trusting every origin.
			csrf: { trustedOrigins: ['*'] },
			// The firmware parts that static/manifest.json points at are added by CI (and tools/release.sh) after
			// the build, so the prerenderer must not try to follow them.
			prerender: {
				handleHttpError: ({ path, message }) => {
					if (path.includes('/firmware/')) return;
					throw new Error(message);
				}
			}
		})
	],
	optimizeDeps: {
		rolldownOptions: { plugins: [espWebToolsReset()] }
	},
	build: {
		// three.js is one chunk of ~150 kB gzipped by itself; that is expected, not a warning.
		chunkSizeWarningLimit: 800,
		// The device placeholder's intro picture goes inline into the home page's stylesheet, so that it shows with the
		// first paint (DevicePlaceholder.svelte); every other asset over 4 kB stays a file.
		assetsInlineLimit: (file) => (file.endsWith('/stage/placeholder/intro.webp') ? true : undefined)
	}
});
