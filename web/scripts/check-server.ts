// The built server answers as nginx did for the static site: `bun run check:server`, after `bun run build`, with the
// same BASE_PATH.
//
//   bun scripts/check-server.ts [--url http://host:port] [--firmware]
//
// It starts build/ itself, on a free port; with --url it checks a server that already runs, which is how CI checks
// the image it is about to publish, from inside the container.
// Every file of the build is fetched and compared with the file on disk. What it holds the server to:
//
// - Cache-Control: no-cache on the pages, manifest.json, the firmware and every other file, so that each is asked
//   about again; "public, max-age=31536000, immutable" on /_app/immutable/ alone.
// - The .br and .gz copies: every text file of the site has both, each is sent to a client that takes it, as it is on
//   disk, with Vary: Accept-Encoding and an ETag of its own; a client that takes neither gets the file.
// - charset=utf-8 on every text type. No Server and no X-Powered-By header on anything.
// - A page without its closing slash goes to the one with it, by a path alone: no scheme, no host.
// - A page answers 304 to its own ETag, and HEAD without a body. A path that is nothing answers 404.
// - The firmware manifest.json names, when it is in the build: sent whole, no-cache, and compressed when there are
//   copies. With --firmware (the image) every part must be there, with both copies.

import fs from 'node:fs';
import path from 'node:path';
import zlib from 'node:zlib';

const args = process.argv.slice(2);
const flag = (name: string): boolean => args.includes(name);
const option = (name: string): string | undefined => (args.includes(name) ? args[args.indexOf(name) + 1] : undefined);

const WEB = path.resolve(import.meta.dir, '..');
const BUILD = path.join(WEB, 'build');
const BASE = process.env.BASE_PATH ?? '';
const NEED_FIRMWARE = flag('--firmware');

const TEXT = /\.(html|css|js|mjs|json|svg|txt|xml|webmanifest)$/;
const failures: string[] = [];
const fail = (message: string): void => {
	failures.push(message);
};
let responses = 0;

if (!fs.existsSync(path.join(BUILD, 'index.js'))) {
	console.error('check-server: no build/index.js; run bun run build first');
	process.exit(1);
}

/** Every file under a folder, as paths relative to it. */
function walk(dir: string, rel = ''): string[] {
	if (!fs.existsSync(path.join(dir, rel))) return [];
	return fs.readdirSync(path.join(dir, rel), { withFileTypes: true }).flatMap((entry) => {
		const r = path.posix.join(rel, entry.name);
		return entry.isDirectory() ? walk(dir, r) : [r];
	});
}

// --- The server: the one given, or the build started here ---------------------------------------------------------

let origin = option('--url')?.replace(/\/$/, '');
let child: ReturnType<typeof Bun.spawn> | undefined;
if (!origin) {
	child = Bun.spawn(['bun', path.join(BUILD, 'index.js')], {
		env: { ...process.env, PORT: '0', HOST: '127.0.0.1' },
		stdout: 'pipe',
		stderr: 'inherit'
	});
	const reader = (child.stdout as ReadableStream<Uint8Array>).getReader();
	let log = '';
	const deadline = Date.now() + 20_000;
	while (!origin && Date.now() < deadline) {
		const { value, done } = await reader.read();
		if (done) break;
		log += new TextDecoder().decode(value);
		origin = log.match(/Listening on (http:\/\/[^\s/]+)/)?.[1];
	}
	reader.releaseLock();
	if (!origin) {
		console.error(`check-server: the server did not start:\n${log}`);
		child.kill();
		process.exit(1);
	}
}

/** One request, with the answer as it was sent: not unpacked, redirects not followed. */
async function ask(pathname: string, headers: Record<string, string> = {}, init: RequestInit = {}): Promise<Response> {
	const response = await fetch(origin + pathname, {
		redirect: 'manual',
		decompress: false,
		...init,
		headers: { 'accept-encoding': 'identity', ...headers }
	} as RequestInit);
	responses++;
	for (const name of ['server', 'x-powered-by']) {
		if (response.headers.has(name)) fail(`${pathname}: a ${name} header: ${response.headers.get(name)}`);
	}
	return response;
}

const same = (a: Uint8Array, b: Uint8Array): boolean => a.length === b.length && Buffer.compare(a, b) === 0;
const bytesOf = async (response: Response): Promise<Uint8Array> => new Uint8Array(await response.arrayBuffer());

function checkCache(pathname: string, response: Response): void {
	const cache = response.headers.get('cache-control') ?? '';
	if (pathname.startsWith(`${BASE}/_app/immutable/`)) {
		const directives = cache.split(',').map((d) => d.trim().toLowerCase());
		for (const want of ['public', 'max-age=31536000', 'immutable']) {
			if (!directives.includes(want)) fail(`${pathname}: Cache-Control "${cache}" lacks ${want}`);
		}
	} else if (cache !== 'no-cache') fail(`${pathname}: Cache-Control is "${cache}", not no-cache`);
}

/** One file of the site: as it is, and as each of its compressed copies. */
async function checkFile(
	pathname: string,
	file: string,
	options: { text?: boolean; needCopies?: boolean } = {}
): Promise<void> {
	const text = options.text ?? TEXT.test(file);
	const needCopies = options.needCopies ?? text;
	const disk = new Uint8Array(fs.readFileSync(file));
	const plain = await ask(pathname);
	if (plain.status !== 200) return fail(`${pathname}: ${plain.status}`);
	if (plain.headers.has('content-encoding')) fail(`${pathname}: compressed for a client that did not ask for it`);
	if (!same(await bytesOf(plain), disk)) fail(`${pathname}: not the bytes of ${path.relative(WEB, file)}`);
	checkCache(pathname, plain);
	if (!plain.headers.get('etag')) fail(`${pathname}: no ETag`);
	const type = plain.headers.get('content-type') ?? '';
	if (text && !/charset=utf-8/i.test(type)) fail(`${pathname}: Content-Type "${type}" has no charset=utf-8`);

	for (const [suffix, encoding] of [['br', 'br'], ['gz', 'gzip']] as const) {
		const copy = `${file}.${suffix}`;
		if (!fs.existsSync(copy)) {
			if (needCopies) fail(`${pathname}: no .${suffix} copy in the build`);
			continue;
		}
		const packed = await ask(pathname, { 'accept-encoding': encoding });
		if (packed.headers.get('content-encoding') !== encoding) {
			fail(`${pathname}: not sent as ${encoding} to a client that takes it`);
			continue;
		}
		if (!same(await bytesOf(packed), new Uint8Array(fs.readFileSync(copy)))) fail(`${pathname}: not its .${suffix} copy`);
		if (!/accept-encoding/i.test(packed.headers.get('vary') ?? '')) fail(`${pathname}: ${encoding} without Vary: Accept-Encoding`);
		if (packed.headers.get('etag') === plain.headers.get('etag')) fail(`${pathname}: ${encoding} has the plain file's ETag`);
		checkCache(pathname, packed);
		const unpack = suffix === 'br' ? zlib.brotliDecompressSync : zlib.gunzipSync;
		if (!same(new Uint8Array(unpack(fs.readFileSync(copy))), disk)) fail(`${pathname}: its .${suffix} copy is not the file`);
	}
}

try {
	// --- Every file -------------------------------------------------------------------------------------------------
	const copies = /\.(br|gz)$/;
	const pages: string[] = [];
	let files = 0;
	for (const rel of walk(path.join(BUILD, 'prerendered')).filter((f) => !copies.test(f))) {
		const isPage = rel === 'index.html' || rel.endsWith('/index.html');
		const pathname = `${BASE}/${isPage ? rel.slice(0, -'index.html'.length) : rel}`;
		if (isPage) pages.push(pathname);
		await checkFile(pathname, path.join(BUILD, 'prerendered', rel));
		files++;
	}
	let immutable = 0;
	for (const rel of walk(path.join(BUILD, 'client')).filter((f) => !copies.test(f) && !f.startsWith('firmware/'))) {
		await checkFile(`${BASE}/${rel}`, path.join(BUILD, 'client', rel));
		files++;
		if (rel.startsWith('_app/immutable/')) immutable++;
	}
	if (!pages.includes(`${BASE}/`)) fail('no home page in build/prerendered');
	if (immutable === 0) fail('no files under /_app/immutable/');

	// --- Pages ------------------------------------------------------------------------------------------------------
	for (const page of pages) {
		const first = await ask(page);
		const etag = first.headers.get('etag') ?? '';
		const again = await ask(page, { 'if-none-match': etag });
		if (again.status !== 304) fail(`${page}: ${again.status} to its own ETag, not 304`);
		else checkCache(page, again);
		const head = await ask(page, {}, { method: 'HEAD' });
		if (head.status !== 200 || (await head.arrayBuffer()).byteLength !== 0) fail(`${page}: HEAD is not a 200 without a body`);
		checkCache(page, head);

		if (page === `${BASE}/`) continue;
		// /docs/hardware -> /docs/hardware/, and the query stays
		const bare = page.slice(0, -1);
		for (const query of ['', '?a=1']) {
			const moved = await ask(bare + query);
			const location = moved.headers.get('location') ?? '';
			if (![301, 308].includes(moved.status)) {
				fail(`${bare}${query}: ${moved.status}, not a redirect to ${page}`);
				continue;
			}
			if (/^[a-z][a-z0-9+.-]*:|^\/\//i.test(location)) fail(`${bare}: redirects to "${location}", which names a scheme or a host`);
			const target = new URL(location, `http://site${bare}`);
			if (target.host !== 'site' || target.pathname !== page || target.search !== query) {
				fail(`${bare}${query}: redirects to "${location}", not ${page}${query}`);
			}
			checkCache(bare, moved);
		}
	}

	const nothing = await ask(`${BASE}/no-such-page-${Date.now()}/`);
	if (nothing.status !== 404) fail(`a path that is nothing: ${nothing.status}, not 404`);
	if (!/charset=utf-8/i.test(nothing.headers.get('content-type') ?? '')) fail('the 404 page has no charset=utf-8');
	checkCache('the 404 page', nothing);

	// --- The firmware -----------------------------------------------------------------------------------------------
	const manifestFile = path.join(BUILD, 'client', 'manifest.json');
	const manifest = JSON.parse(fs.readFileSync(manifestFile, 'utf8')) as { builds: { parts: { path: string }[] }[] };
	const parts = manifest.builds.flatMap((build) => build.parts.map((part) => part.path));
	const firmwareDir = path.join(BUILD, 'client', 'firmware');
	const others = walk(firmwareDir)
		.filter((f) => !copies.test(f))
		.map((f) => `firmware/${f}`)
		.filter((f) => !parts.includes(f));
	let firmware = 0;
	for (const part of [...parts, ...others]) {
		const file = path.join(BUILD, 'client', part);
		if (!fs.existsSync(file)) {
			if (NEED_FIRMWARE) fail(`${part}: manifest.json names it, and it is not in the build`);
			continue;
		}
		await checkFile(`${BASE}/${part}`, file, { text: false, needCopies: NEED_FIRMWARE });
		const response = await ask(`${BASE}/${part}`);
		const type = response.headers.get('content-type');
		if (type !== 'application/octet-stream') fail(`${part}: Content-Type is ${type}`);
		firmware++;
	}

	if (failures.length) {
		console.error(`check-server: ${failures.length} wrong in ${responses} responses from ${origin}:`);
		for (const failure of failures) console.error(`  ${failure}`);
		process.exitCode = 1;
	} else {
		const firmwareNote = firmware
			? `${firmware} firmware files`
			: 'no firmware in this build (CI adds it; the image is checked with --firmware)';
		console.log(
			`check-server: ${responses} responses from ${origin} are right: ${files} files (${pages.length} pages, ` +
				`${immutable} immutable), ${firmwareNote}`
		);
	}
} finally {
	child?.kill();
}
