// The link check (scripts/check-links.mjs) on a small made-up build. The script finds the build, site.ts and
// headings.js from where it is, so each run copies it into a folder laid out as web/ is, with the build in it.
import { afterAll, describe, expect, test } from 'bun:test';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

const WEB = path.resolve(import.meta.dir, '..');
const roots: string[] = [];
afterAll(() => {
	for (const root of roots) fs.rmSync(root, { recursive: true, force: true });
});

function write(file: string, text: string): void {
	fs.mkdirSync(path.dirname(file), { recursive: true });
	fs.writeFileSync(file, text);
}

/**
 * The link check's exit code and output on a build of these pages (by their path in build/prerendered/), with
 * /favicon.ico beside them, and a file next to the build that no link may reach (web/secret.txt).
 */
function checkLinks(pages: Record<string, string>): { code: number; out: string } {
	const root = fs.mkdtempSync(path.join(os.tmpdir(), 'vocakey-links-'));
	roots.push(root);
	const web = path.join(root, 'web');
	for (const file of ['scripts/check-links.mjs', 'src/lib/site.ts', 'src/lib/server/headings.js']) {
		write(path.join(web, file), fs.readFileSync(path.join(WEB, file), 'utf8'));
	}
	write(path.join(web, 'package.json'), JSON.stringify({ type: 'module', imports: { '#lib/*': './src/lib/*' } }));
	fs.symlinkSync(path.join(WEB, 'node_modules'), path.join(web, 'node_modules'));
	write(path.join(web, 'secret.txt'), 'not of the site');
	write(path.join(web, 'build/client/favicon.ico'), '');
	for (const [page, body] of Object.entries(pages)) {
		write(path.join(web, 'build/prerendered', page), `<!doctype html><html><body>${body}</body></html>`);
	}
	const run = Bun.spawnSync([process.execPath, path.join(web, 'scripts/check-links.mjs')], {
		env: { ...process.env, BASE_PATH: '' }
	});
	return { code: run.exitCode, out: `${run.stdout}${run.stderr}` };
}

const a = (href: string): string => `<a href="${href}">x</a>`;

describe('check-links', () => {
	test('passes links that stay on the site and name a file, and links to other sites', () => {
		const { code, out } = checkLinks({
			'index.html': [
				'./docs/hardware/',
				'docs/hardware/#top',
				'/favicon.ico',
				'/f%61vicon.ico',
				'docs/h%61rdware/',
				'https://vocakey.dev/docs/hardware/',
				'https://example.com/'
			]
				.map(a)
				.join(''),
			'docs/hardware/index.html': `<h2 id="top">Top</h2>${a('../../')}${a('../../favicon.ico')}`
		});
		expect(out).toContain('check-links: 9 links on 2 pages resolve (1 to other sites, not fetched)');
		expect(code).toBe(0);
	});

	test('fails a link with no scheme that leaves the site, naming it', () => {
		const refs = ['//evil.com/', '/\\evil.com', '//evil.com/favicon.ico', '//evil.com/docs/hardware/'];
		const { code, out } = checkLinks({ 'index.html': refs.map(a).join(''), 'docs/hardware/index.html': '' });
		expect(code).toBe(1);
		for (const ref of refs) expect(out).toContain(`index.html: ${ref}: leaves the site for evil.com`);
	});

	test('fails a path with an encoded slash, which the server does not serve, and never reaches outside the build', () => {
		const refs = ['%2e%2e%2f%2e%2e%2fsecret.txt', '..%2f..%2fsecret.txt', 'docs%2fhardware/', 'docs%2Fhardware/index.html'];
		const { code, out } = checkLinks({
			'index.html': refs.map(a).join(''),
			'docs/hardware/index.html': a('%2e%2e%2f%2e%2e%2f%2e%2e%2f%2e%2e%2fsecret.txt')
		});
		expect(code).toBe(1);
		for (const ref of refs) expect(out).toContain(`index.html: ${ref}: no such file`);
		expect(out).toContain('docs/hardware/index.html: %2e%2e%2f%2e%2e%2f%2e%2e%2f%2e%2e%2fsecret.txt: no such file');
	});
});
