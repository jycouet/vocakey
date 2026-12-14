// The dither's noise, as PyTorch makes it.
//
// Cohere's feature extractor adds a little noise to the samples before anything else (1e-5 of full scale), so that
// digital silence has a spectrum to take the logarithm of. The noise is torch.randn() from a generator seeded with
// the clip's length in samples: the same clip always gets the same noise. To give the model what the reference gives
// it, silence included, this is that generator again: the Mersenne Twister, 24 bits of each output as a uniform
// number, and the Box-Muller transform over blocks of 16, as torch's CPU kernel fills a float tensor
// (aten/src/ATen/native/cpu/DistributionTemplates.h, normal_fill). The values agree with torch's to the last bit or
// two of a float (its log, sin and cos are the C library's, or an AVX2 approximation on x86).

/** MT19937, seeded as std::mt19937 is. */
class MersenneTwister {
	private readonly state = new Uint32Array(624);
	private next = 624;

	constructor(seed: number) {
		const state = this.state;
		state[0] = seed >>> 0;
		for (let i = 1; i < 624; i++) {
			const previous = state[i - 1] ^ (state[i - 1] >>> 30);
			state[i] = Math.imul(1812433253, previous) + i;
		}
	}

	private twist(): void {
		const state = this.state;
		for (let i = 0; i < 624; i++) {
			const y = (state[i] & 0x80000000) | (state[(i + 1) % 624] & 0x7fffffff);
			state[i] = state[(i + 397) % 624] ^ (y >>> 1) ^ (y & 1 ? 0x9908b0df : 0);
		}
		this.next = 0;
	}

	uint32(): number {
		if (this.next >= 624) this.twist();
		let y = this.state[this.next++];
		y ^= y >>> 11;
		y ^= (y << 7) & 0x9d2c5680;
		y ^= (y << 15) & 0xefc60000;
		y ^= y >>> 18;
		return y >>> 0;
	}
}

/** Sixteen uniform numbers at `at` become sixteen normal ones: each of the first eight pairs with one of the last. */
function boxMuller16(data: Float32Array, at: number): void {
	for (let j = at; j < at + 8; j++) {
		const u1 = Math.fround(1 - data[j]); // [0, 1) -> (0, 1], for the logarithm
		const radius = Math.fround(Math.sqrt(Math.fround(-2 * Math.fround(Math.log(u1)))));
		const theta = Math.fround(2 * Math.PI * data[j + 8]);
		data[j] = radius * Math.fround(Math.cos(theta));
		data[j + 8] = radius * Math.fround(Math.sin(theta));
	}
}

/**
 * torch.randn(count, generator=torch.Generator().manual_seed(seed)) on the CPU, in float32. Only for 16 values or
 * more: below that torch takes another path, and no clip is that short.
 */
export function torchRandn(count: number, seed: number): Float32Array {
	if (count < 16) throw new RangeError('torchRandn: fewer than 16 values');
	const twister = new MersenneTwister(seed);
	const uniform = (): number => (twister.uint32() & 0xffffff) / 0x1000000;
	const data = new Float32Array(count);
	for (let i = 0; i < count; i++) data[i] = uniform();
	for (let i = 0; i + 16 <= count; i += 16) boxMuller16(data, i);
	if (count % 16 !== 0) {
		// torch draws the last sixteen again, over what the last whole block left there
		for (let i = count - 16; i < count; i++) data[i] = uniform();
		boxMuller16(data, count - 16);
	}
	return data;
}
