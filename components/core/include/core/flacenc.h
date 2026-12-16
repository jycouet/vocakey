/* FLAC, lossless, for the clip's upload: the same samples in about half the
 * bytes, which a slow or lossy Wi-Fi link sends in about half the time.
 *
 * A small encoder of the format's simplest tools (RFC 9639): each frame of
 * FLACENC_BLOCK samples is stored as one constant, as FLAC's fixed predictor
 * of order 0 to 4 with its residual Rice-coded in up to 2^FLACENC_MAX_PORDER
 * partitions, or as it is (verbatim), whichever is smallest. No LPC, no MD5
 * (the STREAMINFO block says "not computed", which the format allows). Mono,
 * 16-bit: what the device records.
 *
 * A stream is the header (flacenc_begin()) and then each frame in turn
 * (flacenc_frame()), so it can be sent as it is encoded: a frame needs only
 * its own samples, and nothing written is ever changed afterwards. The
 * length of the whole is not known until the last frame, but it is never more
 * than flacenc_bound(): a frame is never larger than its samples stored as
 * they are, plus its framing.
 *
 * Pure: host-tested (test/host/test_flacenc.c), decoded there by ffmpeg when
 * it is installed (flac_interop.py), and by the VocaKey server's decoder
 * (web/src/lib/server/stt/flac.ts). State is the caller's (flacenc_t, 16 KB);
 * the encoder allocates nothing and takes under 1 KB of stack. */
#pragma once

#include <stdbool.h>
#include <stddef.h>
#include <stdint.h>

#define FLACENC_BLOCK       4096 /* samples in every frame but the last */
#define FLACENC_MAX_PORDER  6    /* up to 64 Rice partitions in a frame */
#define FLACENC_HEADER_SIZE 42   /* "fLaC" and the STREAMINFO block */
/* A frame's header (16 bytes at most), its subframe's (1), its samples as
 * they are (2 each), and its CRC-16 (2). */
#define FLACENC_FRAME_MAX(n) (2 * (size_t)(n) + 19)

/* 16 KB, nearly all of it the frame's residual: the caller keeps it in
 * PSRAM on the device. */
typedef struct {
    uint32_t rate;   /* samples a second */
    uint32_t total;  /* in the stream */
    uint32_t done;   /* encoded so far */
    uint32_t frame;  /* the next frame's number */
    uint32_t block;  /* samples per frame: FLACENC_BLOCK, or the whole stream if shorter */
    uint32_t u[FLACENC_BLOCK]; /* the frame's residual, folded: worked out once, written once */
} flacenc_t;

/* Starts a stream of `total` samples at `rate` and writes its header,
 * FLACENC_HEADER_SIZE bytes, into `out`. False (nothing written) for a rate
 * FLAC cannot say (0, or over 655,350 Hz), or fewer than 16 samples. */
bool flacenc_begin(flacenc_t *e, uint32_t rate, uint32_t total, uint8_t out[FLACENC_HEADER_SIZE]);

/* Encodes the next frame. `pcm` is the whole stream's samples, the same
 * pointer every call: the frame takes its own from where the last one ended.
 * Writes the frame into `out` and returns its length; 0 once every sample is
 * encoded, or if `cap` is less than FLACENC_FRAME_MAX() of the frame's
 * samples (FLACENC_FRAME_MAX(FLACENC_BLOCK) is always enough). */
size_t flacenc_frame(flacenc_t *e, const int16_t *pcm, uint8_t *out, size_t cap);

/* The samples flacenc_frame() would encode next: 0 once all are. */
uint32_t flacenc_next(const flacenc_t *e);

/* The most bytes a stream of `total` samples can take, header included. */
size_t flacenc_bound(uint32_t total);

/* CRC-16 by byte, polynomial 0x8005 (flacenc.c): for the host test. */
extern const uint16_t flacenc_crc16_table[256];
