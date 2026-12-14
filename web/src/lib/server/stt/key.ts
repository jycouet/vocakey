// The key a request to the transcription API must carry: `Authorization: Bearer <key>`.
//
// It is not a secret. Every VocaKey firmware carries it, the firmware can be downloaded, and this repository is
// public. It is a speed bump: it turns away a client that is not VocaKey and found the address (a scanner, an app
// someone pointed at it). It is kept here in base64 only, as it is in the firmware, which decodes it when it runs, so
// that the phrase itself is not in plain sight. Write it decoded nowhere: no code, test, comment, document or commit.
//
// VOCAKEY_KEYS, when set, is the list of keys the server takes, in base64 and separated by commas, in place of this
// one: so a new key can be taken beside the old one while the firmware changes over. Taking the old one off the list
// cuts off every firmware that still carries it: it then gets a 401 that says to update.

import { createHash, timingSafeEqual } from 'node:crypto';

export const VOCAKEY_KEY_B64 = 'YmUtZ2VudGxlLWl0cy1mcmVl';

/** A key from its base64, or undefined if that is not base64 of at least one byte. */
function decode(base64: string): Uint8Array | undefined {
	if (!/^[A-Za-z0-9+/]+={0,2}$/.test(base64)) return undefined;
	const bytes = Buffer.from(base64, 'base64');
	// Buffer skips what it cannot read: only a text that encodes back to itself was base64
	const again = bytes.toString('base64').replace(/=+$/, '');
	return bytes.length > 0 && again === base64.replace(/=+$/, '') ? bytes : undefined;
}

/** The keys the server takes: VOCAKEY_KEYS's when it is set, else the built-in one. Its values are never echoed. */
export function acceptedKeys(list: string | undefined): Uint8Array[] {
	const given = (list ?? '')
		.split(',')
		.map((item) => item.trim())
		.filter((item) => item !== '');
	if (given.length === 0) return [decode(VOCAKEY_KEY_B64)!];
	return given.map((item, i) => {
		const key = decode(item);
		if (!key) throw new Error(`VOCAKEY_KEYS: key ${i + 1} of ${given.length} is not base64`);
		return key;
	});
}

const digest = (bytes: Uint8Array): Buffer => createHash('sha256').update(bytes).digest();

/** Whether a request carries one of the keys. */
export class Keys {
	readonly #digests: Buffer[];

	constructor(keys: Uint8Array[]) {
		this.#digests = keys.map(digest);
	}

	/** `authorization` is the request's header, or null. */
	accepts(authorization: string | null): boolean {
		const token = authorization?.match(/^Bearer +(.+)$/i)?.[1]?.trim();
		if (!token) return false;
		// A header is bytes, one to a character. Digests are compared, so that neither a key's length nor how much
		// of it was right shows in the time this takes; and every key is tried, whichever matches
		const given = digest(Buffer.from(token, 'latin1'));
		let match = false;
		for (const key of this.#digests) if (timingSafeEqual(given, key)) match = true;
		return match;
	}
}
