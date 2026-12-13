#include "core/pmicirq.h"

#define REG_ENABLE 0x40
#define REG_FLAGS  0x48
#define REGS       3

/* Per register pair: the enable bits that are somebody's and stay as found,
 * and the flags that somebody reads and clears. The mark is in the first
 * list only: its enable bit is pmic.c's, its flag is nobody's. */
static const uint8_t ENABLE_KEPT[REGS] = {PMICIRQ_MARK, PMICIRQ_KEY, 0x00};
static const uint8_t FLAGS_READ[REGS]  = {0x00, PMICIRQ_KEY, 0x00};

_Static_assert(PMICIRQ_STEPS == 2 * REGS, "a step for each enable register, then one for each flag register");

uint8_t pmicirq_reg(unsigned step)
{
    if (step < REGS) {
        return (uint8_t)(REG_ENABLE + step);
    }
    if (step < PMICIRQ_STEPS) {
        return (uint8_t)(REG_FLAGS + (step - REGS));
    }
    return 0;
}

bool pmicirq_write(unsigned step, uint8_t found, uint8_t *val)
{
    if (step < REGS) {
        *val = found & ENABLE_KEPT[step];
        return *val != found;
    }
    if (step < PMICIRQ_STEPS) {
        *val = found & (uint8_t)~FLAGS_READ[step - REGS];
        return *val != 0;
    }
    return false;
}
