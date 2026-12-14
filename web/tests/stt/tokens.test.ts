// Tokens to text, on a vocabulary small enough to read: what tokenizer.json's decoder chain does with word starts,
// byte tokens and special tokens. The real vocabulary is checked against the reference's tokens in engine.test.ts.

import { expect, test } from 'bun:test';
import { MAX_TOKENS, Vocabulary } from '../../src/lib/server/stt/tokens.ts';

const special = [
	'<unk>',
	'<|nospeech|>',
	'<pad>',
	'<|endoftext|>',
	'<|startoftranscript|>',
	'<|pnc|>',
	'<|startofcontext|>',
	'<|unklang|>',
	'<|en|>',
	'<|ja|>',
	'<|verbatim|>',
	'<|clean|>'
];
const bytes = Array.from({ length: 256 }, (_, byte) => `<0x${byte.toString(16).toUpperCase().padStart(2, '0')}>`);
const pieces = ['▁', '▁Hello', ',', '▁wor', 'ld', '.', '今日', 'は', '▁▁'];
const all = [...special, ...bytes, ...pieces];
const vocabulary = new Vocabulary(
	JSON.stringify({
		added_tokens: special.map((content, id) => ({ id, content, special: true })),
		model: { vocab: Object.fromEntries(all.map((token, id) => [token, id])) }
	})
);
const ids = (...tokens: string[]) => tokens.map((token) => vocabulary.id(token));
const byte = (value: number) => vocabulary.id(bytes[value]);

test('a word start becomes a space, and the first one goes', () => {
	expect(vocabulary.decode(ids('▁Hello', ',', '▁wor', 'ld', '.'))).toBe('Hello, world.');
	expect(vocabulary.decode(ids('今日', 'は'))).toBe('今日は');
	// only one leading space is the decoder's to take; the engine trims the rest
	expect(vocabulary.decode(ids('▁▁', 'ld'))).toBe(' ld');
	expect(vocabulary.decode([])).toBe('');
});

test('special tokens are left out, wherever they are', () => {
	// a sequence as the reference's generate() returns it: the prompt, the text, the end, padding. The prompt's
	// first token is a word start, not a special token: its space is the one that goes.
	const generated = [...vocabulary.prompt('en', 'verbatim'), ...ids('▁Hello', '.', '<|endoftext|>', '<pad>', '<pad>')];
	expect(vocabulary.decode(generated)).toBe(' Hello.');
	expect(vocabulary.decode([...ids('<|en|>', '▁Hello', '<pad>', '.'), vocabulary.endOfText])).toBe('Hello.');
	expect(vocabulary.decode(ids('<|nospeech|>'))).toBe('');
});

test('byte tokens are UTF-8 together, and U+FFFD each when they are not', () => {
	const euro = [0xe2, 0x82, 0xac].map(byte);
	expect(vocabulary.decode([...ids('▁Hello'), ...euro, ...ids('.')])).toBe('Hello€.');
	// a sequence cut short: one replacement character per byte, as tokenizers' ByteFallback writes
	expect(vocabulary.decode([...ids('▁Hello'), ...euro.slice(0, 2), ...ids('.')])).toBe('Hello��.');
	expect(vocabulary.decode(euro.slice(0, 1))).toBe('�');
	// a special token between bytes is not there for the decoder: the bytes still join
	expect(vocabulary.decode([euro[0], euro[1], ...ids('<pad>'), euro[2]])).toBe('€');
});

test('the prompt is the model\'s six tokens, with the language or <|unklang|>', () => {
	const names = ['▁', '<|startofcontext|>', '<|startoftranscript|>', '<|pnc|>'];
	expect(vocabulary.prompt('ja', 'clean')).toEqual(ids(...names, '<|clean|>', '<|ja|>'));
	expect(vocabulary.prompt(null, 'verbatim')).toEqual(ids(...names, '<|verbatim|>', '<|unklang|>'));
	expect(() => vocabulary.prompt('xx', 'clean')).toThrow('<|xx|>');
	expect(MAX_TOKENS).toBe(512);
});
