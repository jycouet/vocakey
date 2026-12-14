// POST /v1/audio/transcriptions: OpenAI's transcription request (#lib/server/stt/service.ts), with the key every
// VocaKey firmware carries as its Authorization header (#lib/server/stt/key.ts). The header is never logged.
import { clientAddress } from '#lib/server/stt/address.ts';
import { sttService } from '#lib/server/stt/boot.ts';
import { methodNotAllowed, notReady } from '#lib/server/stt/errors.ts';
import type { RequestHandler } from './$types';

export const prerender = false;

export const POST: RequestHandler = async ({ request, getClientAddress }) => {
	const service = sttService();
	if (!service) return notReady().response();
	// What GET /v1/whoami shows as counted_as
	return service.handle(request, clientAddress(getClientAddress).countedAs);
};

export const fallback: RequestHandler = () => methodNotAllowed('POST');
