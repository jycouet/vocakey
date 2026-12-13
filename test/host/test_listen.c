#include "core/listen.h"
#include "test_util.h"

enum { LONG = 10, HOUR = 3600 };

/* main/net_wifi.c, as far as this rule goes: a station that joins saying
 * listen_announce(), against an access point that refuses a number above
 * `most`. Returns the number that got in, and in *tries how many requests it
 * took; 0 if `limit` requests were all refused. */
static unsigned join(listen_t *l, unsigned want, unsigned most, unsigned limit, unsigned *tries)
{
    for (*tries = 1; *tries <= limit; (*tries)++) {
        const unsigned said = listen_announce(l, want);
        if (said <= most) {
            listen_joined(l);
            return said;
        }
        (void)listen_refused(l, want);
    }
    return 0;
}

TEST_MAIN("listen", {
    listen_t l = {0};
    unsigned tries;

    /* --- what is said --- */
    CHECK_EQ_INT(listen_announce(&l, LONG), LONG);
    CHECK_EQ_INT(listen_announce(&l, 5), 5);
    CHECK_EQ_INT(listen_announce(&l, LISTEN_SAFE), LISTEN_SAFE);
    CHECK_EQ_INT(listen_announce(&l, 2), 2);
    /* The quiet at every beacon: ESP-IDF's own number, as when the field is left alone */
    CHECK_EQ_INT(listen_announce(&l, 1), LISTEN_SAFE);
    CHECK_EQ_INT(listen_announce(&l, 0), LISTEN_SAFE);
    /* Given up: the safe number in place of a longer one, and a shorter one as it was */
    l.safe = true;
    CHECK_EQ_INT(listen_announce(&l, LONG), LISTEN_SAFE);
    CHECK_EQ_INT(listen_announce(&l, 4), LISTEN_SAFE);
    CHECK_EQ_INT(listen_announce(&l, LISTEN_SAFE), LISTEN_SAFE);
    CHECK_EQ_INT(listen_announce(&l, 2), 2);
    CHECK_EQ_INT(listen_announce(&l, 0), LISTEN_SAFE);

    /* --- refused --- */
    /* An access point that takes any number: the first request */
    l = (listen_t){0};
    CHECK_EQ_INT(join(&l, LONG, 65535, 5, &tries), LONG);
    CHECK_EQ_INT(tries, 1);
    CHECK(!l.safe);
    /* One that takes 5 at most: two refusals, then in with the safe number, and it stays */
    l = (listen_t){0};
    CHECK_EQ_INT(join(&l, LONG, 5, 5, &tries), LISTEN_SAFE);
    CHECK_EQ_INT(tries, LISTEN_REFUSALS + 1);
    CHECK(l.safe);
    CHECK_EQ_INT(join(&l, LONG, 5, 5, &tries), LISTEN_SAFE);
    CHECK_EQ_INT(tries, 1);
    /* One that refuses whatever is said (another reason): the safe number from the third, and no more is counted */
    l = (listen_t){0};
    CHECK_EQ_INT(join(&l, LONG, 0, 5, &tries), 0);
    CHECK(l.safe);
    CHECK_EQ_INT(l.refusals, LISTEN_REFUSALS);
    /* One refusal, then in (the access point still held an old association): nothing is given up, and the next
     * single refusal, after an address, is the first again */
    l = (listen_t){0};
    CHECK(!listen_refused(&l, LONG));
    listen_joined(&l);
    CHECK_EQ_INT(l.refusals, 0);
    CHECK(!listen_refused(&l, LONG));
    CHECK(!l.safe);
    CHECK_EQ_INT(listen_announce(&l, LONG), LONG);
    CHECK(listen_refused(&l, LONG)); /* the second with no address between: now */
    CHECK(l.safe);
    /* The safe number, or a shorter one, refused: nothing to give up */
    for (unsigned want = 0; want <= LISTEN_SAFE; want++) {
        l = (listen_t){0};
        for (int i = 0; i < 10; i++) {
            CHECK(!listen_refused(&l, want));
        }
        CHECK(!l.safe);
        CHECK_EQ_INT(l.refusals, 0);
    }
    /* A number just above it counts */
    l = (listen_t){0};
    CHECK(!listen_refused(&l, LISTEN_SAFE + 1));
    CHECK(listen_refused(&l, LISTEN_SAFE + 1));

    /* --- links lost --- */
    /* Three in the window: the third gives it up */
    l = (listen_t){0};
    CHECK(!listen_dropped(&l, LONG, 1000));
    CHECK(!listen_dropped(&l, LONG, 1000 + HOUR));
    CHECK(!l.safe);
    CHECK(listen_dropped(&l, LONG, 1000 + 2 * HOUR));
    CHECK(l.safe);
    CHECK_EQ_INT(listen_announce(&l, LONG), LISTEN_SAFE);
    /* ...and nothing counts after that */
    CHECK(!listen_dropped(&l, LONG, 1000 + 3 * HOUR));
    CHECK(!listen_refused(&l, LONG));
    /* From the very start (0 s is a time like any other) */
    l = (listen_t){0};
    CHECK(!listen_dropped(&l, LONG, 0));
    CHECK(!listen_dropped(&l, LONG, 60));
    CHECK(listen_dropped(&l, LONG, 120));
    /* The third a second too late: the window slides, and the next one inside it of the last two does it */
    l = (listen_t){0};
    CHECK(!listen_dropped(&l, LONG, 100));
    CHECK(!listen_dropped(&l, LONG, 100 + 2 * HOUR));
    CHECK(!listen_dropped(&l, LONG, 100 + LISTEN_DROPS_S));
    CHECK(!l.safe);
    CHECK(listen_dropped(&l, LONG, 100 + 4 * HOUR)); /* 2 h, 3 h and 4 h after the first */
    /* The last second of the window */
    l = (listen_t){0};
    CHECK(!listen_dropped(&l, LONG, 100));
    CHECK(!listen_dropped(&l, LONG, 200));
    CHECK(listen_dropped(&l, LONG, 100 + LISTEN_DROPS_S - 1));
    /* One a day (an access point restarted every night) never does */
    l = (listen_t){0};
    for (uint32_t day = 0; day < 400; day++) {
        CHECK(!listen_dropped(&l, LONG, day * 24 * HOUR));
    }
    CHECK(!l.safe);
    /* A timeout, then the disconnection it ends in: one loss. And so three times over: still only three losses' worth
     * of patience, not six events' */
    l = (listen_t){0};
    CHECK(!listen_dropped(&l, LONG, 500));
    CHECK(!listen_dropped(&l, LONG, 505));
    CHECK_EQ_INT(l.drops, 1);
    CHECK(!listen_dropped(&l, LONG, 500 + LISTEN_DROP_APART_S - 1));
    CHECK_EQ_INT(l.drops, 1);
    CHECK(!listen_dropped(&l, LONG, 500 + LISTEN_DROP_APART_S));
    CHECK_EQ_INT(l.drops, 2);
    CHECK(!listen_dropped(&l, LONG, 500 + LISTEN_DROP_APART_S + 5));
    CHECK(!l.safe);
    CHECK(listen_dropped(&l, LONG, 500 + 2 * LISTEN_DROP_APART_S));
    /* The count of seconds wraps after 136 years; the differences still hold */
    l = (listen_t){0};
    CHECK(!listen_dropped(&l, LONG, UINT32_MAX - 100));
    CHECK(!listen_dropped(&l, LONG, UINT32_MAX - 50));
    CHECK(listen_dropped(&l, LONG, 100));
    /* The safe number, or a shorter one: nothing to give up, and nothing kept */
    for (unsigned want = 0; want <= LISTEN_SAFE; want++) {
        l = (listen_t){0};
        for (uint32_t t = 0; t < 10; t++) {
            CHECK(!listen_dropped(&l, want, t * 60));
        }
        CHECK(!l.safe);
        CHECK_EQ_INT(l.drops, 0);
    }
    /* An address in between changes nothing here: it is the link that is being judged */
    l = (listen_t){0};
    CHECK(!listen_dropped(&l, LONG, 10));
    listen_joined(&l);
    CHECK(!listen_dropped(&l, LONG, 100));
    listen_joined(&l);
    CHECK(listen_dropped(&l, LONG, 200));

    /* --- the two together --- */
    /* Refusals and losses are counted apart: one refusal and two losses give nothing up */
    l = (listen_t){0};
    CHECK(!listen_refused(&l, LONG));
    listen_joined(&l);
    CHECK(!listen_dropped(&l, LONG, 100));
    CHECK(!listen_dropped(&l, LONG, 200));
    CHECK(!listen_refused(&l, LONG));
    CHECK(!l.safe);
    /* Other credentials, or a restart: the caller zeroes it, and the long number is said again */
    l.safe = true;
    l      = (listen_t){0};
    CHECK_EQ_INT(listen_announce(&l, LONG), LONG);
})
