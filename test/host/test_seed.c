#include "core/seed.h"
#include "test_util.h"

/* The example file itself: what a copy of it, main/secrets.h, starts with */
#include "../../main/secrets.example.h"

TEST_MAIN("seed", {
    /* --- a copy of the example left as it is seeds nothing: no network, no key --- */
    CHECK_EQ_STR(VOCAKEY_WIFI_SSID, SEED_EXAMPLE_SSID);
    CHECK_EQ_STR(VOCAKEY_OPENAI_API_KEY, SEED_EXAMPLE_KEY);
    CHECK(!seed_given(VOCAKEY_WIFI_SSID, SEED_EXAMPLE_SSID));
    CHECK(!seed_given(VOCAKEY_OPENAI_API_KEY, SEED_EXAMPLE_KEY));

    /* --- a value that was filled in is given --- */
    CHECK(seed_given("HomeWiFi", SEED_EXAMPLE_SSID));
    CHECK(seed_given("sk-proj-0123456789", SEED_EXAMPLE_KEY));
    CHECK(seed_given("sk-....", SEED_EXAMPLE_KEY)); /* only the example's own text is the example */
    CHECK(seed_given("sk-..", SEED_EXAMPLE_KEY));
    CHECK(seed_given("your-ssid", SEED_EXAMPLE_KEY)); /* each against its own */

    /* --- an emptied one is not: with the network filled in and the key emptied, the device is to start on the
     * VocaKey server, which needs no key, not on OpenAI's endpoint with none to show it --- */
    CHECK(!seed_given("", SEED_EXAMPLE_KEY));
    CHECK(!seed_given("", SEED_EXAMPLE_SSID));
})
