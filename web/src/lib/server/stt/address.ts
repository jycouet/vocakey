// A client's address, as the service counts its requests by. The server is reached over IPv4 only, so an address is
// taken as it is given: the one the proxy added (web/Dockerfile), or the connection's own.

/**
 * A request's client address. `get` is SvelteKit's getClientAddress: the connection's own address, or behind a proxy
 * the one in the header ADDRESS_HEADER names (adapter-bun, which takes the XFF_DEPTH-th from the end of
 * X-Forwarded-For). It throws when that header is missing: the address is then null, and all such requests are
 * counted together, as 'unknown' (`key`).
 */
export function clientAddress(get: () => string): { address: string | null; key: string } {
	let address: string | null = null;
	try {
		const given: unknown = get();
		if (typeof given === 'string' && given.trim() !== '') address = given.trim();
	} catch {
		// no address
	}
	return { address, key: address ?? 'unknown' };
}
