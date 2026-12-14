// GET /v1/health: whether the transcription API takes requests, and how many it is transcribing and has waiting.
// Nothing about anyone.
import { sttService } from '#lib/server/stt/boot.ts';
import { methodNotAllowed } from '#lib/server/stt/errors.ts';
import type { RequestHandler } from './$types';

export const prerender = false;

export const GET: RequestHandler = () =>
	Response.json(sttService()?.health() ?? { ready: false, running: 0, waiting: 0 }, {
		headers: { 'cache-control': 'no-store' }
	});

export const fallback: RequestHandler = () => methodNotAllowed('GET');
