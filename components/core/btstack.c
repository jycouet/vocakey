#include "core/btstack.h"

#define RETRY_FIRST_MS 1000u
#define RETRY_MAX_MS   32000u

btstack_act_t btstack_switch(const btstack_rec_t *r, bool want)
{
    if (r->up) {
        return want ? BTSTACK_ADVERTISE : BTSTACK_STOP;
    }
    return want ? BTSTACK_START : BTSTACK_KEEP;
}

bool btstack_retry_due(const btstack_rec_t *r, bool want, bool waited)
{
    return want && !r->up && r->fails > 0 && waited;
}

bool btstack_room(size_t free_bytes, size_t largest_block)
{
    return free_bytes >= BTSTACK_ROOM_FREE && largest_block >= BTSTACK_ROOM_BLOCK;
}

uint32_t btstack_started(btstack_rec_t *r, bool ok)
{
    if (ok) {
        r->up    = true;
        r->begun = true;
        r->fails = 0;
        return 0;
    }
    r->up = false;
    if (r->fails < UINT8_MAX) {
        r->fails++;
    }
    uint32_t wait = RETRY_FIRST_MS;
    for (unsigned i = 1; i < r->fails && wait < RETRY_MAX_MS; i++) {
        wait *= 2;
    }
    return wait < RETRY_MAX_MS ? wait : RETRY_MAX_MS;
}

void btstack_stopped(btstack_rec_t *r, bool ok)
{
    if (ok) {
        r->up = false;
    }
    /* Down by the switch: whatever failed before, the next start is a new one. */
    r->fails = 0;
}

int64_t btstack_pair_until(const btstack_rec_t *r, int64_t now_us, int64_t until_us, int64_t window_us)
{
    return r->begun ? until_us : now_us + window_us;
}
