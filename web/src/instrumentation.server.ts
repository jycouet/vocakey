// SvelteKit runs this file before anything else of the server, and so before adapter-bun starts it with Bun.serve.
// That is where the front goes around the site (#lib/server/front.ts): the adapter has no hook for the responses it
// gives for built files, so its call to Bun.serve is the one place to add to them.
//
// Only the built server (`bun ./build`): `vite dev` serves the files itself.

import path from 'node:path';
import { building, dev } from '$app/env';
import { resolve } from '$app/paths';
import { front, type ServeOptions } from '#lib/server/front.ts';

if (!dev && !building && typeof Bun !== 'undefined') {
	const serve = Bun.serve;
	// The site's base path, '' at a domain's root: with no request under way, resolve() gives the path from the root
	const base = resolve('/').slice(0, -1);
	// build/index.js is what runs; the files are beside it
	const firmwareDir = path.join(path.dirname(Bun.main), 'client', 'firmware');
	Bun.serve = ((options: ServeOptions) =>
		serve(front(options, { base, firmwareDir }) as Parameters<typeof serve>[0])) as typeof Bun.serve;
}
