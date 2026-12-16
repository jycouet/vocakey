#include "core/flacenc.h"

#include <string.h>

/* RFC 9639 throughout: section numbers below are its. */

/* ---------- Bits, most significant first (9.1) ---------- */

typedef struct {
    uint8_t *p;
    size_t pos, cap;
    uint32_t acc;  /* the low `bits` bits are not written yet */
    unsigned bits; /* 0..7 between calls */
    bool over;     /* ran past cap: the frame is thrown away */
} bits_t;

/* v in its n low bits, n at most 24. */
static inline void put(bits_t *w, uint32_t v, unsigned n)
{
    w->acc = (w->acc << n) | v;
    w->bits += n;
    while (w->bits >= 8) {
        w->bits -= 8;
        if (w->pos < w->cap) {
            w->p[w->pos++] = (uint8_t)(w->acc >> w->bits);
        } else {
            w->over = true;
        }
    }
}

/* The byte's rest with zeros (9.1.8: a frame ends on a whole byte). */
static void pad(bits_t *w)
{
    if (w->bits != 0) {
        put(w, 0, 8 - w->bits);
    }
}

/* ---------- Checksums (9.1.8, 9.3) ---------- */

static uint8_t crc8(const uint8_t *p, size_t n)
{
    uint8_t c = 0;
    while (n--) {
        c ^= *p++;
        for (int i = 0; i < 8; i++) {
            c = (uint8_t)((c & 0x80) ? (c << 1) ^ 0x07 : c << 1);
        }
    }
    return c;
}

/* Polynomial 0x8005, by a table: it runs over every byte of the upload. A
 * constant, so in flash and not in RAM; test_flacenc checks it against the
 * polynomial. */
const uint16_t flacenc_crc16_table[256] = {
    0x0000, 0x8005, 0x800F, 0x000A, 0x801B, 0x001E, 0x0014, 0x8011,
    0x8033, 0x0036, 0x003C, 0x8039, 0x0028, 0x802D, 0x8027, 0x0022,
    0x8063, 0x0066, 0x006C, 0x8069, 0x0078, 0x807D, 0x8077, 0x0072,
    0x0050, 0x8055, 0x805F, 0x005A, 0x804B, 0x004E, 0x0044, 0x8041,
    0x80C3, 0x00C6, 0x00CC, 0x80C9, 0x00D8, 0x80DD, 0x80D7, 0x00D2,
    0x00F0, 0x80F5, 0x80FF, 0x00FA, 0x80EB, 0x00EE, 0x00E4, 0x80E1,
    0x00A0, 0x80A5, 0x80AF, 0x00AA, 0x80BB, 0x00BE, 0x00B4, 0x80B1,
    0x8093, 0x0096, 0x009C, 0x8099, 0x0088, 0x808D, 0x8087, 0x0082,
    0x8183, 0x0186, 0x018C, 0x8189, 0x0198, 0x819D, 0x8197, 0x0192,
    0x01B0, 0x81B5, 0x81BF, 0x01BA, 0x81AB, 0x01AE, 0x01A4, 0x81A1,
    0x01E0, 0x81E5, 0x81EF, 0x01EA, 0x81FB, 0x01FE, 0x01F4, 0x81F1,
    0x81D3, 0x01D6, 0x01DC, 0x81D9, 0x01C8, 0x81CD, 0x81C7, 0x01C2,
    0x0140, 0x8145, 0x814F, 0x014A, 0x815B, 0x015E, 0x0154, 0x8151,
    0x8173, 0x0176, 0x017C, 0x8179, 0x0168, 0x816D, 0x8167, 0x0162,
    0x8123, 0x0126, 0x012C, 0x8129, 0x0138, 0x813D, 0x8137, 0x0132,
    0x0110, 0x8115, 0x811F, 0x011A, 0x810B, 0x010E, 0x0104, 0x8101,
    0x8303, 0x0306, 0x030C, 0x8309, 0x0318, 0x831D, 0x8317, 0x0312,
    0x0330, 0x8335, 0x833F, 0x033A, 0x832B, 0x032E, 0x0324, 0x8321,
    0x0360, 0x8365, 0x836F, 0x036A, 0x837B, 0x037E, 0x0374, 0x8371,
    0x8353, 0x0356, 0x035C, 0x8359, 0x0348, 0x834D, 0x8347, 0x0342,
    0x03C0, 0x83C5, 0x83CF, 0x03CA, 0x83DB, 0x03DE, 0x03D4, 0x83D1,
    0x83F3, 0x03F6, 0x03FC, 0x83F9, 0x03E8, 0x83ED, 0x83E7, 0x03E2,
    0x83A3, 0x03A6, 0x03AC, 0x83A9, 0x03B8, 0x83BD, 0x83B7, 0x03B2,
    0x0390, 0x8395, 0x839F, 0x039A, 0x838B, 0x038E, 0x0384, 0x8381,
    0x0280, 0x8285, 0x828F, 0x028A, 0x829B, 0x029E, 0x0294, 0x8291,
    0x82B3, 0x02B6, 0x02BC, 0x82B9, 0x02A8, 0x82AD, 0x82A7, 0x02A2,
    0x82E3, 0x02E6, 0x02EC, 0x82E9, 0x02F8, 0x82FD, 0x82F7, 0x02F2,
    0x02D0, 0x82D5, 0x82DF, 0x02DA, 0x82CB, 0x02CE, 0x02C4, 0x82C1,
    0x8243, 0x0246, 0x024C, 0x8249, 0x0258, 0x825D, 0x8257, 0x0252,
    0x0270, 0x8275, 0x827F, 0x027A, 0x826B, 0x026E, 0x0264, 0x8261,
    0x0220, 0x8225, 0x822F, 0x022A, 0x823B, 0x023E, 0x0234, 0x8231,
    0x8213, 0x0216, 0x021C, 0x8219, 0x0208, 0x820D, 0x8207, 0x0202,
};

static uint16_t crc16(const uint8_t *p, size_t n)
{
    uint16_t c = 0;
    while (n--) {
        c = (uint16_t)((c << 8) ^ flacenc_crc16_table[(c >> 8) ^ *p++]);
    }
    return c;
}

/* ---------- The stream's header (8.1, 8.2) ---------- */

bool flacenc_begin(flacenc_t *e, uint32_t rate, uint32_t total, uint8_t out[FLACENC_HEADER_SIZE])
{
    if (e == NULL || out == NULL || rate == 0 || rate > 655350 || total < 16) {
        return false;
    }
    e->rate  = rate;
    e->total = total;
    e->done  = 0;
    e->frame = 0;
    /* A stream shorter than one block is one frame of its own length: the
     * STREAMINFO block sizes then say the truth (decoders hold a frame to
     * them), and FLAC's floor of 16 holds. */
    e->block = total < FLACENC_BLOCK ? total : FLACENC_BLOCK;

    memset(out, 0, FLACENC_HEADER_SIZE);
    bits_t w = {.p = out, .cap = FLACENC_HEADER_SIZE};
    put(&w, 'f', 8), put(&w, 'L', 8), put(&w, 'a', 8), put(&w, 'C', 8);
    put(&w, 1, 1);         /* the last metadata block */
    put(&w, 0, 7);         /* STREAMINFO */
    put(&w, 34, 24);       /* its length */
    put(&w, e->block, 16); /* minimum block size */
    put(&w, e->block, 16); /* maximum */
    put(&w, 0, 24);        /* minimum frame size: not known */
    put(&w, 0, 24);        /* maximum */
    put(&w, rate, 20);
    put(&w, 0, 3);  /* channels - 1 */
    put(&w, 15, 5); /* bits per sample - 1 */
    put(&w, 0, 4);  /* the samples, in 36 bits: the top 4 */
    put(&w, total >> 16, 16);
    put(&w, total & 0xFFFF, 16);
    /* The MD5 signature: 16 zero bytes, "not computed" (8.2), from memset */
    return !w.over && w.pos == FLACENC_HEADER_SIZE - 16;
}

uint32_t flacenc_next(const flacenc_t *e)
{
    const uint32_t left = e->total - e->done;
    return left < e->block ? left : e->block;
}

size_t flacenc_bound(uint32_t total)
{
    const size_t frames = (total + FLACENC_BLOCK - 1) / FLACENC_BLOCK;
    return FLACENC_HEADER_SIZE + 2 * (size_t)total + 19 * frames;
}

/* ---------- One frame ---------- */

/* Rate as the frame header's 4-bit code (9.1.2): one of FLAC's own, else 0,
 * "as STREAMINFO says". */
static unsigned rate_code(uint32_t rate)
{
    switch (rate) {
    case 88200: return 1;
    case 176400: return 2;
    case 192000: return 3;
    case 8000: return 4;
    case 16000: return 5;
    case 22050: return 6;
    case 24000: return 7;
    case 32000: return 8;
    case 44100: return 9;
    case 48000: return 10;
    case 96000: return 11;
    default: return 0;
    }
}

/* The frame number as UTF-8 does a code point (9.1.5), up to 31 bits. */
static void put_utf8(bits_t *w, uint32_t v)
{
    if (v < 0x80) {
        put(w, v, 8);
        return;
    }
    int extra = v < 0x800 ? 1 : v < 0x10000 ? 2 : v < 0x200000 ? 3 : v < 0x4000000 ? 4 : 5;
    const uint8_t lead_mask = (uint8_t)(0xFF << (7 - extra)); /* 110..., 1110..., */
    put(w, lead_mask | (v >> (6 * extra)), 8);
    for (int i = extra - 1; i >= 0; i--) {
        put(w, 0x80 | ((v >> (6 * i)) & 0x3F), 8);
    }
}

/* Signed to the unsigned Rice codes (9.2.7.1): 0, -1, 1, -2 ... -> 0, 1, 2, 3 ... */
static inline uint32_t fold(int32_t e) { return ((uint32_t)e << 1) ^ (uint32_t)(e >> 31); }

static inline uint32_t mag(int32_t e) { return (uint32_t)(e < 0 ? -e : e); }

/* The fixed predictor whose residual is smallest (9.2.5.1), over the samples
 * every order predicts (from the fifth). Each order's residual is the
 * difference of the one below it from one sample to the next, so one pass
 * makes all five, as libFLAC does. Their sums fit 32 bits: 16 times full
 * scale at most (2^19), times 4092. */
static unsigned best_order(const int16_t *x, uint32_t n)
{
    int32_t d0 = x[3], d1 = x[3] - x[2], d2 = d1 - (x[2] - x[1]), d3 = d2 - ((x[2] - x[1]) - (x[1] - x[0]));
    uint32_t s0 = 0, s1 = 0, s2 = 0, s3 = 0, s4 = 0;
    for (uint32_t i = 4; i < n; i++) {
        const int32_t e0 = x[i], e1 = e0 - d0, e2 = e1 - d1, e3 = e2 - d2, e4 = e3 - d3;
        s0 += mag(e0), s1 += mag(e1), s2 += mag(e2), s3 += mag(e3), s4 += mag(e4);
        d0 = e0, d1 = e1, d2 = e2, d3 = e3;
    }
    const uint32_t sum[5] = {s0, s1, s2, s3, s4};
    unsigned order = 0;
    for (unsigned o = 1; o <= 4; o++) {
        if (sum[o] < sum[order]) {
            order = o;
        }
    }
    return order;
}

/* The residual after `order` into u[order..n), folded, and its sum in each
 * of `parts` equal partitions into psum (the first without the warm-up). */
static void residual(const int16_t *x, uint32_t n, unsigned order, uint32_t *u, uint32_t parts, uint64_t *psum)
{
    const uint32_t size = n / parts;
    uint32_t i = order;
    for (uint32_t p = 0; p < parts; p++) {
        uint32_t s = 0; /* at most 64 values of 2^20, or one partition under 4096 */
        const uint32_t end = (p + 1) * size;
        switch (order) {
        case 0:
            for (; i < end; i++) s += u[i] = fold(x[i]);
            break;
        case 1:
            for (; i < end; i++) s += u[i] = fold((int32_t)x[i] - x[i - 1]);
            break;
        case 2:
            for (; i < end; i++) s += u[i] = fold((int32_t)x[i] - 2 * (int32_t)x[i - 1] + x[i - 2]);
            break;
        case 3:
            for (; i < end; i++) {
                s += u[i] = fold((int32_t)x[i] - 3 * ((int32_t)x[i - 1] - x[i - 2]) - x[i - 3]);
            }
            break;
        default:
            for (; i < end; i++) {
                s += u[i] = fold((int32_t)x[i] - 4 * ((int32_t)x[i - 1] + x[i - 3]) + 6 * (int32_t)x[i - 2] + x[i - 4]);
            }
            break;
        }
        psum[p] = s;
    }
}

/* The Rice parameter for m values summing to `sum`, and the bits they then
 * take, estimated as libFLAC does: (k + 1) bits each, and the sum shifted
 * down by k for the unary parts. 0..14: 15 is the escape, which this
 * encoder does not use. */
static unsigned rice_param(uint64_t sum, uint32_t m, uint64_t *bits)
{
    unsigned best_k = 0;
    uint64_t best   = UINT64_MAX;
    if (m == 0) {
        *bits = 0;
        return 0;
    }
    /* The estimate is lowest near log2 of the mean: look there and either side */
    const uint64_t mean = sum / m;
    unsigned k0 = 0;
    while (k0 < 14 && (mean >> (k0 + 1)) != 0) {
        k0++;
    }
    for (unsigned k = k0 > 0 ? k0 - 1 : 0; k <= k0 + 1 && k <= 14; k++) {
        const uint64_t b = (uint64_t)m * (k + 1) + (sum >> k);
        if (b < best) {
            best   = b;
            best_k = k;
        }
    }
    *bits = best;
    return best_k;
}

/* One Rice code (9.2.7.1): the quotient in unary, a 1, the k low bits. */
static inline void put_rice(bits_t *w, uint32_t u, unsigned k)
{
    uint32_t q = u >> k;
    const uint32_t tail = (1u << k) | (u & ((1u << k) - 1));
    while (q > 24) {
        put(w, 0, 24);
        q -= 24;
    }
    if (q + k + 1 <= 24) {
        put(w, tail, q + k + 1);
    } else {
        put(w, 0, q);
        put(w, tail, k + 1);
    }
}

/* The fixed predictor's subframe at `order`, its residual (u, folded) in
 * 2^porder partitions with their parameters (9.2.5, 9.2.7). */
static void put_fixed(bits_t *w, const int16_t *x, const uint32_t *u, uint32_t n, unsigned order, unsigned porder,
                      const uint8_t *params)
{
    put(w, (0x08 | order) << 1, 8); /* 0, type 001xxx, no wasted bits */
    for (unsigned i = 0; i < order; i++) {
        put(w, (uint16_t)x[i], 16); /* the warm-up samples, as they are */
    }
    put(w, 0, 2); /* Rice, 4-bit parameters */
    put(w, porder, 4);
    const uint32_t part = n >> porder;
    uint32_t i          = order;
    for (uint32_t p = 0; p < (1u << porder); p++) {
        const unsigned k = params[p];
        put(w, k, 4);
        for (const uint32_t end = (p + 1) * part; i < end; i++) {
            put_rice(w, u[i], k);
        }
    }
}

size_t flacenc_frame(flacenc_t *e, const int16_t *pcm, uint8_t *out, size_t cap)
{
    const uint32_t n = flacenc_next(e);
    if (n == 0 || out == NULL || cap < FLACENC_FRAME_MAX(n)) {
        return 0;
    }
    const int16_t *x = pcm + e->done;

    /* The header (9.1) */
    bits_t w = {.p = out, .cap = cap};
    put(&w, 0xFFF8, 16); /* sync, fixed block size */
    const bool odd = n != FLACENC_BLOCK;
    put(&w, odd ? 7 : 12, 4); /* 12: 4096; 7: n - 1 in 16 bits below */
    const unsigned rc = rate_code(e->rate);
    put(&w, rc, 4);
    put(&w, 0, 4); /* mono */
    put(&w, 4, 3); /* 16 bits a sample */
    put(&w, 0, 1);
    put_utf8(&w, e->frame);
    if (odd) {
        put(&w, n - 1, 16);
    }
    put(&w, crc8(out, w.pos), 8);
    const size_t head = w.pos; /* the header is whole bytes */

    /* All one value: a constant subframe (9.2.3) */
    bool same = true;
    for (uint32_t i = 1; i < n && same; i++) {
        same = x[i] == x[0];
    }

    unsigned order = 0, porder = 0;
    uint8_t params[1u << FLACENC_MAX_PORDER];
    bool fixed = false;
    if (same) {
        put(&w, 0, 8);
        put(&w, (uint16_t)x[0], 16);
    } else if (n > 4) {
        order = best_order(x, n);

        /* Its residual, and the sums in the most partitions allowed: n splits
         * into them evenly, and the first holds more than the warm-up. */
        unsigned top = 0;
        while (top < FLACENC_MAX_PORDER && (n % (2u << top)) == 0 && (n >> (top + 1)) > order) {
            top++;
        }
        uint64_t psum[1u << FLACENC_MAX_PORDER];
        residual(x, n, order, e->u, 1u << top, psum);
        /* Each partition order from the most down, merging pairs; the
         * cheapest by the estimate wins. */
        uint64_t best = UINT64_MAX;
        for (int po = (int)top;; po--) {
            const uint32_t count = 1u << po, size = n >> po;
            uint64_t bits = 0;
            uint8_t k[1u << FLACENC_MAX_PORDER];
            for (uint32_t p = 0; p < count; p++) {
                uint64_t b;
                k[p] = (uint8_t)rice_param(psum[p], p == 0 ? size - order : size, &b);
                bits += 4 + b;
            }
            if (bits < best) {
                best   = bits;
                porder = (unsigned)po;
                memcpy(params, k, count);
            }
            if (po == 0) {
                break;
            }
            for (uint32_t p = 0; p < count / 2; p++) {
                psum[p] = psum[2 * p] + psum[2 * p + 1];
            }
        }
        /* Against the samples as they are: 16 bits each */
        fixed = best + 6 + 16u * order < 16u * n;
    }

    if (fixed) {
        /* Smaller than verbatim, its pad byte included, or verbatim it is:
         * the estimate can be a little off. */
        bits_t try = w;
        try.cap = head + 2 * (size_t)n;
        put_fixed(&try, x, e->u, n, order, porder, params);
        if (!try.over) {
            w     = try;
            w.cap = cap;
        } else {
            fixed = false;
        }
    }
    if (!same && !fixed) {
        w.pos = head, w.bits = 0, w.acc = 0;
        put(&w, 0x01 << 1, 8); /* verbatim (9.2.4) */
        for (uint32_t i = 0; i < n; i++) {
            put(&w, (uint16_t)x[i], 16);
        }
    }
    pad(&w);
    const uint16_t c = crc16(out, w.pos);
    put(&w, c >> 8, 8);
    put(&w, c & 0xFF, 8);
    if (w.over) {
        return 0; /* cannot happen with cap checked above */
    }
    e->done += n;
    e->frame++;
    return w.pos;
}
