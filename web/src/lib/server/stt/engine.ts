// Placeholder: the engine is written on another branch, which replaces this file.
import type { Engine } from './types.ts';

export async function loadEngine(
	modelDir: string,
	options?: { threads?: number; slots?: number }
): Promise<Engine> {
	void modelDir;
	void options;
	throw new Error('engine not merged yet');
}
