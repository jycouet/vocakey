#include "core/stayoff.h"
#include "test_util.h"

/* A board with a battery, switched off by holding PWR, that has just been plugged in: what it shows (the owner's,
 * 22 December 2026: 0x20 = 0x04) */
static const stayoff_t PLUGGED = {
    .power_on = true, .switched_on = true, .pmic_on = 0x04, .battery = true, .left = 0x5A, .own = 0x5A};

TEST_MAIN("stayoff", {
    stayoff_t in = PLUGGED;
    CHECK(stayoff(&in));

    /* --- the cable's doing, minutes later: a flat battery charged past 3.3 V --- */
    in.pmic_on = 0x08;
    CHECK(stayoff(&in));
    in.pmic_on = 0x0C;
    CHECK(stayoff(&in));

    /* --- every value of 0x20: off for the cable, on whenever the key had a part in it --- */
    for (int on = 0; on < 256; on++) {
        in.pmic_on = (uint8_t)on;
        CHECK_EQ_INT(stayoff(&in), (on & 0x0C) != 0 && (on & 0x01) == 0);
    }

    /* --- it was on: a crash, a watchdog, a flash. 0x20 then still names the power-on before --- */
    in = PLUGGED, in.power_on = false;
    CHECK(!stayoff(&in));
    in = PLUGGED, in.switched_on = false;
    CHECK(!stayoff(&in));

    /* --- no battery: the cable is its only switch --- */
    in = PLUGGED, in.battery = false;
    CHECK(!stayoff(&in));

    /* --- the chip has been without power, or has never seen VocaKey --- */
    in = PLUGGED, in.left = 0;
    CHECK(!stayoff(&in));
    /* --- the first start of new firmware, flashed through BOOT and the cable --- */
    in = PLUGGED, in.left = 0x5B;
    CHECK(!stayoff(&in));
    /* --- a mark of 0 is none, whoever asks --- */
    in = PLUGGED, in.left = in.own = 0;
    CHECK(!stayoff(&in));

    /* --- the mark: never 0 --- */
    const uint8_t sha[4] = {0x9C, 1, 2, 3};
    const uint8_t zero_first[4] = {0, 0, 0x37, 3};
    const uint8_t zeros[4] = {0};
    CHECK_EQ_INT(stayoff_mark(sha, sizeof(sha)), 0x9C);
    CHECK_EQ_INT(stayoff_mark(zero_first, sizeof(zero_first)), 0x37);
    CHECK_EQ_INT(stayoff_mark(zeros, sizeof(zeros)), 1);
    CHECK_EQ_INT(stayoff_mark(sha, 0), 1);
})
