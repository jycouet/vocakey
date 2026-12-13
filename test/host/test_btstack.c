#include "core/btstack.h"
#include "test_util.h"

#define KB 1024u

TEST_MAIN("btstack", {
    /* --- the switch: every pair of (running, wanted) --- */
    {
        btstack_rec_t r = {0};
        CHECK_EQ_INT(btstack_switch(&r, false), BTSTACK_KEEP);  /* off at power-on: nothing is started */
        CHECK_EQ_INT(btstack_switch(&r, true), BTSTACK_START);
        r.up = true;
        CHECK_EQ_INT(btstack_switch(&r, false), BTSTACK_STOP);  /* off means down, not merely silent */
        CHECK_EQ_INT(btstack_switch(&r, true), BTSTACK_ADVERTISE);
        /* Neither how often it failed nor whether it ever ran changes what the switch does */
        for (unsigned fails = 0; fails < 4; fails++) {
            for (int begun = 0; begun < 2; begun++) {
                btstack_rec_t q = {.up = false, .begun = begun, .fails = (uint8_t)fails};
                CHECK_EQ_INT(btstack_switch(&q, true), BTSTACK_START); /* a person at the switch does not wait */
                CHECK_EQ_INT(btstack_switch(&q, false), BTSTACK_KEEP);
                q.up = true;
                CHECK_EQ_INT(btstack_switch(&q, false), BTSTACK_STOP);
                CHECK_EQ_INT(btstack_switch(&q, true), BTSTACK_ADVERTISE);
            }
        }
    }

    /* --- off and on again, any number of times: each stop is followed by a start, never by nothing --- */
    {
        btstack_rec_t r = {0};
        for (int cycle = 0; cycle < 10; cycle++) {
            CHECK_EQ_INT(btstack_switch(&r, true), BTSTACK_START);
            CHECK_EQ_INT(btstack_started(&r, true), 0);
            CHECK(r.up && r.begun && r.fails == 0);
            CHECK_EQ_INT(btstack_switch(&r, false), BTSTACK_STOP);
            btstack_stopped(&r, true);
            CHECK(!r.up && r.begun);
            CHECK_EQ_INT(btstack_switch(&r, false), BTSTACK_KEEP);
        }
    }

    /* --- a stop that failed: the stack is still up (silent), and the next "off" tries again --- */
    {
        btstack_rec_t r = {0};
        (void)btstack_started(&r, true);
        btstack_stopped(&r, false);
        CHECK(r.up);
        CHECK_EQ_INT(btstack_switch(&r, false), BTSTACK_STOP);
        CHECK_EQ_INT(btstack_switch(&r, true), BTSTACK_ADVERTISE); /* nothing to bring up: it only speaks again */
        btstack_stopped(&r, true);
        CHECK(!r.up);
    }

    /* --- a start that failed: tried again after 1 s, then twice as long each time, 32 s at most --- */
    {
        btstack_rec_t r = {0};
        static const uint32_t want[] = {1000, 2000, 4000, 8000, 16000, 32000, 32000, 32000};
        for (unsigned i = 0; i < sizeof(want) / sizeof(want[0]); i++) {
            CHECK_EQ_INT(btstack_started(&r, false), want[i]);
            CHECK(!r.up && !r.begun);
            CHECK_EQ_INT(r.fails, i + 1);
        }
        /* However often: the count stops, the wait stays */
        for (int i = 0; i < 1000; i++) {
            CHECK_EQ_INT(btstack_started(&r, false), 32000);
        }
        CHECK_EQ_INT(r.fails, 255);
        /* One that works ends it, and a failure after that starts at 1 s again */
        CHECK_EQ_INT(btstack_started(&r, true), 0);
        CHECK(r.up && r.begun && r.fails == 0);
        btstack_stopped(&r, true);
        CHECK_EQ_INT(btstack_started(&r, false), 1000);
        /* Switched off meanwhile: the next "on" starts at 1 s again too */
        (void)btstack_started(&r, false);
        btstack_stopped(&r, true);
        CHECK_EQ_INT(r.fails, 0);
        CHECK_EQ_INT(btstack_started(&r, false), 1000);
    }

    /* --- the retry: only a failed start, only while the switch is on, only once the wait is over --- */
    {
        btstack_rec_t r = {0};
        CHECK(!btstack_retry_due(&r, true, true));  /* never started and never failed: the switch starts it, not this */
        CHECK(!btstack_retry_due(&r, false, true));
        (void)btstack_started(&r, false);
        CHECK(btstack_retry_due(&r, true, true));
        CHECK(!btstack_retry_due(&r, true, false)); /* the wait is not over */
        CHECK(!btstack_retry_due(&r, false, true)); /* switched off meanwhile */
        (void)btstack_started(&r, true);
        CHECK(!btstack_retry_due(&r, true, true));  /* up: nothing to try */
        btstack_stopped(&r, true);
        CHECK(!btstack_retry_due(&r, true, true));  /* down by the switch, not by a failure */
        /* Every record: due exactly when wanted, down, failed and waited */
        for (int up = 0; up < 2; up++) {
            for (unsigned fails = 0; fails < 3; fails++) {
                for (int want = 0; want < 2; want++) {
                    for (int waited = 0; waited < 2; waited++) {
                        const btstack_rec_t q = {.up = up, .fails = (uint8_t)fails};
                        CHECK_EQ_INT(btstack_retry_due(&q, want, waited), want && !up && fails > 0 && waited);
                    }
                }
            }
        }
    }

    /* --- room: both the whole and the largest piece --- */
    CHECK(btstack_room(BTSTACK_ROOM_FREE, BTSTACK_ROOM_BLOCK));
    CHECK(!btstack_room(BTSTACK_ROOM_FREE - 1, BTSTACK_ROOM_BLOCK));
    CHECK(!btstack_room(BTSTACK_ROOM_FREE, BTSTACK_ROOM_BLOCK - 1));
    CHECK(!btstack_room(0, 0));
    CHECK(!btstack_room(4096 * KB, 4 * KB)); /* plenty, in crumbs */
    CHECK(!btstack_room(40 * KB, 40 * KB));  /* enough for the start alone, in one piece: nothing left over */
    /* The board as measured, with Bluetooth down: 192 KB and more free at power-on (the boot log: 158 KB left
     * after the 34 KB it took, the largest block 84 KB or more). With it up, 104 KB at a dictation's lowest
     * (PERF_REPORT.md), so 138 KB with it down. A start is refused at none of them */
    CHECK(btstack_room(192 * KB, 84 * KB));
    CHECK(btstack_room(138 * KB, 31 * KB));
    /* The floor is what a start takes and nearly as much again */
    CHECK(BTSTACK_ROOM_FREE >= BTSTACK_COST + 28 * KB);
    CHECK(BTSTACK_ROOM_BLOCK >= 2 * 4096);

    /* --- the pairing window: opened by the first start since power-on, left alone by every later one --- */
    {
        const int64_t win = 180 * 1000000LL;
        btstack_rec_t r = {0};
        /* Off at power-on and switched on an hour later: the window opens then, as it always did */
        const int64_t t0 = 3600 * 1000000LL;
        int64_t until = btstack_pair_until(&r, t0, 0, win);
        CHECK(until == t0 + win);
        (void)btstack_started(&r, true);
        /* Off and on inside the window: it ends when it would have */
        btstack_stopped(&r, true);
        CHECK(btstack_pair_until(&r, t0 + 60 * 1000000LL, until, win) == until);
        /* Off and on after it shut: it stays shut, so the switch is no way to pair a new computer */
        const int64_t late = t0 + 2 * win;
        CHECK(btstack_pair_until(&r, late, until, win) == until);
        CHECK(btstack_pair_until(&r, late, until, win) < late);
        /* A window opened on purpose (Pair a computer) and still open across an off and on: kept as well */
        until = late + win;
        CHECK(btstack_pair_until(&r, late + 1000000, until, win) == until);
        /* A first start that failed is not a start: the one that works opens the window */
        btstack_rec_t f = {0};
        (void)btstack_started(&f, false);
        CHECK(btstack_pair_until(&f, 5000000, 0, win) == 5000000 + win);
    }
})
