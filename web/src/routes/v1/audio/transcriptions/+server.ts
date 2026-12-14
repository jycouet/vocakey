// POST /v1/audio/transcriptions: OpenAI's transcription request (#lib/server/stt/service.ts), with the key every
// VocaKey firmware carries as its Authorization header (#lib/server/stt/key.ts). The header is never logged.
import { addressKey } from '#lib/server/stt/address.ts';
import { sttService } from '#lib/server/stt/boot.ts';
import { methodNotAllowed, notReady } from '#lib/server/stt/errors.ts';
import type { RequestHandler } from './$types';

export const prerender = false;

export const POST: RequestHandler = async ({ request, getClientAddress }) => {
	const service = sttService();
	if (!service) return notReady().response();
	let address: string;
	try {
		// Behind a proxy this is the header ADDRESS_HEADER names (adapter-bun); it throws when that header is missing
		address = getClientAddress();
	} catch {
		address = '';
	}
	return service.handle(request, addressKey(address));
};

export const fallback: RequestHandler = () => methodNotAllowed('POST');
