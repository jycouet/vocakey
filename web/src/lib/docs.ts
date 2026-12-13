// The docs pages: Markdown files in the repository's docs/, rendered at build time (#lib/server/docs.ts) into
// /docs/<slug>/. This order is the sidebar's, the footer's and the previous/next links'. Their names and descriptions
// are in #lib/copy.ts (docs.pages). A docs/*.md that is not listed here stays on GitHub only: links to it from a
// listed one go there.
//
// The Hardware and Security pages are the short ones written for people who use the device (boards.md,
// what-is-saved.md). The developer's references, docs/hardware.md and docs/security.md, are not published: the code
// and the README cite them by those names, and each short page links to its reference on GitHub.

import { resolve } from '$app/paths';

export const DOCS = [
	{ slug: 'getting-started', file: 'getting-started.md' },
	{ slug: 'hardware', file: 'boards.md' },
	{ slug: 'security', file: 'what-is-saved.md' },
	{ slug: 'custom-endpoints', file: 'custom-endpoints.md' }
] as const;

export type DocSlug = (typeof DOCS)[number]['slug'];

export const isDocSlug = (slug: string): slug is DocSlug => DOCS.some((d) => d.slug === slug);

/** A heading in a doc's "On this page" list. */
export interface TocEntry {
	id: string;
	/** As plain text. */
	text: string;
	/** 2 or 3. */
	depth: number;
}

/** A doc, rendered: what its page needs. */
export interface RenderedDoc {
	slug: DocSlug;
	/** The Markdown's first-level heading, as plain text. The page sets it; `html` leaves it out. */
	title: string;
	html: string;
	toc: TocEntry[];
}

/** A doc's page, relative to the page it is rendered on (the site is served from a subfolder). */
export const docHref = (slug: DocSlug): string => resolve(`docs/${slug}/`);
