/* The VocaKey server: the free transcription service at vocakey.dev, OpenAI-compatible, with no account and no API
 * key. It is what a device uses until it is given another (main/config_store.h's default endpoint is VKSERVER_URL),
 * and what "Use VocaKey server" on the settings page sets a profile to: such a profile is simply one whose endpoint
 * is VKSERVER_URL, with nothing more stored. What the firmware has to know of it is here, pure, so that the host
 * tests hold it:
 *
 *  - which endpoint is its: the screens then say "VocaKey server" rather than its host (core/sttprof.c), and its
 *    answers are read as its own (main/stt_client.c);
 *  - that no API key ever goes to it. The settings page deletes a profile's key when it switches the profile to the
 *    VocaKey server, but a key can be stored beside that endpoint all the same: by a settings file, by a page from
 *    older firmware, by main/secrets.h. So the request itself leaves the key out (main/stt_client.c). */
#pragma once

#include <stdbool.h>

#define VKSERVER_HOST "vocakey.dev"
#define VKSERVER_URL  "https://" VKSERVER_HOST "/v1/audio/transcriptions"
/* What the screens call a profile there that has no name of its own. */
#define VKSERVER_NAME "VocaKey server"

/* Whether an endpoint is the VocaKey server's: VKSERVER_URL, to the letter, as the settings page writes it. */
bool vkserver_is(const char *url);

/* Whether a request to this endpoint goes without the API key: it is at the VocaKey server's host, whatever its
 * scheme, port and path, and however the host is spelled (upper case, a dot at its end, a "user@" before it). Wider
 * than vkserver_is() on purpose: a key must not reach that host by a slip in the path either. */
bool vkserver_keyless(const char *url);
