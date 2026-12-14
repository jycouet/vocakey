#include "core/sttprof.h"

#include <stdio.h>
#include <string.h>

#include "core/vkserver.h"

/* Never rename one: that would lose what a board in use has stored. */
static const sttprof_keys_t KEYS[STTPROF_COUNT] = {
    {"stt_name", "stt_url", "stt_model", "stt_lang", "apikey", "stt_anycert"},
    {"p1_name", "p1_url", "p1_model", "p1_lang", "p1_key", "p1_cert"},
    {"p2_name", "p2_url", "p2_model", "p2_lang", "p2_key", "p2_cert"},
    {"p3_name", "p3_url", "p3_model", "p3_lang", "p3_key", "p3_cert"},
};

const sttprof_keys_t *sttprof_keys(int k)
{
    return &KEYS[k >= 0 && k < STTPROF_COUNT ? k : 0];
}

bool sttprof_used(int k, const char *url)
{
    return k == 0 || url[0] != '\0';
}

int sttprof_load(int k, sttprof_read_fn read, void *store, const sttprof_fields_t *into, bool *exists)
{
    const sttprof_keys_t *key = sttprof_keys(k);
    /* The endpoint first: it says whether there is a profile to read the rest of */
    const struct {
        const char *key;
        char *out;
        size_t cap;
    } field[] = {
        {key->url, into->url, into->url_cap},       {key->name, into->name, into->name_cap},
        {key->model, into->model, into->model_cap}, {key->lang, into->lang, into->lang_cap},
        {key->key, into->key, into->key_cap},
    };
    const size_t n = sizeof(field) / sizeof(field[0]);
    for (size_t i = 0; i < n; i++) {
        field[i].out[0] = '\0';
    }
    int err = read(store, field[0].key, field[0].out, field[0].cap);
    if (err == 0 && sttprof_used(k, into->url)) {
        for (size_t i = 1; i < n && err == 0; i++) {
            err = read(store, field[i].key, field[i].out, field[i].cap);
        }
    }
    if (err != 0) {
        for (size_t i = 0; i < n; i++) {
            field[i].out[0] = '\0';
        }
    }
    *exists = sttprof_used(k, into->url);
    return err;
}

bool sttprof_keeps_key(bool existed, bool key_sent, bool clear_sent)
{
    return existed && !key_sent && !clear_sent;
}

int sttprof_in_use(int stored, unsigned used)
{
    return stored > 0 && stored < STTPROF_COUNT && (used >> stored & 1u) ? stored : 0;
}

void sttprof_host(const char *url, char *out, size_t cap)
{
    if (cap == 0) {
        return;
    }
    const char *s = strstr(url, "://");
    s = s != NULL ? s + 3 : url;
    const size_t n = strcspn(s, "/");
    snprintf(out, cap, "%.*s", (int)n, s);
}

void sttprof_title(int k, const char *name, const char *url, char *out, size_t cap)
{
    if (cap == 0) {
        return;
    }
    /* A name of spaces is none, as the settings page takes it */
    if (name[strspn(name, " ")] != '\0') {
        snprintf(out, cap, "%s", name);
        return;
    }
    /* The VocaKey server by its name, not by its host: "vocakey.dev" would say little to who never typed it */
    if (vkserver_is(url)) {
        snprintf(out, cap, "%s", VKSERVER_NAME);
        return;
    }
    sttprof_host(url, out, cap);
    if (out[0] == '\0') {
        snprintf(out, cap, "Profile %d", k + 1);
    }
}

bool sttprof_name_ok(const char *name)
{
    for (const unsigned char *p = (const unsigned char *)name; *p; p++) {
        if (*p < 0x20 || *p == 0x7f) {
            return false;
        }
    }
    return true;
}
