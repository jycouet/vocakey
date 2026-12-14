/* main/secrets.h: an optional file (a copy of main/secrets.example.h, gitignored) from which a bench build seeds NVS
 * on its first boot, so that it skips the setup hotspot (main/config_store.c). Which of its values were filled in is
 * here, pure, so that the host tests hold it. */
#pragma once

#include <stdbool.h>

/* What main/secrets.example.h has where a value goes: a copy left as it is seeds nothing. */
#define SEED_EXAMPLE_SSID "your-ssid"
#define SEED_EXAMPLE_KEY  "sk-..."

/* Whether a value of that file was filled in: not empty, and not `example`, what the example file has in its place.
 * The network decides whether anything is seeded at all. The API key decides which service the device starts on:
 * with one, OpenAI's, where that key goes; without one, the VocaKey server, which needs none. An emptied key
 * (#define VOCAKEY_OPENAI_API_KEY "") is no key: taken for one, it would put the device on OpenAI's endpoint with
 * nothing to show there, and every dictation would fail as unauthorised. */
bool seed_given(const char *value, const char *example);
