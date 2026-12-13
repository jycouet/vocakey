#include "core/listen.h"

unsigned listen_announce(const listen_t *l, unsigned want)
{
    if (want < 2) {
        return LISTEN_SAFE;
    }
    return l->safe && want > LISTEN_SAFE ? LISTEN_SAFE : want;
}

/* Nothing counts once the number said is no longer than the safe one: there
 * is nothing shorter to go to. */
static bool is_long(const listen_t *l, unsigned want)
{
    return listen_announce(l, want) > LISTEN_SAFE;
}

bool listen_refused(listen_t *l, unsigned want)
{
    if (!is_long(l, want) || ++l->refusals < LISTEN_REFUSALS) {
        return false;
    }
    l->safe = true;
    return true;
}

bool listen_dropped(listen_t *l, unsigned want, uint32_t now_s)
{
    enum { KEPT = LISTEN_DROPS - 1 };
    if (!is_long(l, want)) {
        return false;
    }
    if (l->drops != 0 && now_s - l->at_s[l->drops - 1] < LISTEN_DROP_APART_S) {
        return false; /* the loss already counted, seen again */
    }
    if (l->drops < KEPT) {
        l->at_s[l->drops++] = now_s;
        return false;
    }
    if (now_s - l->at_s[0] < LISTEN_DROPS_S) {
        l->safe = true;
        return true;
    }
    for (unsigned i = 1; i < KEPT; i++) {
        l->at_s[i - 1] = l->at_s[i];
    }
    l->at_s[KEPT - 1] = now_s;
    return false;
}

void listen_joined(listen_t *l)
{
    l->refusals = 0;
}
