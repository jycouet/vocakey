/* The AXP2101's interrupt line, let go of at every start.
 *
 * The power chip has 24 interrupt sources. Each has an enable bit in
 * registers 0x40-0x42 and, at the same place in 0x48-0x4A, a flag that stays
 * set until 1 is written to it. The chip's IRQ pin is open-drain, and low for
 * as long as a flag of an enabled source is set (datasheet "AXP2101 Single
 * Cell NVDC PMU", 6.12.1 and 6.13.2.41 to 6.13.2.46; XPowersLib's
 * XPowersParams.hpp has the same bits, and calls 0x42 bit 5, which the
 * datasheet reserves, the battery switch's over-current):
 *
 *        0x40 / 0x48                0x41 / 0x49            0x42 / 0x4A
 *   7  charge under level 2       USB power, in          the watchdog (off)
 *   6  charge under level 1       USB power, out         an LDO over-current
 *   5  the gauge's watchdog       a battery, in          reserved (off)
 *   4  the gauge, a new percent   a battery, out         charging done
 *   3  battery hot, charging      PWR, a short press     charging started
 *   2  battery cold, charging     PWR, a long press      the chip hot
 *   1  battery hot, in use        PWR, down (off)        the charger's timer
 *   0  battery cold, in use       PWR, up (off)          battery over-voltage
 *
 * The chip switches the board on with all of them enabled but the four
 * marked off (0xFF, 0xFC, 0x5F), and puts the enables back so at every
 * power-on. Most of the flags it keeps for as long as it has a battery or USB
 * power, through the board being switched off.
 *
 * On this board the pin ends at an input of the IO expander, pulled up
 * through 10 kOhm. Nothing is told when it goes low, and only the PWR key's
 * four flags are ever read and cleared (Halo, which polls 0x49). So any other
 * flag, once set, held the line low from then on: one cable plugged in was
 * enough, since "in" stays set until "out" takes its place. A line held low
 * draws 0.2 to 0.3 mA through that resistor (by the voltage of the chip's RTC
 * supply, which it is pulled up to), for nothing.
 *
 * So pmic.c goes through the six registers at every start, one step each, in
 * the order pmicirq_reg() gives: the enables first, then the flags, so that
 * no source is still enabled behind the clearing of its flag.
 *
 * Two things in these registers are somebody's, and stay exactly as found:
 *
 *   PMICIRQ_MARK, bit 0 of 0x40: pmic.c's mark that the chip has switched
 *   the board on (pmic.h), which pmic.c reads and clears itself, before this.
 *   Its flag, bit 0 of 0x48, is nobody's and is cleared with the rest: the
 *   source was enabled from the power-on until the mark was cleared.
 *
 *   PMICIRQ_KEY, bits 3:0 of 0x41 and of 0x49: the PWR key's four sources,
 *   which Halo enables once, in ui_init(), and their flags, which Halo reads
 *   and clears. A flag cleared here would be a press lost.
 *
 * Pure: no hardware in here. */
#pragma once

#include <stdbool.h>
#include <stdint.h>

#ifdef __cplusplus
extern "C" {
#endif

#define PMICIRQ_MARK 0x01
#define PMICIRQ_KEY  0x0F

#define PMICIRQ_STEPS 6

/* The register that step n (0 to PMICIRQ_STEPS - 1) reads, and may then
 * write: 0x40, 0x41, 0x42, then 0x48, 0x49, 0x4A. 0 for any other n. */
uint8_t pmicirq_reg(unsigned step);

/* What step n writes to its register, given what it has just read there.
 * False: nothing, the register is as it should be (and for an n that is no
 * step).
 *
 * An enable register gets what it had without the sources nobody reads. A
 * flag register gets the flags found set that nobody reads, which clears
 * exactly those. Either way *val has no bit that found has not: no step can
 * switch a source on, and a register that could not be read is not to be
 * written at all. */
bool pmicirq_write(unsigned step, uint8_t found, uint8_t *val);

#ifdef __cplusplus
}
#endif
