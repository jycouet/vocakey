#include "charge.h"

#include "esp_log.h"
#include "freertos/FreeRTOS.h"
#include "freertos/task.h"
#include "pmic.h"
#include "sdkconfig.h"
#include "ui.h"

static const char *TAG = "charge";

/* A look at PWR and at the cable. Halo reads the button from the power chip
 * every 100 ms. */
#define POLL_MS      50
/* Two looks in a row without power are an unplug. One can be wrong, and would
 * switch a board off that is charging. */
#define UNPLUG_LOOKS 2
/* The power chip has not answered for this many looks in a row, five seconds
 * and more: it is not going to say that PWR was pressed or the cable pulled. */
#define SILENT_LOOKS 100

/* The chip's own USB port, which the ROM brings up and a computer lists as
 * "USB JTAG/serial debug unit". Off the bus for as long as the board only
 * charges. Not in a bring-up build, whose console it is. */
#if CONFIG_VOCAKEY_ENABLE_HID
#include "hal/usb_serial_jtag_ll.h"
static void usb_port(bool on) { usb_serial_jtag_ll_phy_enable_pad(on); }
#else
static void usb_port(bool on) { (void)on; }
#endif

/* Until somebody taps PWR: true. False if the power chip stopped answering. */
static bool wait_for_pwr(void)
{
    int absent = 0, silent = 0;
    for (;;) {
        vTaskDelay(pdMS_TO_TICKS(POLL_MS));
        /* Held, PWR switches the board off, which the power chip does by
         * itself; ui_pwr_event() shows the countdown, as ever. */
        if (ui_pwr_event() & UI_PWR_CLICK) {
            return true;
        }
        bool power;
        if (pmic_usb_power(&power) != ESP_OK) {
            if (++silent >= SILENT_LOOKS) {
                return false;
            }
            continue; /* says nothing about the cable */
        }
        silent = 0;
        absent = power ? 0 : absent + 1;
        if (absent >= UNPLUG_LOOKS) {
            ESP_LOGI(TAG, "unplugged: switching off");
            pmic_switch_off(); /* returns only if the chip did not take it: again, at the next looks */
            absent = 0;
        }
    }
}

void charge_run(void)
{
    if (pmic_attach() != ESP_OK) {
        ESP_LOGE(TAG, "no power chip to ask about the cable: starting VocaKey");
        ui_charging(false);
        return;
    }
    usb_port(false);
    ui_set_usb(true); /* the screen then dims and never goes dark (ui_power.h) */
    ESP_LOGI(TAG, "plugged in while off: charging; PWR starts VocaKey");

    if (wait_for_pwr()) {
        ESP_LOGI(TAG, "PWR: starting VocaKey");
    } else {
        ESP_LOGE(TAG, "the power chip stopped answering: starting VocaKey");
    }
    ui_note_hw_button(); /* lit again, if it had dimmed */
    ui_charging(false);
    usb_port(true);
}
