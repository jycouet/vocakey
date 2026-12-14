// The service's settings from the environment, and the key a client's address is counted by.
import { describe, expect, test } from 'bun:test';
import path from 'node:path';
import { addressKey, clientAddress } from '#lib/server/stt/address.ts';
import { sttSettings } from '#lib/server/stt/config.ts';
import { acceptedKeys, Keys, VOCAKEY_KEY_B64 } from '#lib/server/stt/key.ts';
import { DEFAULTS } from '#lib/server/stt/service.ts';

describe('sttSettings', () => {
	test('the defaults: the model, two at a time, two for an address, 50 s', () => {
		expect(sttSettings({})).toEqual({
			engine: 'onnx',
			modelDir: path.resolve('.model'),
			threads: 1,
			service: {
				slots: 2,
				perAddress: 2,
				deadlineSeconds: 50,
				costSeed: 0.3,
				maxAudioSeconds: 120,
				maxBodyBytes: 4 * 1024 * 1024,
				drainSeconds: 60,
				keys: [new Uint8Array(Buffer.from(VOCAKEY_KEY_B64, 'base64'))]
			},
			mock: { cost: 0.05, text: undefined }
		});
		expect(sttSettings({}).service).toEqual(DEFAULTS);
	});

	test('the mock engine under vite dev, unless the environment says otherwise', () => {
		expect(sttSettings({}, { dev: true }).engine).toBe('mock');
		expect(sttSettings({ STT_ENGINE: 'onnx' }, { dev: true }).engine).toBe('onnx');
		expect(sttSettings({ STT_ENGINE: 'mock' }).engine).toBe('mock');
	});

	test('every setting', () => {
		const settings = sttSettings({
			STT_ENGINE: 'mock',
			MODEL_DIR: '/data/model',
			STT_THREADS: '2',
			STT_SLOTS: '1',
			STT_PER_IP: '3',
			STT_DEADLINE_S: '42.5',
			STT_COST_SEED: '0.12',
			STT_MOCK_COST: '0',
			STT_MOCK_TEXT: 'Hello.'
		});
		expect(settings).toMatchObject({
			engine: 'mock',
			modelDir: '/data/model',
			threads: 2,
			service: { slots: 1, perAddress: 3, deadlineSeconds: 42.5, costSeed: 0.12 },
			mock: { cost: 0, text: 'Hello.' }
		});
	});

	test('a value that cannot be used names its variable', () => {
		const bad: [string, string][] = [
			['STT_ENGINE', 'whisper'],
			['STT_SLOTS', '0'],
			['STT_SLOTS', '1.5'],
			['STT_THREADS', 'two'],
			['STT_PER_IP', '-1'],
			['STT_DEADLINE_S', '0'],
			['STT_COST_SEED', 'NaN'],
			['STT_MOCK_COST', '-1']
		];
		for (const [name, value] of bad) expect(() => sttSettings({ [name]: value })).toThrow(`${name}=${value}`);
	});

	test('a seed at which no recording at all would be done in time is refused', () => {
		// The estimate starts at the seed and goes back to it: such a server would answer 503 to everything, for good
		expect(() => sttSettings({ STT_COST_SEED: '50' })).toThrow(
			'STT_COST_SEED=50: at that cost no recording would be done within STT_DEADLINE_S=50'
		);
		expect(() => sttSettings({ STT_COST_SEED: '2', STT_DEADLINE_S: '1.5' })).toThrow('STT_COST_SEED=2');
		expect(() => sttSettings({ STT_DEADLINE_S: '0.25' })).toThrow('STT_DEADLINE_S=0.25');
		// Short of that it is the operator's to choose: at 20, recordings over 2.5 s are refused, and that is said
		expect(sttSettings({ STT_COST_SEED: '20' }).service.costSeed).toBe(20);
	});

	test('an empty value is the default', () => {
		expect(sttSettings({ STT_SLOTS: '', STT_ENGINE: ' ', MODEL_DIR: '' })).toEqual(sttSettings({}));
	});
});

describe('the keys', () => {
	const bearer = (key: string): string => `Bearer ${key}`;

	test('the built-in key, from its base64, unless VOCAKEY_KEYS names others', () => {
		const builtIn = atob(VOCAKEY_KEY_B64);
		expect(new Keys(sttSettings({}).service.keys).accepts(bearer(builtIn))).toBe(true);
		expect(new Keys(sttSettings({ VOCAKEY_KEYS: '' }).service.keys).accepts(bearer(builtIn))).toBe(true);
		expect(new Keys(sttSettings({ VOCAKEY_KEYS: ' , ' }).service.keys).accepts(bearer(builtIn))).toBe(true);

		const set = new Keys(sttSettings({ VOCAKEY_KEYS: `${btoa('one key')}, ${btoa('another')}` }).service.keys);
		expect(set.accepts(bearer('one key'))).toBe(true);
		expect(set.accepts(bearer('another'))).toBe(true);
		expect(set.accepts(bearer(builtIn))).toBe(false);
		expect(set.accepts(bearer(btoa('one key')))).toBe(false);
	});

	test('with or without the padding, and with bytes that are no text', () => {
		expect(acceptedKeys('YWI=')).toEqual(acceptedKeys('YWI'));
		const [raw] = acceptedKeys('/v8AgA==');
		expect([...raw]).toEqual([0xfe, 0xff, 0x00, 0x80]);
		// As a client sends such a key: a header is bytes
		expect(new Keys([raw]).accepts(`Bearer ${String.fromCharCode(...raw)}`)).toBe(true);
	});

	test('a key that is not base64 stops the server, and is not shown', () => {
		for (const bad of ['not base64!', 'YWI=,*', 'YQ==YQ==', '=', 'a b']) {
			let message = '';
			try {
				sttSettings({ VOCAKEY_KEYS: bad });
			} catch (error) {
				message = (error as Error).message;
			}
			expect(message).toStartWith('VOCAKEY_KEYS: key ');
			for (const part of bad.split(',')) expect(message).not.toContain(part);
		}
	});

	test('no header, no key', () => {
		const keys = new Keys(acceptedKeys(undefined));
		for (const header of [null, '', 'Bearer', 'Bearer ', 'Basic abc']) expect(keys.accepts(header)).toBe(false);
	});
});

describe('addressKey', () => {
	test('an IPv4 address is its own key', () => {
		expect(addressKey('203.0.113.7')).toBe('203.0.113.7');
		expect(addressKey(' 203.0.113.7 ')).toBe('203.0.113.7');
		expect(addressKey('::ffff:203.0.113.7')).toBe('203.0.113.7');
		expect(addressKey('0:0:0:0:0:ffff:203.0.113.7')).toBe('203.0.113.7');
	});

	test('an IPv6 address counts by its first 64 bits', () => {
		const key = '2001:db8:12:3400::/64';
		expect(addressKey('2001:db8:12:3400:1:2:3:4')).toBe(key);
		expect(addressKey('2001:0DB8:0012:3400:ffff:ffff:ffff:ffff')).toBe(key);
		expect(addressKey('2001:db8:12:3400::9')).toBe(key);
		expect(addressKey('[2001:db8:12:3400::9]')).toBe(key);
		expect(addressKey('2001:db8:12:3401::9')).not.toBe(key);
		expect(addressKey('2001:db8::1')).toBe('2001:db8:0:0::/64');
		expect(addressKey('::1')).toBe('0:0:0:0::/64');
		expect(addressKey('fe80::1%eth0')).toBe('fe80:0:0:0::/64');
		expect(addressKey('64:ff9b::192.0.2.1')).toBe('64:ff9b:0:0::/64');
	});

	test('an IPv4 address written as IPv6 in hex is that IPv4 address, not one of a /64 they would all share', () => {
		expect(addressKey('::ffff:c000:201')).toBe('192.0.2.1');
		expect(addressKey('::FFFF:C000:0201')).toBe('192.0.2.1');
		expect(addressKey('0:0:0:0:0:ffff:c000:201')).toBe('192.0.2.1');
		expect(addressKey('[::ffff:cb00:7107]')).toBe('203.0.113.7');
		expect(addressKey('::ffff:c000:202')).not.toBe(addressKey('::ffff:c000:201'));
		// Only that form: what merely ends alike is an IPv6 address
		expect(addressKey('2001:db8::ffff:c000:201')).toBe('2001:db8:0:0::/64');
	});

	test('an IPv4 tail on an address written out in full stands for two groups', () => {
		expect(addressKey('2001:db8:0:0:0:0:192.0.2.1')).toBe('2001:db8:0:0::/64');
		expect(addressKey('2001:db8:12:3400:1:2:192.0.2.1')).toBe('2001:db8:12:3400::/64');
	});

	test('what is no address shares one key', () => {
		for (const address of ['', '  ', '1::2::3', '1:2:3', '1:2:3:4:5:6:7:8:9', 'g::1', '12345::1']) {
			expect(addressKey(address)).toBe('unknown');
		}
		// An IPv4 part that is none, or not at the end; too many groups with one
		for (const address of ['::ffff:999.0.2.1', '::ffff:1.2.3', '1.2.3.4::1', '::1.2.3.4:5', '1:2:3:4:5:6:7:1.2.3.4']) {
			expect(addressKey(address)).toBe('unknown');
		}
	});
});

describe('clientAddress', () => {
	test('the address the server was given, and the key it is counted by', () => {
		expect(clientAddress(() => '203.0.113.7')).toEqual({ address: '203.0.113.7', countedAs: '203.0.113.7' });
		expect(clientAddress(() => '2001:db8:12:3400:1:2:3:4')).toEqual({
			address: '2001:db8:12:3400:1:2:3:4',
			countedAs: '2001:db8:12:3400::/64'
		});
		expect(clientAddress(() => '::ffff:203.0.113.7')).toEqual({ address: '::ffff:203.0.113.7', countedAs: '203.0.113.7' });
	});

	test('no address: the header the server reads is missing, or the connection has none', () => {
		const missing = (): string => {
			throw new Error('Address header was specified with ADDRESS_HEADER=x-forwarded-for but is absent from request');
		};
		expect(clientAddress(missing)).toEqual({ address: null, countedAs: 'unknown' });
		expect(clientAddress(() => undefined as unknown as string)).toEqual({ address: null, countedAs: 'unknown' });
		expect(clientAddress(() => '')).toEqual({ address: null, countedAs: 'unknown' });
	});
});
