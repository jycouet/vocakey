#include "core/chargemode.h"

/* Register 0x20 (core/resetwhy.h has all of it) */
#define ON_KEY     (1u << 0)
#define ON_USB     (1u << 2)
#define ON_CHARGED (1u << 3)

bool chargemode(const chargemode_t *in)
{
    if (!in->power_on || !in->switched_on) {
        return false; /* it was running */
    }
    if ((in->pmic_on & ON_KEY) || !(in->pmic_on & (ON_USB | ON_CHARGED))) {
        return false; /* somebody switched it on, or something other than the cable did */
    }
    return in->battery && !in->first_start;
}
