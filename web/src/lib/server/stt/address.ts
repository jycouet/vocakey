// A client's address as the service counts its requests by: an IPv4 address as it is, an IPv6 address by its first
// 64 bits. One IPv6 connection has that whole range to itself, and a device's address within it changes, so counting
// the addresses one by one would count nothing.

/** An IPv4 address as the two groups it stands for in an IPv6 address, or undefined if it is none. */
function dotted(text: string): number[] | undefined {
	const parts = text.split('.');
	if (parts.length !== 4 || parts.some((part) => !/^\d{1,3}$/.test(part) || Number(part) > 255)) return undefined;
	const [a, b, c, d] = parts.map(Number);
	return [(a << 8) | b, (c << 8) | d];
}

/** An IPv6 address as its eight groups, or undefined if it cannot be read as one. */
function groupsOf(ip: string): number[] | undefined {
	const sides = ip.split('::');
	if (sides.length > 2) return undefined;
	/** One side of the "::" (or the whole address). Only what ends the address may be an IPv4 address. */
	const read = (side: string, last: boolean): number[] | undefined => {
		const groups: number[] = [];
		const items = side === '' ? [] : side.split(':');
		for (const [i, item] of items.entries()) {
			const tail = last && i === items.length - 1 && item.includes('.') ? dotted(item) : undefined;
			if (tail) groups.push(...tail);
			else if (/^[0-9a-f]{1,4}$/.test(item)) groups.push(Number.parseInt(item, 16));
			else return undefined;
		}
		return groups;
	};
	const head = read(sides[0], sides.length === 1);
	const tail = sides.length === 2 ? read(sides[1], true) : [];
	if (!head || !tail) return undefined;
	// The "::" stands for the groups that are not written; without one, all eight are
	const missing = 8 - head.length - tail.length;
	if (sides.length === 1 ? missing !== 0 : missing < 0) return undefined;
	return [...head, ...new Array<number>(missing).fill(0), ...tail];
}

/** The key for an address; 'unknown' for one that cannot be read, which then share one count. */
export function addressKey(address: string): string {
	let ip = address.trim().toLowerCase();
	if (ip.startsWith('[')) ip = ip.slice(1, ip.indexOf(']') === -1 ? undefined : ip.indexOf(']'));
	// A zone: fe80::1%eth0
	ip = ip.split('%')[0];
	if (ip === '') return 'unknown';
	if (!ip.includes(':')) return ip;

	const groups = groupsOf(ip);
	if (!groups) return 'unknown';
	// IPv4 written as IPv6, ::ffff:192.0.2.1, which is also ::ffff:c000:201: that IPv4 address. Taken by their
	// first 64 bits, every such client would share the one count of "::"
	if (groups.slice(0, 5).every((group) => group === 0) && groups[5] === 0xffff) {
		return [groups[6] >> 8, groups[6] & 0xff, groups[7] >> 8, groups[7] & 0xff].join('.');
	}
	return `${groups
		.slice(0, 4)
		.map((group) => group.toString(16))
		.join(':')}::/64`;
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
