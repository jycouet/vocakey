/* Plugged in while it was switched off: does the board charge, or start?
 *
 * The AXP2101 switches the board on when USB power arrives. Which events do
 * that is set in the chip at its factory ("by customization", datasheet
 * 6.5.4.2): no register turns it off. So the firmware starts, and if nothing
 * but the cable started it, it shows the charging screen and nothing else of
 * VocaKey runs until PWR is pressed (main/charge.h).
 *
 * VocaKey starts right away unless all of this holds:
 *
 *   - The start is a power-on, by the ESP32-S3's word and by the AXP2101's
 *     mark (core/resetwhy.h). After a crash, a watchdog or a flash VocaKey was
 *     running, and is to run again.
 *   - The cable did it: 0x20 names USB power, or a battery charged past
 *     3.3 V, which is the cable's doing some minutes later (a flat battery).
 *     And it does not name the PWR key.
 *   - There is a battery. Without one the cable is the only switch there is,
 *     and there is nothing to charge.
 *   - This very image has started before. The first start of new firmware is
 *     always VocaKey, however it was flashed: in the bootloader entered by
 *     holding BOOT while the cable went in, the last power-on was the
 *     cable's, and an install is to end with VocaKey on the screen. (The
 *     same image again, flashed that way, is not told from a cable: the board
 *     then charges, and says to press PWR.)
 *
 * Pure: no hardware in here. */
#pragma once

#include <stdbool.h>
#include <stdint.h>

#ifdef __cplusplus
extern "C" {
#endif

typedef struct {
    bool power_on;    /* the ESP32-S3 gives a power-on as the reason of this start */
    bool switched_on; /* the AXP2101 has switched the board on since the firmware last started (pmic.h) */
    uint8_t pmic_on;  /* what for: its register 0x20 */
    bool battery;     /* it sees a battery */
    bool first_start; /* this image has never started on this board before */
} chargemode_t;

bool chargemode(const chargemode_t *in);

#ifdef __cplusplus
}
#endif
