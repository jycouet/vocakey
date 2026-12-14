// The model's vocabulary: the decoder's prompt, and its tokens back to text.
//
// Only what transcription needs of Cohere's tokenizer.json, read by hand so that no tokenizer library comes along:
// the id of every token, which are special, and the decoder chain the file names (▁ becomes a space, byte tokens
// become UTF-8, the pieces are joined, one leading space goes). Text is never encoded: the prompt is six tokens
// found by name.

/** The transcript's style: "verbatim" keeps fillers and repeated words, "clean" leaves them out. */
export type TranscriptMode = 'verbatim' | 'clean';

/** The most tokens a decode may reach, prompt included (max_length in the model's generation_config.json). */
export const MAX_TOKENS = 512;

/** SentencePiece's word-start marker. Alone it is also the token the decoder starts from. */
const WORD_START = '▁';
/** A byte the vocabulary has no piece for: <0x00> to <0xFF>. */
const BYTE = /^<0x([0-9A-Fa-f]{2})>$/;

interface TokenizerJson {
	added_tokens: Array<{ id: number; content: string; special: boolean }>;
	model: { vocab: Record<string, number> };
}

export class Vocabulary {
	/** the token ending a transcript */
	readonly endOfText: number;
	private readonly tokens: string[];
	private readonly ids: Map<string, number>;
	private readonly special: Set<number>;
	/** the byte of each byte token, by id */
	private readonly bytes = new Map<number, number>();

	/** From the text of a tokenizer.json. */
	constructor(json: string) {
		const file = JSON.parse(json) as TokenizerJson;
		this.ids = new Map(Object.entries(file.model.vocab));
		this.tokens = [];
		for (const [token, id] of this.ids) this.tokens[id] = token;
		this.special = new Set(file.added_tokens.filter((token) => token.special).map((token) => token.id));
		this.tokens.forEach((token, id) => {
			const byte = BYTE.exec(token);
			if (byte) this.bytes.set(id, parseInt(byte[1], 16));
		});
		this.endOfText = this.id('<|endoftext|>');
	}

	get size(): number {
		return this.tokens.length;
	}

	/** A token's id. A name the vocabulary lacks means the wrong tokenizer.json, so it throws. */
	id(token: string): number {
		const id = this.ids.get(token);
		if (id === undefined) throw new Error(`tokenizer.json has no token ${token}`);
		return id;
	}

	/**
	 * What the decoder is given before it writes: the model's prompt_template (processor_config.json), with <|pnc|>
	 * for punctuation and capitals. A language of null leaves the model to detect it, as the reference's
	 * `language=None` does, with <|unklang|>.
	 */
	prompt(language: string | null, mode: TranscriptMode): number[] {
		return [
			WORD_START,
			'<|startofcontext|>',
			'<|startoftranscript|>',
			'<|pnc|>',
			`<|${mode}|>`,
			language === null ? '<|unklang|>' : `<|${language}|>`
		].map((token) => this.id(token));
	}

	/**
	 * Tokens to text, special tokens left out, as tokenizers' decode with skip_special_tokens. Bytes that are not
	 * UTF-8 together come out as one U+FFFD each, as its ByteFallback has them.
	 */
	decode(ids: ArrayLike<number>): string {
		let text = '';
		let pending: number[] = [];
		const flush = () => {
			if (pending.length === 0) return;
			try {
				text += new TextDecoder('utf-8', { fatal: true }).decode(Uint8Array.from(pending));
			} catch {
				text += '�'.repeat(pending.length);
			}
			pending = [];
		};
		for (let i = 0; i < ids.length; i++) {
			const id = ids[i];
			if (this.special.has(id)) continue;
			const byte = this.bytes.get(id);
			if (byte !== undefined) {
				pending.push(byte);
				continue;
			}
			flush();
			text += (this.tokens[id] ?? '').replaceAll(WORD_START, ' ');
		}
		flush();
		return text.startsWith(' ') ? text.slice(1) : text;
	}
}
