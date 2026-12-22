#include "core/stayoff.h"

/* Register 0x20 (core/resetwhy.h has all of it) */
#define ON_KEY     (1u << 0)
#define ON_USB     (1u << 2)
#define ON_CHARGED (1u << 3)

bool stayoff(const stayoff_t *in)
{
    if (!in->power_on || !in->switched_on) {
        return false; /* it was on */
    }
    if ((in->pmic_on & ON_KEY) || !(in->pmic_on & (ON_USB | ON_CHARGED))) {
        return false; /* somebody switched it on, or something other than the cable did */
    }
    return in->battery && in->left != 0 && in->left == in->own;
}

uint8_t stayoff_mark(const uint8_t *sha, size_t len)
{
    /* The first byte that is not 0: "none" is 0 */
    for (size_t i = 0; i < len; i++) {
        if (sha[i] != 0) {
            return sha[i];
        }
    }
    return 1;
}
