// The service's settings from the environment, and the key a client's address is counted by.
import { describe, expect, test } from 'bun:test';
import path from 'node:path';
import { addressKey } from '#lib/server/stt/address.ts';
import { sttSettings } from '#lib/server/stt/config.ts';
import { DEFAULTS } from '#lib/server/stt/service.ts';

describe('sttSettings', () => {
	test('the defaults: the model, two at a time, two for an address, 50 s', () => {
		expect(sttSettings({})).toEqual({
			engine: 'onnx',
			modelDir: path.resolve('model'),
			threads: 1,
			service: {
				slots: 2,
				perAddress: 2,
				deadlineSeconds: 50,
				costSeed: 0.3,
				maxAudioSeconds: 120,
				maxBodyBytes: 4 * 1024 * 1024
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

	test('an empty value is the default', () => {
		expect(sttSettings({ STT_SLOTS: '', STT_ENGINE: ' ', MODEL_DIR: '' })).toEqual(sttSettings({}));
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

	test('what is no address shares one key', () => {
		for (const address of ['', '  ', '1::2::3', '1:2:3', '1:2:3:4:5:6:7:8:9', 'g::1', '12345::1']) {
			expect(addressKey(address)).toBe('unknown');
		}
	});
});
