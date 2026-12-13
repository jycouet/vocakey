/* Wi-Fi's listen interval: how many beacons apart the station tells the
 * access point it may listen, in the request that joins it (802.11's Listen
 * Interval field, in beacon intervals). The access point holds what it has
 * for a dozing station at least that long, and may refuse a number it finds
 * too large (status 51). The quiet listens that far apart (sleepgate.h,
 * main/net_wifi.c), so the number said and the number slept are one: it can
 * only change by joining again.
 *
 * This is the rule for giving a long one up. The station says the number it
 * was built with (CONFIG_VOCAKEY_QUIET_LISTEN_BEACONS) until this network
 * shows it cannot take it, and LISTEN_SAFE from then on: until the next
 * restart, or other credentials, when the caller zeroes the record. Two things
 * show it:
 *
 *   - LISTEN_REFUSALS associations refused with the long number said, and
 *     no address between them. ESP-IDF reports status 51 as it reports
 *     nearly every refusal (WIFI_REASON_ASSOC_FAIL), so the reason cannot be
 *     told apart, and one refusal is ordinary: an access point that still
 *     holds the association of a board that went away without a word
 *     refuses the first request (main/net_wifi.c). A second one is not.
 *   - LISTEN_DROPS links lost while the station listened that far apart,
 *     within LISTEN_DROPS_S. A beacon timeout counts, also one the link
 *     survives; so does the access point sending the station away (a key
 *     exchange it gave up on looks like that). One alone is an access point
 *     restarted, or a walk out of range. A timeout and the disconnection it
 *     ends in are one loss: what comes within LISTEN_DROP_APART_S of the last
 *     one counted is not counted again.
 *
 * Wrong either way costs little: a link that keeps dropping is rejoined each
 * time, and a network given up on without cause has the station listen as
 * often as it did before any of this. */
#pragma once

#include <stdbool.h>
#include <stdint.h>

#define LISTEN_SAFE 3 /* what ESP-IDF says by itself, and what this firmware said before */
#define LISTEN_REFUSALS 2
#define LISTEN_DROPS 3
#define LISTEN_DROPS_S (3 * 3600)
#define LISTEN_DROP_APART_S 30

/* Zeroed: nothing has gone wrong on this network. */
typedef struct {
    bool safe;                       /* given up: LISTEN_SAFE from here on */
    uint8_t refusals;                /* associations refused since the last address, the long number said */
    uint8_t drops;                   /* how many of at_s are set */
    uint32_t at_s[LISTEN_DROPS - 1]; /* when the last links were lost, the oldest first */
} listen_t;

/* What to tell the access point at the next association. `want`: the number
 * the quiet is to listen at; under 2 the quiet listens to every beacon, and
 * the access point is told ESP-IDF's own number. */
unsigned listen_announce(const listen_t *l, unsigned want);

/* The access point refused an association (not: did not answer, or failed
 * the password). True if this gives the long number up: the next association
 * says LISTEN_SAFE. */
bool listen_refused(listen_t *l, unsigned want);

/* A link that had an address was lost, or went without a beacon for the
 * driver's timeout, while the station listened at the interval it had said
 * (not while it listened to every beacon, and not when the station left by
 * itself). now_s: seconds since the start. True if this gives the long number
 * up: the caller joins again, saying LISTEN_SAFE. */
bool listen_dropped(listen_t *l, unsigned want, uint32_t now_s);

/* The station has an address: the refusals before it were not about the
 * number. */
void listen_joined(listen_t *l);
