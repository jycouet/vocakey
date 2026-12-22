#include "charge.h"

#include "driver/gpio.h"
#include "esp_log.h"
#include "freertos/FreeRTOS.h"
#include "freertos/task.h"
#include "pmic.h"
#include "sdkconfig.h"
#include "ui.h"

static const char *TAG = "charge";

#define BOOT_GPIO     GPIO_NUM_0
#define POLL_MS       10
#define PRESS_SAMPLES 2 /* of BOOT, in a row */
/* The cable: a look every 50 ms, and two in a row without power are an
 * unplug. One can be wrong, and would switch a board off that is charging. */
#define CABLE_EVERY   5 /* polls of BOOT per look */
#define UNPLUG_LOOKS  2

/* The chip's own USB port, which the ROM brings up and a computer lists as
 * "USB JTAG/serial debug unit". Off the bus for as long as the board only
 * charges. Not in a bring-up build, whose console it is. */
#if CONFIG_VOCAKEY_ENABLE_HID
#include "hal/usb_serial_jtag_ll.h"
static void usb_port(bool on) { usb_serial_jtag_ll_phy_enable_pad(on); }
#else
static void usb_port(bool on) { (void)on; }
#endif

/* Until somebody wants VocaKey: what they pressed. */
static const char *wait_for_press(void)
{
    int down = 0, polls = 0, absent = 0;
    for (;;) {
        vTaskDelay(pdMS_TO_TICKS(POLL_MS));
        down = gpio_get_level(BOOT_GPIO) == 0 ? down + 1 : 0;
        if (down >= PRESS_SAMPLES) {
            return "BOOT";
        }
        if (++polls < CABLE_EVERY) {
            continue;
        }
        polls = 0;
        /* Held, PWR switches the board off, which the power chip does by
         * itself; ui_pwr_event() shows the countdown, as ever. */
        if (ui_pwr_event() & UI_PWR_CLICK) {
            return "PWR";
        }
        bool power;
        if (pmic_usb_power(&power) != ESP_OK) {
            continue; /* says nothing about the cable */
        }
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
    const gpio_config_t boot = {
        .pin_bit_mask = 1ULL << BOOT_GPIO,
        .mode         = GPIO_MODE_INPUT,
        .pull_up_en   = GPIO_PULLUP_ENABLE,
        .pull_down_en = GPIO_PULLDOWN_DISABLE,
        .intr_type    = GPIO_INTR_DISABLE,
    };
    ESP_ERROR_CHECK_WITHOUT_ABORT(gpio_config(&boot));
    usb_port(false);
    ui_set_usb(true); /* the screen then dims and never goes dark (ui_power.h) */
    ESP_LOGI(TAG, "plugged in while off: charging; BOOT or PWR starts VocaKey");

    const char *what = wait_for_press();

    ESP_LOGI(TAG, "%s: starting VocaKey", what);
    ui_note_hw_button(); /* lit again, if it had dimmed */
    ui_charging(false);
    usb_port(true);
}
