// A client's address as the service counts its requests by: an IPv4 address as it is, an IPv6 address by its first
// 64 bits. One IPv6 connection has that whole range to itself, and a device's address within it changes, so counting
// the addresses one by one would count nothing.

/** The key for an address; 'unknown' for one that cannot be read, which then share one count. */
export function addressKey(address: string): string {
	let ip = address.trim().toLowerCase();
	if (ip.startsWith('[')) ip = ip.slice(1, ip.indexOf(']') === -1 ? undefined : ip.indexOf(']'));
	// A zone: fe80::1%eth0
	ip = ip.split('%')[0];
	if (ip === '') return 'unknown';
	if (!ip.includes(':')) return ip;

	// IPv4 written as IPv6: ::ffff:192.0.2.1
	const mapped = ip.match(/^(?:0{0,4}:){0,5}:?ffff:(\d+\.\d+\.\d+\.\d+)$/);
	if (mapped) return mapped[1];

	const [head, tail, ...more] = ip.split('::');
	if (more.length) return 'unknown';
	const left = head === '' ? [] : head.split(':');
	const right = tail === undefined || tail === '' ? [] : tail.split(':');
	// An IPv4 tail stands for two groups
	const tailGroups = right.length && right[right.length - 1].includes('.') ? right.length + 1 : right.length;
	const missing = 8 - left.length - tailGroups;
	if (tail === undefined ? left.length !== 8 : missing < 0) return 'unknown';
	const groups = [...left, ...new Array<string>(Math.max(0, missing)).fill('0'), ...right].slice(0, 4);
	if (groups.some((group) => !/^[0-9a-f]{1,4}$/.test(group))) return 'unknown';
	return `${groups.map((group) => Number.parseInt(group, 16).toString(16)).join(':')}::/64`;
}

/**
 * A request's client address, and the key its requests are counted by. `get` is SvelteKit's getClientAddress: the
 * connection's own address, or behind a proxy the one in the header ADDRESS_HEADER names (adapter-bun, which takes
 * the XFF_DEPTH-th from the end of X-Forwarded-For). It throws when that header is missing: the address is then null,
 * and counted as 'unknown'.
 */
export function clientAddress(get: () => string): { address: string | null; countedAs: string } {
	let address: string | null = null;
	try {
		const given: unknown = get();
		if (typeof given === 'string' && given !== '') address = given;
	} catch {
		// no address
	}
	return { address, countedAs: addressKey(address ?? '') };
}
