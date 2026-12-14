// GET /v1/whoami: the address this server takes the request to come from, to check after a deploy that it is the
// client's own and not the proxy's (ADDRESS_HEADER and XFF_DEPTH, web/Dockerfile). `address` is what the server was
// given (null when the header it is told to read is missing), `counted_as` the key the transcription API counts that
// client's requests by (#lib/server/stt/address.ts), `forwarded_for` the X-Forwarded-For header as it arrived.
//
// It tells a requester only what its own request carried, so it needs no key. Nothing of it is kept or logged.
import { clientAddress } from '#lib/server/stt/address.ts';
import { methodNotAllowed } from '#lib/server/stt/errors.ts';
import type { RequestHandler } from './$types';

export const prerender = false;

export const GET: RequestHandler = ({ request, getClientAddress }) => {
	const { address, countedAs } = clientAddress(getClientAddress);
	return Response.json(
		{ address, counted_as: countedAs, forwarded_for: request.headers.get('x-forwarded-for') },
		{ headers: { 'cache-control': 'no-store' } }
	);
};

export const fallback: RequestHandler = () => methodNotAllowed('GET');
