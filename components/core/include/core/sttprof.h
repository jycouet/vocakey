/* Transcription profiles: up to STTPROF_COUNT services, each a whole Transcription section (endpoint, model,
 * language, API key, "Accept any certificate", and a name), one of them in use. The settings page writes them; the
 * device's Settings, Transcription picks the one in use, and so can the page. What of that is pure is here, so that
 * the host tests hold it: where each is stored, which exist, what a load reads of one, which is in use, and what the
 * screens call each.
 *
 * Numbered from 0 here and from 1 on the screens. Profile 0 always exists, and its NVS keys have no number in them.
 * Any other exists while it has an endpoint stored. */
#pragma once

#include <stdbool.h>
#include <stddef.h>

#define STTPROF_COUNT 4

/* NVS keys of one profile (at most 15 characters each, NVS's limit). */
typedef struct {
    const char *name, *url, *model, *lang, *key, *cert;
} sttprof_keys_t;

/* Profile k's keys, k in 0..STTPROF_COUNT-1 (anything else: profile 0's). */
const sttprof_keys_t *sttprof_keys(int k);

/* Where the index of the profile in use is stored (a u8). Absent: profile 0. */
#define STTPROF_KEY_IN_USE "stt_prof"

/* Whether profile k exists: profile 0 always; another while it has an endpoint. */
bool sttprof_used(int k, const char *url);

/* Where a load puts a profile's string fields: each a buffer and its size (at least 1). */
typedef struct {
    char *name, *url, *model, *lang, *key;
    size_t name_cap, url_cap, model_cap, lang_cap, key_cap;
} sttprof_fields_t;

/* Reads the string stored under `key` into out (cap bytes, terminated): empty when nothing is stored there, or
 * nothing that fits. Returns 0, or the store's own error. (get_str() in main/config_store.c.) */
typedef int (*sttprof_read_fn)(void *store, const char *key, char *out, size_t cap);

/* Profile k's string fields out of the store, the endpoint first. A profile that does not exist (sttprof_used():
 * any but profile 0 without an endpoint) reads back all empty, and the rest of its keys are not read at all:
 * whatever is left under them (a name, a key, from a profile half written or half deleted, or with an endpoint that
 * does not fit) is not the slot's, is not shown as its, and never goes to a profile made there later.
 * *exists: sttprof_used(). Returns 0, or the first error `read` gave, and then every field is empty. */
int sttprof_load(int k, sttprof_read_fn read, void *store, const sttprof_fields_t *into, bool *exists);

/* Whether a save of a profile keeps the API key stored for it: only for a profile that existed, when the save
 * brings no key and does not ask for the stored one to be deleted. A slot that held no profile gives its new one no
 * key. */
bool sttprof_keeps_key(bool existed, bool key_sent, bool clear_sent);

/* The profile in use: `stored` when it names one that exists (bit k of `used`), else 0. */
int sttprof_in_use(int stored, unsigned used);

/* The host of an endpoint: what follows its scheme, up to the first '/', port included ("api.openai.com",
 * "10.0.0.2:8000"). Empty for an empty endpoint. Cut to fit `cap`. */
void sttprof_host(const char *url, char *out, size_t cap);

/* What the screens call profile k: its name; without one (or with one of spaces only), "VocaKey server" when its
 * endpoint is that server's (core/vkserver.h), else its endpoint's host; without that, "Profile N" (N = k + 1). The
 * settings page calls it the same (title() in frontend/src/lib/profiles.ts).
 * `url` is the endpoint as used, the default spelled out for profile 0. Cut to fit `cap`. */
void sttprof_title(int k, const char *name, const char *url, char *out, size_t cap);

/* A name the screens can show: on one line, so no control characters (C0, DEL). Empty is fine (no name). */
bool sttprof_name_ok(const char *name);
