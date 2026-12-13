#include "core/pmicirq.h"
#include "test_util.h"

/* A stand-in for the AXP2101's six interrupt registers and its IRQ pin.
 *
 * The datasheet says a flag is set when "the events occur and their IRQ
 * enabled bits are set", and that the pin is then pulled down. It does not
 * say what a flag does once its source is switched off, and the one board
 * looked at had a flag set whose enable bit read 0 (0x4A bit 5). So the chip
 * is stood in for both ways, and the steps have to let the line go in each:
 *
 *   GATED_FLAG  a flag is set only while its source is enabled, and any flag
 *               that is set holds the line low, its source enabled or not.
 *               Switching sources off is then not enough: the flags must be
 *               cleared too, and after it.
 *   GATED_PIN   a flag is set whether its source is enabled or not, and the
 *               line is low while a flag of an enabled source is set. Here a
 *               flag can come back at any time, and must not matter.
 *
 * (A chip whose flags were set and whose pin was pulled with every source
 * off could not be kept quiet by anything done once at a start. The board
 * test in the pull request is what tells.) */
enum { GATED_FLAG, GATED_PIN };

enum { W_MAX = 16 };

typedef struct {
    int kind;
    uint8_t en[3], st[3];
    unsigned fail_read, fail_write; /* bit n: step n's read, or its write, fails */
    unsigned writes;
    uint8_t wreg[W_MAX], wval[W_MAX];
    bool stray; /* something outside the six registers was read or written */
} chip_t;

static chip_t chip(int kind, uint8_t e0, uint8_t e1, uint8_t e2, uint8_t s0, uint8_t s1, uint8_t s2)
{
    return (chip_t){.kind = kind, .en = {e0, e1, e2}, .st = {s0, s1, s2}};
}

/* The events of these sources happen (reg 0 to 2: 0x40/0x48 and so on). */
static void chip_event(chip_t *c, unsigned reg, uint8_t bits)
{
    c->st[reg] |= c->kind == GATED_FLAG ? (uint8_t)(bits & c->en[reg]) : bits;
}

static bool chip_low(const chip_t *c)
{
    for (unsigned i = 0; i < 3; i++) {
        if (c->kind == GATED_FLAG ? c->st[i] != 0 : (c->st[i] & c->en[i]) != 0) {
            return true;
        }
    }
    return false;
}

static bool chip_read(chip_t *c, uint8_t reg, uint8_t *v)
{
    if (reg >= 0x40 && reg <= 0x42) {
        *v = c->en[reg - 0x40];
    } else if (reg >= 0x48 && reg <= 0x4A) {
        *v = c->st[reg - 0x48];
    } else {
        c->stray = true;
        return false;
    }
    return true;
}

static void chip_write(chip_t *c, uint8_t reg, uint8_t v)
{
    if (c->writes < W_MAX) {
        c->wreg[c->writes] = reg;
        c->wval[c->writes] = v;
    }
    c->writes++;
    if (reg >= 0x40 && reg <= 0x42) {
        c->en[reg - 0x40] = v;
    } else if (reg >= 0x48 && reg <= 0x4A) {
        c->st[reg - 0x48] &= (uint8_t)~v; /* 1 clears, 0 leaves */
    } else {
        c->stray = true;
    }
}

static const unsigned IN_ORDER[PMICIRQ_STEPS]    = {0, 1, 2, 3, 4, 5};
static const unsigned FLAGS_FIRST[PMICIRQ_STEPS] = {3, 4, 5, 0, 1, 2};

/* What pmic.c's irq_line_release() does, on the chip above: each step reads
 * its register and writes what pmicirq_write() says, if anything; a step
 * whose read fails writes nothing; a failure does not stop the steps behind
 * it. Change the one with the other. `order` is there for the test of the
 * order alone. The sources `bits` of register pair `ev_reg` have their event
 * just before the step at place `ev_at` (PMICIRQ_STEPS: after the last one;
 * -1: never). */
static void run_order(chip_t *c, const unsigned *order, int ev_at, unsigned ev_reg, uint8_t bits)
{
    for (int at = 0; at <= PMICIRQ_STEPS; at++) {
        if (at == ev_at) {
            chip_event(c, ev_reg, bits);
        }
        if (at == PMICIRQ_STEPS) {
            break;
        }
        const unsigned n  = order[at];
        const uint8_t reg = pmicirq_reg(n);
        uint8_t found, val;
        if (((c->fail_read >> n) & 1) || !chip_read(c, reg, &found)) {
            continue;
        }
        if (pmicirq_write(n, found, &val) && !((c->fail_write >> n) & 1)) {
            chip_write(c, reg, val);
        }
    }
}

static void run(chip_t *c) { run_order(c, IN_ORDER, -1, 0, 0); }

TEST_MAIN("pmicirq", {
    /* --- the six registers, the enables before the flags --- */
    {
        static const uint8_t want[PMICIRQ_STEPS] = {0x40, 0x41, 0x42, 0x48, 0x49, 0x4A};
        for (unsigned n = 0; n < PMICIRQ_STEPS; n++) {
            CHECK_EQ_INT(pmicirq_reg(n), want[n]);
        }
        CHECK_EQ_INT(pmicirq_reg(PMICIRQ_STEPS), 0);
        CHECK_EQ_INT(pmicirq_reg(~0u), 0);
        uint8_t v = 0x5A;
        CHECK(!pmicirq_write(PMICIRQ_STEPS, 0xFF, &v));
        CHECK(!pmicirq_write(~0u, 0xFF, &v));
        CHECK_EQ_INT(v, 0x5A);
    }

    /* --- every step, every value found --- */
    {
        /* What each register is left holding: only what is somebody's. */
        static const uint8_t left[PMICIRQ_STEPS] = {PMICIRQ_MARK, PMICIRQ_KEY, 0x00, 0x00, PMICIRQ_KEY, 0x00};
        int adds = 0, wrong = 0, idle = 0, again = 0;
        for (unsigned n = 0; n < PMICIRQ_STEPS; n++) {
            for (unsigned f = 0; f < 256; f++) {
                const bool flags = n >= 3;
                uint8_t v = 0xEE;
                const bool w = pmicirq_write(n, (uint8_t)f, &v);
                const uint8_t after = !w ? (uint8_t)f : flags ? (uint8_t)(f & ~v) : v;
                if (w && (v & ~f)) adds++;               /* a bit that was not found: a source switched on */
                if (after != (f & left[n])) wrong++;     /* the others gone, somebody's as found */
                if (w == (after == f)) idle++;           /* a write exactly when it changes something */
                uint8_t v2;
                if (pmicirq_write(n, after, &v2)) again++; /* done once is done */
            }
        }
        CHECK_EQ_INT(adds, 0);
        CHECK_EQ_INT(wrong, 0);
        CHECK_EQ_INT(idle, 0);
        CHECK_EQ_INT(again, 0);
    }
    /* The mark is the enable bit, and stays for pmic.c: set if its clearing failed, clear if it worked */
    {
        uint8_t v;
        CHECK(pmicirq_write(0, 0xFF, &v));
        CHECK_EQ_INT(v, 0x01);
        CHECK(pmicirq_write(0, 0xFE, &v));
        CHECK_EQ_INT(v, 0x00);
        CHECK(!pmicirq_write(0, 0x01, &v));
        CHECK(!pmicirq_write(0, 0x00, &v));
        /* Its flag is nobody's */
        CHECK(pmicirq_write(3, 0x01, &v));
        CHECK_EQ_INT(v, 0x01);
    }
    /* The PWR key's four enables as found, whichever of them are on: Halo's four, the chip's own two, none */
    {
        uint8_t v;
        CHECK(pmicirq_write(1, 0xFF, &v));
        CHECK_EQ_INT(v, 0x0F);
        CHECK(pmicirq_write(1, 0xFC, &v));
        CHECK_EQ_INT(v, 0x0C);
        CHECK(pmicirq_write(1, 0xF0, &v));
        CHECK_EQ_INT(v, 0x00);
        CHECK(!pmicirq_write(1, 0x0F, &v));
        /* A press waiting for Halo is not touched: only the cable's and the battery's flags go */
        CHECK(pmicirq_write(4, 0xA8, &v));
        CHECK_EQ_INT(v, 0xA0);
        CHECK(!pmicirq_write(4, 0x0F, &v));
        CHECK(!pmicirq_write(4, 0x04, &v));
    }

    /* --- the board as the survey found it: 0x40-0x42 = FE FF 5F, 0x48-0x4A = 10 A0 30, the line low --- */
    for (int kind = GATED_FLAG; kind <= GATED_PIN; kind++) {
        chip_t c = chip(kind, 0xFE, 0xFF, 0x5F, 0x10, 0xA0, 0x30);
        CHECK(chip_low(&c));
        run(&c);
        CHECK(!chip_low(&c));
        CHECK_EQ_INT(c.en[0], 0x00);
        CHECK_EQ_INT(c.en[1], 0x0F);
        CHECK_EQ_INT(c.en[2], 0x00);
        CHECK_EQ_INT(c.st[0] | c.st[1] | c.st[2], 0);
        static const uint8_t reg[6] = {0x40, 0x41, 0x42, 0x48, 0x49, 0x4A};
        static const uint8_t val[6] = {0x00, 0x0F, 0x00, 0x10, 0xA0, 0x30};
        CHECK_EQ_INT(c.writes, 6);
        for (unsigned i = 0; i < 6 && i < c.writes; i++) {
            CHECK_EQ_INT(c.wreg[i], reg[i]);
            CHECK_EQ_INT(c.wval[i], val[i]);
        }
        CHECK(!c.stray);

        /* The next start, the rails up in between: nothing to write */
        c.writes = 0;
        run(&c);
        CHECK_EQ_INT(c.writes, 0);
        CHECK(!chip_low(&c));

        /* A cable out and in, charging, a new percent: the line stays up, and
         * a start after it has at most flags to clear */
        chip_event(&c, 0, 0x10);
        chip_event(&c, 1, 0xC0);
        chip_event(&c, 2, 0x18);
        CHECK(!chip_low(&c));
        run(&c);
        CHECK(!chip_low(&c));
        CHECK_EQ_INT(c.writes, kind == GATED_FLAG ? 0 : 3);
        CHECK_EQ_INT(c.en[1], 0x0F);

        /* A power-on: the chip has its enables back (Halo adds the key's two
         * edges, pmic.c takes the mark), and the flags of the cable that
         * switched it on */
        c = chip(kind, 0xFF, 0xFC, 0x5F, 0x00, 0x00, 0x00);
        chip_event(&c, 1, 0xA0);
        chip_event(&c, 2, 0x08);
        c.en[1] |= PMICIRQ_KEY;
        c.en[0] &= (uint8_t)~PMICIRQ_MARK;
        CHECK(chip_low(&c));
        run(&c);
        CHECK(!chip_low(&c));
        CHECK_EQ_INT(c.en[0], 0x00);
        CHECK_EQ_INT(c.en[1], 0x0F);
        CHECK_EQ_INT(c.en[2], 0x00);
    }

    /* --- the PWR key still works: its flags pull the line and wait for Halo --- */
    for (int kind = GATED_FLAG; kind <= GATED_PIN; kind++) {
        chip_t c = chip(kind, 0xFE, 0xFF, 0x5F, 0x10, 0xA0, 0x30);
        chip_event(&c, 1, 0x09); /* pressed and let go before the start got here: a short press and an edge */
        run(&c);
        CHECK_EQ_INT(c.st[1], 0x09);
        CHECK(chip_low(&c));
        chip_write(&c, 0x49, 0x09); /* Halo's poll */
        CHECK(!chip_low(&c));
        /* And every later press: enabled, so set whichever way the chip works */
        for (unsigned b = 0; b < 4; b++) {
            chip_event(&c, 1, (uint8_t)(1u << b));
            CHECK_EQ_INT(c.st[1], 1u << b);
            CHECK(chip_low(&c));
            chip_write(&c, 0x49, (uint8_t)(1u << b));
            CHECK(!chip_low(&c));
        }
    }

    /* --- an event of any other source at any moment of the start: the line ends up let go --- */
    {
        int low = 0, enables = 0, left_set = 0, order_matters = 0;
        for (int kind = GATED_FLAG; kind <= GATED_PIN; kind++) {
            for (int at = 0; at <= PMICIRQ_STEPS; at++) {
                for (unsigned reg = 0; reg < 3; reg++) {
                    for (unsigned b = 0; b < 8; b++) {
                        if (reg == 1 && b < 4) continue; /* the key's: above */
                        chip_t c = chip(kind, 0xFE, 0xFF, 0x5F, 0x10, 0xA0, 0x30);
                        run_order(&c, IN_ORDER, at, reg, (uint8_t)(1u << b));
                        if (chip_low(&c)) low++;
                        if (c.en[0] != 0x00 || c.en[1] != 0x0F || c.en[2] != 0x00) enables++;
                        if (kind == GATED_FLAG && (c.st[0] | c.st[1] | c.st[2])) left_set++;

                        /* The same with the flags cleared first: a source still
                         * enabled behind its flag's clearing sets it again, and
                         * nothing clears it after */
                        chip_t m = chip(kind, 0xFE, 0xFF, 0x5F, 0x10, 0xA0, 0x30);
                        run_order(&m, FLAGS_FIRST, at, reg, (uint8_t)(1u << b));
                        if (chip_low(&m)) order_matters++;
                    }
                }
            }
        }
        CHECK_EQ_INT(low, 0);
        CHECK_EQ_INT(enables, 0);
        CHECK_EQ_INT(left_set, 0);
        CHECK(order_matters > 0);
    }

    /* --- reads and writes that fail, in every combination: nothing is made worse --- */
    {
        int on = 0, key = 0, mark = 0, flag_new = 0, touched = 0, undone = 0, stray = 0, low = 0;
        for (int kind = GATED_FLAG; kind <= GATED_PIN; kind++) {
            for (unsigned fr = 0; fr < 1u << PMICIRQ_STEPS; fr++) {
                for (unsigned fw = 0; fw < 1u << PMICIRQ_STEPS; fw++) {
                    /* The mark still set (its own clearing failed too), a press waiting */
                    chip_t c       = chip(kind, 0xFF, 0xFF, 0x5F, 0x11, 0xA9, 0x30);
                    const chip_t b = c;
                    c.fail_read    = fr;
                    c.fail_write   = fw;
                    run(&c);
                    for (unsigned i = 0; i < 3; i++) {
                        if (c.en[i] & ~b.en[i]) on++;       /* no source switched on */
                        if (c.st[i] & ~b.st[i]) flag_new++; /* no flag made */
                        const bool en_failed = (((fr | fw) >> i) & 1) != 0, st_failed = (((fr | fw) >> (3 + i)) & 1) != 0;
                        /* A register whose step failed is as it was: as every start before this left it */
                        if (en_failed && c.en[i] != b.en[i]) touched++;
                        if (st_failed && c.st[i] != b.st[i]) touched++;
                        /* And the others are done all the same */
                        static const uint8_t kept[3] = {PMICIRQ_MARK, PMICIRQ_KEY, 0x00};
                        static const uint8_t read[3] = {0x00, PMICIRQ_KEY, 0x00};
                        if (!en_failed && c.en[i] != (b.en[i] & kept[i])) undone++;
                        if (!st_failed && c.st[i] != (b.st[i] & read[i])) undone++;
                    }
                    if ((c.en[1] ^ b.en[1]) & PMICIRQ_KEY) key++;
                    if ((c.st[1] ^ b.st[1]) & PMICIRQ_KEY) key++;
                    if ((c.en[0] ^ b.en[0]) & PMICIRQ_MARK) mark++;
                    if (c.stray) stray++;
                    /* Nothing failed: only the press holds the line, until Halo has it */
                    if (fr == 0 && fw == 0) {
                        chip_write(&c, 0x49, 0x09);
                        /* (the mark's source is still enabled here, with no flag) */
                        if (chip_low(&c)) low++;
                    }
                }
            }
        }
        CHECK_EQ_INT(on, 0);
        CHECK_EQ_INT(flag_new, 0);
        CHECK_EQ_INT(touched, 0);
        CHECK_EQ_INT(undone, 0);
        CHECK_EQ_INT(key, 0);
        CHECK_EQ_INT(mark, 0);
        CHECK_EQ_INT(stray, 0);
        CHECK_EQ_INT(low, 0);
    }
})
