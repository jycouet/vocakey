#include "core/chargemode.h"
#include "test_util.h"

/* A board with a battery, switched off by holding PWR, that has just been plugged in: what the owner's shows
 * (22 December 2026: 0x20 = 0x04) */
static const chargemode_t PLUGGED = {.power_on = true, .switched_on = true, .pmic_on = 0x04, .battery = true};

TEST_MAIN("chargemode", {
    chargemode_t in = PLUGGED;
    CHECK(chargemode(&in));

    /* --- every value of 0x20: charging for the cable (USB power, or the battery it charged past 3.3 V), VocaKey
     * whenever the key had a part in it --- */
    for (int on = 0; on < 256; on++) {
        in.pmic_on = (uint8_t)on;
        CHECK_EQ_INT(chargemode(&in), (on & 0x0C) != 0 && (on & 0x01) == 0);
    }

    /* --- VocaKey was running: a crash, a watchdog, a flash. 0x20 then still names the power-on before --- */
    in = PLUGGED, in.power_on = false;
    CHECK(!chargemode(&in));
    in = PLUGGED, in.switched_on = false;
    CHECK(!chargemode(&in));

    /* --- no battery: the cable is its only switch --- */
    in = PLUGGED, in.battery = false;
    CHECK(!chargemode(&in));

    /* --- the first start of new firmware, flashed through BOOT and the cable --- */
    in = PLUGGED, in.first_start = true;
    CHECK(!chargemode(&in));
})
