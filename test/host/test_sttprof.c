#include <string.h>

#include "core/sttprof.h"
#include "core/vkserver.h"
#include "test_util.h"

/* A store for sttprof_load(): what is stored under each key, the keys a load asked for, and one that fails. */
typedef struct {
    const char *key, *value;
} stored_t;
static struct {
    const stored_t *have;
    int n;
    const char *fails; /* a read of this key is the store's error */
    char asked[128];   /* " key key ..." */
    int reads;
} store;
#define STORE_ERROR 0x1102

/* As get_str() reads (main/config_store.c): nothing stored is empty, and so is a value that does not fit */
static int store_read(void *ctx, const char *key, char *out, size_t cap)
{
    (void)ctx;
    store.reads++;
    snprintf(store.asked + strlen(store.asked), sizeof(store.asked) - strlen(store.asked), " %s", key);
    out[0] = '\0';
    if (store.fails != NULL && strcmp(key, store.fails) == 0) {
        return STORE_ERROR;
    }
    for (int i = 0; i < store.n; i++) {
        if (strcmp(store.have[i].key, key) == 0 && strlen(store.have[i].value) < cap) {
            strcpy(out, store.have[i].value);
        }
    }
    return 0;
}

/* The fields a load fills, each holding something from before it: a load must leave none of that. */
static char f_name[25], f_url[64], f_model[32], f_lang[16], f_key[40];
static const sttprof_fields_t FIELDS = {
    .name = f_name, .url = f_url, .model = f_model, .lang = f_lang, .key = f_key,
    .name_cap = sizeof(f_name), .url_cap = sizeof(f_url), .model_cap = sizeof(f_model),
    .lang_cap = sizeof(f_lang), .key_cap = sizeof(f_key),
};

static int load(int k, const stored_t *have, int n, const char *fails, bool *exists)
{
    store.have = have, store.n = n, store.fails = fails, store.asked[0] = '\0', store.reads = 0;
    strcpy(f_name, "stale"), strcpy(f_url, "stale"), strcpy(f_model, "stale"), strcpy(f_lang, "stale");
    strcpy(f_key, "stale");
    return sttprof_load(k, store_read, NULL, &FIELDS, exists);
}

static bool all_empty(void)
{
    return f_name[0] == '\0' && f_url[0] == '\0' && f_model[0] == '\0' && f_lang[0] == '\0' && f_key[0] == '\0';
}

TEST_MAIN("sttprof", {
    /* --- where each is stored --- */
    /* Profile 0's keys, to the letter: a renamed one would lose what a board in use has stored */
    const sttprof_keys_t *k0 = sttprof_keys(0);
    CHECK_EQ_STR(k0->url, "stt_url");
    CHECK_EQ_STR(k0->model, "stt_model");
    CHECK_EQ_STR(k0->lang, "stt_lang");
    CHECK_EQ_STR(k0->key, "apikey");
    CHECK_EQ_STR(k0->cert, "stt_anycert");
    /* Out of range is profile 0's, never past the table */
    CHECK(sttprof_keys(-1) == k0);
    CHECK(sttprof_keys(STTPROF_COUNT) == k0);
    /* Every key fits NVS (15 characters) and none is another's, nor the index of the one in use, nor the other
     * settings' keys that share the namespace (main/config_store.c) */
    static const char *const OTHERS[] = {"ssid",  "pass",     "sendkey",   "orient",    "kbd_layout",
                                         "upd_unasked", "lan_pin", "ui_bright", "ui_aon", "ui_dim_s",
                                         "ui_bt", "ui_beep_vol", "phrases", STTPROF_KEY_IN_USE};
    const char *all[STTPROF_COUNT * 6];
    int n = 0;
    for (int k = 0; k < STTPROF_COUNT; k++) {
        const sttprof_keys_t *s = sttprof_keys(k);
        const char *f[6] = {s->name, s->url, s->model, s->lang, s->key, s->cert};
        for (int i = 0; i < 6; i++) all[n++] = f[i];
    }
    CHECK(strlen(STTPROF_KEY_IN_USE) <= 15);
    for (int i = 0; i < n; i++) {
        CHECK(strlen(all[i]) > 0 && strlen(all[i]) <= 15);
        for (int j = i + 1; j < n; j++) CHECK(strcmp(all[i], all[j]) != 0);
        for (size_t o = 0; o < sizeof(OTHERS) / sizeof(OTHERS[0]); o++) CHECK(strcmp(all[i], OTHERS[o]) != 0);
    }

    /* --- which exist --- */
    CHECK(sttprof_used(0, ""));  /* always: an empty endpoint is the default one */
    CHECK(!sttprof_used(1, "")); /* a free slot */
    CHECK(!sttprof_used(3, ""));
    CHECK(sttprof_used(1, "https://api.groq.com/openai/v1/audio/transcriptions"));

    /* --- what a load reads --- */
    bool exists = false;
    /* A profile that is there: every field, and it exists */
    static const stored_t GROQ[] = {
        {"p1_name", "Groq"},
        {"p1_url", "https://api.groq.com/openai/v1"},
        {"p1_model", "whisper-large-v3"},
        {"p1_lang", "sv"},
        {"p1_key", "gsk-1"},
        {"stt_name", "the first profile's, not this one's"},
    };
    CHECK_EQ_INT(load(1, GROQ, 6, NULL, &exists), 0);
    CHECK(exists);
    CHECK_EQ_STR(f_name, "Groq");
    CHECK_EQ_STR(f_url, "https://api.groq.com/openai/v1");
    CHECK_EQ_STR(f_model, "whisper-large-v3");
    CHECK_EQ_STR(f_lang, "sv");
    CHECK_EQ_STR(f_key, "gsk-1");
    /* A slot with no endpoint is no profile, whatever else is under its keys (a delete or a save cut short by a
     * power cut leaves such): all of it reads empty, the key above all, and none of it is even asked for */
    static const stored_t LEFT_BEHIND[] = {
        {"p1_name", "Groq"}, {"p1_model", "whisper-large-v3"}, {"p1_lang", "sv"}, {"p1_key", "gsk-1"}};
    CHECK_EQ_INT(load(1, LEFT_BEHIND, 4, NULL, &exists), 0);
    CHECK(!exists);
    CHECK(all_empty());
    CHECK_EQ_STR(store.asked, " p1_url");
    /* The same for an endpoint that does not fit its field: read as not stored, so no profile, and no key of one */
    static const stored_t TOO_LONG[] = {
        {"p3_url", "https://a-host-with-a-name-far-longer-than-the-field-it-is-read-into.example/v1"},
        {"p3_name", "Long"},
        {"p3_key", "sk-long"},
    };
    CHECK(strlen(TOO_LONG[0].value) >= sizeof(f_url));
    CHECK_EQ_INT(load(3, TOO_LONG, 3, NULL, &exists), 0);
    CHECK(!exists);
    CHECK(all_empty());
    CHECK_EQ_INT(store.reads, 1);
    /* An empty endpoint stored (not merely absent) is none either */
    static const stored_t EMPTY_URL[] = {{"p2_url", ""}, {"p2_key", "sk-2"}};
    CHECK_EQ_INT(load(2, EMPTY_URL, 2, NULL, &exists), 0);
    CHECK(!exists);
    CHECK(all_empty());
    /* Nothing stored at all: no profile, and nothing of what the buffers held before */
    CHECK_EQ_INT(load(2, NULL, 0, NULL, &exists), 0);
    CHECK(!exists);
    CHECK(all_empty());
    /* Profile 0 always exists: with no endpoint it is the default service's record, and its other fields are its */
    static const stored_t FIRST[] = {{"stt_name", "Mine"}, {"stt_lang", "pt"}, {"apikey", "sk-0"}};
    CHECK_EQ_INT(load(0, FIRST, 3, NULL, &exists), 0);
    CHECK(exists);
    CHECK_EQ_STR(f_name, "Mine");
    CHECK_EQ_STR(f_url, "");
    CHECK_EQ_STR(f_model, "");
    CHECK_EQ_STR(f_lang, "pt");
    CHECK_EQ_STR(f_key, "sk-0");
    CHECK_EQ_INT(store.reads, 5);
    /* The store's error comes back, from the endpoint's read or a later one, and then nothing is half read */
    CHECK_EQ_INT(load(1, GROQ, 6, "p1_url", &exists), STORE_ERROR);
    CHECK(!exists);
    CHECK(all_empty());
    CHECK_EQ_INT(store.reads, 1);
    CHECK_EQ_INT(load(1, GROQ, 6, "p1_key", &exists), STORE_ERROR);
    CHECK(all_empty());
    CHECK_EQ_INT(load(0, FIRST, 3, "stt_lang", &exists), STORE_ERROR);
    CHECK(all_empty());

    /* --- whether a save keeps the stored key --- */
    CHECK(sttprof_keeps_key(true, false, false));   /* an existing profile, saved with its key field empty */
    CHECK(!sttprof_keeps_key(true, true, false));   /* a key in the save takes its place */
    CHECK(!sttprof_keeps_key(true, false, true));   /* clearkey: deleted */
    CHECK(!sttprof_keeps_key(true, true, true));
    /* A slot that held no profile gives its new one no key, whatever the save says or leaves out */
    CHECK(!sttprof_keeps_key(false, false, false));
    CHECK(!sttprof_keeps_key(false, false, true));
    CHECK(!sttprof_keeps_key(false, true, false));

    /* --- which is in use --- */
    CHECK_EQ_INT(sttprof_in_use(0, 0x1), 0);
    CHECK_EQ_INT(sttprof_in_use(2, 0x5), 2);
    CHECK_EQ_INT(sttprof_in_use(2, 0x3), 0); /* removed: back to the first */
    CHECK_EQ_INT(sttprof_in_use(-1, 0xf), 0);
    CHECK_EQ_INT(sttprof_in_use(STTPROF_COUNT, 0xff), 0);
    CHECK_EQ_INT(sttprof_in_use(255, 0xf), 0); /* whatever a corrupt store holds */

    /* --- what the screens call them --- */
    char s[25];
    sttprof_host("https://api.openai.com/v1/audio/transcriptions", s, sizeof(s));
    CHECK_EQ_STR(s, "api.openai.com");
    sttprof_host("http://10.0.0.2:8000/v1/audio/transcriptions", s, sizeof(s));
    CHECK_EQ_STR(s, "10.0.0.2:8000");
    sttprof_host("http://whisper.lan", s, sizeof(s));
    CHECK_EQ_STR(s, "whisper.lan");
    sttprof_host("", s, sizeof(s));
    CHECK_EQ_STR(s, "");
    sttprof_host("https://a-very-long-host-name.example.com/v1", s, 8);
    CHECK_EQ_STR(s, "a-very-");

    sttprof_title(1, "Groq", "https://api.groq.com/openai/v1/audio/transcriptions", s, sizeof(s));
    CHECK_EQ_STR(s, "Groq");
    sttprof_title(1, "", "https://api.groq.com/openai/v1/audio/transcriptions", s, sizeof(s));
    CHECK_EQ_STR(s, "api.groq.com");
    sttprof_title(2, "", "", s, sizeof(s));
    CHECK_EQ_STR(s, "Profile 3");
    /* The VocaKey server is called that, not "vocakey.dev": only its own endpoint, and only without a name */
    sttprof_title(0, "", VKSERVER_URL, s, sizeof(s));
    CHECK_EQ_STR(s, "VocaKey server");
    sttprof_title(3, "  ", VKSERVER_URL, s, sizeof(s));
    CHECK_EQ_STR(s, "VocaKey server");
    sttprof_title(0, "Work", VKSERVER_URL, s, sizeof(s));
    CHECK_EQ_STR(s, "Work");
    sttprof_title(1, "", "https://vocakey.dev/v2/other", s, sizeof(s));
    CHECK_EQ_STR(s, "vocakey.dev");
    sttprof_title(0, "", VKSERVER_URL, s, 8);
    CHECK_EQ_STR(s, "VocaKey");
    sttprof_title(1, "   ", "https://api.groq.com/openai/v1/audio/transcriptions", s, sizeof(s));
    CHECK_EQ_STR(s, "api.groq.com"); /* spaces are no name, as the page has it */
    /* A name at its limit (24 bytes of UTF-8) fits the name's own buffer whole */
    sttprof_title(0, "Sjuksköterska på jobb", "", s, sizeof(s));
    CHECK_EQ_STR(s, "Sjuksköterska på jobb");

    CHECK(sttprof_name_ok(""));
    CHECK(sttprof_name_ok("Home server"));
    CHECK(sttprof_name_ok("Café ☕"));
    CHECK(!sttprof_name_ok("two\nlines"));
    CHECK(!sttprof_name_ok("tab\there"));
    CHECK(!sttprof_name_ok("del\x7f"));
})
