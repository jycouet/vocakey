/* Plugged in while it was switched off, the board charges and shows it, and
 * VocaKey does not start: no Wi-Fi, no Bluetooth, no keyboard, no sound, and
 * no USB either, so a computer sees nothing on the cable. What runs is the
 * screen (ui_charging(), ui.h), the touch chip, which lights it when it has
 * dimmed, and this.
 *
 * It is the same firmware taking another way, not a second one: a second image
 * would need a new partition table on every board in use. Whether the board
 * goes this way is pmic_woken_by_cable()'s answer (core/chargemode.h). */
#pragma once

#ifdef __cplusplus
extern "C" {
#endif

/* The charging screen, until somebody taps PWR, the button that switches the
 * board on at any other time: then it returns, and the start goes on from
 * where it stood (app_main.c), with no restart in between. BOOT does nothing
 * here: it is for talking, and nothing is listening yet.
 *
 * If the cable is pulled the board switches off, and this does not return.
 * If the power chip cannot be asked about the cable it returns, at once or as
 * soon as that is clear: VocaKey starts, rather than a screen that nothing
 * would end.
 *
 * After ui_init(), with ui_charging(true) before that. */
void charge_run(void);

#ifdef __cplusplus
}
#endif
