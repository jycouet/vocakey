/* OPTIONAL development convenience.
 *
 * The firmware does not need this file. With no stored credentials it raises a
 * setup access point and asks for them; that is the normal path.
 *
 * If you copy this to main/secrets.h and fill it in, config_store.c seeds NVS
 * from it on first boot so a bench build skips the portal. secrets.h is
 * gitignored. Never build a binary you intend to share from a tree that
 * contains it -- your credentials end up inside the image.
 *
 * See docs/security.md. */
#pragma once

#define VOCAKEY_WIFI_SSID     "your-ssid"
#define VOCAKEY_WIFI_PASSWORD "your-password"

/* Optional: an OpenAI API key. With one, profile 1 is set to OpenAI ("Use my
 * server"); left as it is, or emptied, the device starts on the VocaKey
 * server, which needs no key. (What counts as left as it is: core/seed.h.) */
#define VOCAKEY_OPENAI_API_KEY "sk-..."
