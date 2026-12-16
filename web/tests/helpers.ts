// What the tests share: WAV files made on the spot, and the requests a client sends.

import { VOCAKEY_KEY_B64 } from '#lib/server/stt/key.ts';

/** The key every request carries, decoded here and written decoded nowhere (key.ts). */
export const KEY = atob(VOCAKEY_KEY_B64);
/** The header a VocaKey sends it in. */
export const AUTH = { authorization: `Bearer ${KEY}` };

export interface WavSpec {
	rate?: number;
	channels?: number;
	/** 8, 16, 24 or 32 for integer PCM; with `float`, 32 */
	bits?: number;
	float?: boolean;
	seconds?: number;
	/** The tone's frequency in Hz, the same in every channel unless `perChannel` gives each its own level. */
	hz?: number;
	/** Peak level, 0 to 1. */
	level?: number;
	/** Each channel's level, in place of `level`. */
	perChannel?: number[];
	/** WAVE_FORMAT_EXTENSIBLE, as tools write 24-bit and multichannel files. */
	extensible?: boolean;
	/** A LIST chunk of this many bytes between fmt and data (an odd length is padded). */
	listBytes?: number;
	/** What the data chunk says its length is, when not the truth: 0 or 0xFFFFFFFF, as a streamed file does. */
	dataLength?: number;
}

/** A WAV file with a sine tone in it. */
export function makeWav(spec: WavSpec = {}): Uint8Array<ArrayBuffer> {
	const { rate = 16000, channels = 1, float = false, seconds = 1, hz = 440, level = 0.5 } = spec;
	const bits = spec.bits ?? (float ? 32 : 16);
	const width = bits / 8;
	const frames = Math.round(rate * seconds);
	const dataBytes = frames * channels * width;
	const fmtBytes = spec.extensible ? 40 : 16;
	const list = spec.listBytes ?? 0;
	const listChunk = list ? 8 + list + (list & 1) : 0;
	const out = new Uint8Array(12 + 8 + fmtBytes + listChunk + 8 + dataBytes);
	const view = new DataView(out.buffer);
	const ascii = (at: number, s: string): void => {
		for (let i = 0; i < s.length; i++) out[at + i] = s.charCodeAt(i);
	};
	ascii(0, 'RIFF');
	view.setUint32(4, out.length - 8, true);
	ascii(8, 'WAVE');
	let at = 12;
	ascii(at, 'fmt ');
	view.setUint32(at + 4, fmtBytes, true);
	const tag = float ? 3 : 1;
	view.setUint16(at + 8, spec.extensible ? 0xfffe : tag, true);
	view.setUint16(at + 10, channels, true);
	view.setUint32(at + 12, rate, true);
	view.setUint32(at + 16, rate * channels * width, true);
	view.setUint16(at + 20, channels * width, true);
	view.setUint16(at + 22, bits, true);
	if (spec.extensible) {
		view.setUint16(at + 24, 22, true);
		view.setUint16(at + 26, bits, true);
		view.setUint32(at + 28, 0, true);
		view.setUint16(at + 32, tag, true);
		out.set([0x00, 0x00, 0x00, 0x00, 0x10, 0x00, 0x80, 0x00, 0x00, 0xaa, 0x00, 0x38, 0x9b, 0x71], at + 34);
	}
	at += 8 + fmtBytes;
	if (list) {
		ascii(at, 'LIST');
		view.setUint32(at + 4, list, true);
		at += listChunk;
	}
	ascii(at, 'data');
	view.setUint32(at + 4, spec.dataLength ?? dataBytes, true);
	at += 8;
	for (let i = 0; i < frames; i++) {
		const tone = Math.sin((2 * Math.PI * hz * i) / rate);
		for (let c = 0; c < channels; c++) {
			const v = tone * (spec.perChannel?.[c] ?? level);
			const p = at + (i * channels + c) * width;
			if (float) view.setFloat32(p, v, true);
			else if (bits === 8) view.setUint8(p, Math.round(v * 127) + 128);
			else if (bits === 16) view.setInt16(p, Math.round(v * 32767), true);
			else if (bits === 24) {
				const n = Math.round(v * 8388607);
				view.setUint8(p, n & 0xff);
				view.setUint8(p + 1, (n >> 8) & 0xff);
				view.setUint8(p + 2, (n >> 16) & 0xff);
			} else view.setInt32(p, Math.round(v * 2147483647), true);
		}
	}
	return out;
}

/** The strength of one frequency in a signal, as the amplitude of a sine at it (a single DFT bin). */
export function toneLevel(signal: Float32Array, rate: number, hz: number): number {
	let re = 0;
	let im = 0;
	// Whole periods only, away from the ends, where a resampler's edges are
	const skip = Math.min(Math.floor(signal.length / 8), rate / 10);
	const period = rate / hz;
	const n = Math.floor((signal.length - 2 * skip) / period) * period;
	for (let i = 0; i < n; i++) {
		const angle = (2 * Math.PI * hz * i) / rate;
		re += signal[skip + i] * Math.cos(angle);
		im += signal[skip + i] * Math.sin(angle);
	}
	return (2 * Math.hypot(re, im)) / n;
}

export const API = 'http://vocakey.test/v1/audio/transcriptions';

/**
 * A transcription request as a browser or an OpenAI client builds it, with the key unless `headers` says otherwise
 * (an `authorization` of its own, or {} for none).
 */
export function formRequest(
	wav: Uint8Array<ArrayBuffer> | null,
	fields: Record<string, string> = {},
	init: { signal?: AbortSignal; headers?: Record<string, string>; filename?: string } = {}
): Request {
	const form = new FormData();
	for (const [name, value] of Object.entries(fields)) form.set(name, value);
	if (wav) form.set('file', new File([wav], init.filename ?? 'audio.wav', { type: 'audio/wav' }));
	return new Request(API, { method: 'POST', body: form, signal: init.signal, headers: init.headers ?? AUTH });
}

/**
 * The body the device sends, byte for byte as components/core/multipart.c frames it: model, response_format, language
 * when set, then the file, with CRLF line ends and the device's boundary. The file is a WAV, or the FLAC the device
 * sends to this server (core/sttfmt.h).
 */
export function deviceBody(
	wav: Uint8Array,
	language?: string,
	as: 'wav' | 'flac' = 'wav'
): { body: Uint8Array<ArrayBuffer>; contentType: string } {
	const boundary = '----vocakey0123abcd4567ef89';
	const part = (name: string, value: string): string =>
		`--${boundary}\r\nContent-Disposition: form-data; name="${name}"\r\n\r\n${value}\r\n`;
	const preamble =
		part('model', 'vocakey') +
		part('response_format', 'json') +
		(language ? part('language', language) : '') +
		`--${boundary}\r\nContent-Disposition: form-data; name="file"; filename="audio.${as}"\r\n` +
		`Content-Type: audio/${as}\r\n\r\n`;
	const epilogue = `\r\n--${boundary}--\r\n`;
	const encoder = new TextEncoder();
	const head = encoder.encode(preamble);
	const tail = encoder.encode(epilogue);
	const body = new Uint8Array(head.length + wav.length + tail.length);
	body.set(head, 0);
	body.set(wav, head.length);
	body.set(tail, head.length + wav.length);
	return { body, contentType: `multipart/form-data; boundary=${boundary}` };
}

export function deviceRequest(wav: Uint8Array, language?: string, signal?: AbortSignal): Request {
	const { body, contentType } = deviceBody(wav, language);
	return new Request(API, {
		method: 'POST',
		body,
		signal,
		headers: { 'content-type': contentType, 'content-length': String(body.length), ...AUTH }
	});
}

/**
 * The device's request over a slow line: the first half of its body at once, the rest when `rest` resolves; if it
 * never does, the upload never ends. Without a Content-Length, as a chunked upload is. `headers` adds to the
 * key's header, or takes its place ({ authorization: '' } for none).
 */
export function slowRequest(wav: Uint8Array, rest: Promise<unknown>, headers: Record<string, string> = {}): Request {
	const { body, contentType } = deviceBody(wav);
	const half = body.length >> 1;
	const stream = new ReadableStream<Uint8Array>({
		async start(controller) {
			controller.enqueue(body.subarray(0, half));
			await rest;
			controller.enqueue(body.subarray(half));
			controller.close();
		}
	});
	return new Request(API, {
		method: 'POST',
		body: stream,
		headers: { 'content-type': contentType, ...AUTH, ...headers },
		duplex: 'half'
	} as RequestInit);
}

/** Waits until a condition holds, or fails after a while. */
export async function until(condition: () => boolean | Promise<boolean>, ms = 2000): Promise<void> {
	const end = performance.now() + ms;
	while (!(await condition())) {
		if (performance.now() > end) throw new Error('until: the condition never held');
		await Bun.sleep(2);
	}
}
