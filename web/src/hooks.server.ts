// The transcription service starts with the server (#lib/server/stt/boot.ts) and is stopped with it. Not while the
// site is built: the pages are prerendered by this same code, and nothing is transcribed then.

import type { ServerInit } from '@sveltejs/kit/hooks';
import { building, dev } from '$app/env';
import { startStt, stopStt } from '#lib/server/stt/boot.ts';
import { sttSettings } from '#lib/server/stt/config.ts';

export const init: ServerInit = () => {
	if (building) return;
	// A setting that cannot be used throws here, and the server does not start
	startStt(sttSettings(process.env, { dev }));
};

// adapter-bun, once the server has stopped taking requests
process.on('sveltekit:shutdown', () => {
	void stopStt();
});
