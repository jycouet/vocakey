/* When the Bluetooth stack runs.
 *
 * The Bluetooth controller keeps the chip's 40 MHz crystal powered through
 * every light sleep for as long as it is initialised: the crystal is its
 * sleep clock (the board has no 32 kHz one), and ESP-IDF asks for it when the
 * controller is initialised and lets go of it when it is deinitialised, not
 * when the last connection closes. At the cable that crystal is 18 mW of the
 * dark board's draw (docs/hardware.md). So Bluetooth switched off in the
 * settings is the whole stack down, the NimBLE host and then the controller,
 * and switched on again is both brought up as at power-on:
 *
 *   - down, and the switch goes on: a start;
 *   - up, and the switch goes off: a stop. One that fails leaves the stack
 *     up and silent, which is what the switch did before it shut anything
 *     down, and the next "off" tries again;
 *   - up, and the switch goes on: nothing to bring up, it advertises.
 *
 * The controller's memory is given back to the heap, never released for good
 * (esp_bt_controller_mem_release() cannot be undone), so a start can always
 * follow a stop. The pairings are in flash, and neither touches them.
 *
 * A start takes internal RAM, the pool this board runs out of first. It is
 * not tried without room for it (btstack_room), and one that was not tried,
 * or that failed, is tried again for as long as the switch stays on: after
 * 1 s, then twice as long each time, 32 s at most. A person at the switch
 * does not wait for that.
 *
 * Pure; main/ble_kbd.c does what this says, and holds the locks. */
#pragma once

#include <stdbool.h>
#include <stddef.h>
#include <stdint.h>

#ifdef __cplusplus
extern "C" {
#endif

/* Zeroed: down, never started, no failure. */
typedef struct {
    bool up;       /* the controller and the host are running */
    bool begun;    /* they have run at least once since power-on */
    uint8_t fails; /* starts in a row that failed or were not tried for lack of room */
} btstack_rec_t;

typedef enum {
    BTSTACK_KEEP,      /* down and to stay down */
    BTSTACK_START,     /* bring the controller and the host up */
    BTSTACK_STOP,      /* take the host and the controller down */
    BTSTACK_ADVERTISE, /* up already: only say so again on the air */
} btstack_act_t;

/* The switch was thrown to `want`, or is told again where it stands. */
btstack_act_t btstack_switch(const btstack_rec_t *r, bool want);

/* A look from whoever tries again: the switch is on, the stack is down
 * because its last start failed, and the wait after that failure is over
 * (`waited`). */
bool btstack_retry_due(const btstack_rec_t *r, bool want, bool waited);

/* Whether a start may be tried with this much of the internal heap free, in
 * all and in one piece. A start takes 34 KB of it (measured on the board:
 * the boot log's "Bluetooth took N KB internal"), in pieces of which the
 * largest known are three tasks' stacks of about 4 KB. Tried with less than
 * it takes, it fails half way through, inside ESP-IDF's controller or host;
 * tried with just enough, it leaves the rest of the firmware none. So: what
 * it takes and about as much again left over, and two stacks' worth in one
 * piece. The board has over 190 KB free when Bluetooth starts at power-on
 * (the same boot log), and with Bluetooth up its lowest after uploads is
 * 104 KB (PERF_REPORT.md): the floor is for the day something else has eaten
 * the heap. */
#define BTSTACK_COST       (34u * 1024)
#define BTSTACK_ROOM_FREE  (64u * 1024)
#define BTSTACK_ROOM_BLOCK (8u * 1024)
bool btstack_room(size_t free_bytes, size_t largest_block);

/* A start was tried, or not tried for lack of room (`ok` false). Returns how
 * long to wait before the next try, in ms: 0 after one that worked. */
uint32_t btstack_started(btstack_rec_t *r, bool ok);

/* A stop was tried. `ok`: both are down. */
void btstack_stopped(btstack_rec_t *r, bool ok);

/* The end of the pairing window as a start finds it. The window opens for
 * `window_us` when the stack first comes up after power-on. A later start is
 * not a power-on: it leaves the window where it was (`until_us`), open or
 * shut, or throwing the switch off and on would let a new computer pair. */
int64_t btstack_pair_until(const btstack_rec_t *r, int64_t now_us, int64_t until_us, int64_t window_us);

#ifdef __cplusplus
}
#endif
