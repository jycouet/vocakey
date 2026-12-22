/* Plugged in while it was switched off: does the board stay off?
 *
 * The AXP2101 switches the board on when USB power arrives. Which events do
 * that is set in the chip at its factory ("by customization", datasheet
 * 6.5.4.2): no register turns it off. So the firmware starts, sees that
 * nothing but the cable started it, and has the chip switch the board off
 * again before the screen has lit (main/pmic.c, pmic_stay_off()). The battery
 * charges all the same, and the PWR key switches the board on as ever, with
 * the cable in too.
 *
 * It must be sure, because a board that switches itself off by mistake looks
 * broken. It stays on unless all of this holds:
 *
 *   - The start is a power-on, by the ESP32-S3's word and by the AXP2101's
 *     mark (core/resetwhy.h). After a crash, a watchdog or a flash the board
 *     was on, and stays on.
 *   - The cable did it: 0x20 names USB power, or a battery charged past
 *     3.3 V, which is the cable's doing some minutes later (a flat battery on
 *     a board that stayed off). And it does not name the PWR key.
 *   - There is a battery. Without one the cable is the only switch there is.
 *   - This very firmware ran before, and the AXP2101 has had power ever
 *     since: every start leaves the firmware's own byte (stayoff_mark()) in
 *     one of the chip's spare registers, which it forgets once battery and
 *     USB are both gone. So the first start of new firmware stays on, however
 *     it was flashed: in the bootloader entered by holding BOOT while the
 *     cable went in, the last power-on was the cable's too, and an install
 *     that ends with a dark screen looks failed. So does a board whose
 *     battery went so flat that the chip lost power, or has none: the cable
 *     starts it, as it always did.
 *
 * Pure: no hardware in here. */
#pragma once

#include <stdbool.h>
#include <stddef.h>
#include <stdint.h>

#ifdef __cplusplus
extern "C" {
#endif

typedef struct {
    bool power_on;    /* the ESP32-S3 gives a power-on as the reason of this start */
    bool switched_on; /* the AXP2101 has switched the board on since the firmware last started (pmic.h) */
    uint8_t pmic_on;  /* what for: its register 0x20 */
    bool battery;     /* it sees a battery */
    uint8_t left;     /* the byte the firmware that ran last left in it; 0: none */
    uint8_t own;      /* this firmware's (stayoff_mark()) */
} stayoff_t;

bool stayoff(const stayoff_t *in);

/* A firmware's byte: from the hash of its image, and never 0. Two images
 * share one once in 255 times: the first start after such a flash can then
 * end switched off, and a press of PWR puts it right. */
uint8_t stayoff_mark(const uint8_t *sha, size_t len);

#ifdef __cplusplus
}
#endif
