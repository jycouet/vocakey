#include <string.h>

#include "core/vkserver.h"
#include "test_util.h"

TEST_MAIN("vkserver", {
    /* --- which endpoint is the VocaKey server's: its URL, to the letter --- */
    CHECK_EQ_STR(VKSERVER_URL, "https://vocakey.dev/v1/audio/transcriptions");
    CHECK(vkserver_is("https://vocakey.dev/v1/audio/transcriptions"));
    CHECK(!vkserver_is("https://vocakey.dev/v1/audio/transcriptions/"));
    CHECK(!vkserver_is("http://vocakey.dev/v1/audio/transcriptions"));
    CHECK(!vkserver_is("https://VOCAKEY.dev/v1/audio/transcriptions"));
    CHECK(!vkserver_is("https://vocakey.dev"));
    CHECK(!vkserver_is("https://api.openai.com/v1/audio/transcriptions"));
    CHECK(!vkserver_is(""));

    /* --- no API key goes to its host: the URL itself, and anything else there --- */
    CHECK(vkserver_keyless(VKSERVER_URL));
    CHECK(vkserver_keyless("https://vocakey.dev/v1/audio/transcriptions/"));
    CHECK(vkserver_keyless("https://vocakey.dev/v2/anything?model=x"));
    CHECK(vkserver_keyless("https://vocakey.dev"));
    CHECK(vkserver_keyless("https://vocakey.dev/"));
    CHECK(vkserver_keyless("https://vocakey.dev?x=1"));
    CHECK(vkserver_keyless("https://vocakey.dev#top"));
    CHECK(vkserver_keyless("http://vocakey.dev/v1/audio/transcriptions"));   /* plain http: the same host */
    CHECK(vkserver_keyless("https://vocakey.dev:443/v1/audio/transcriptions"));
    CHECK(vkserver_keyless("https://vocakey.dev:8443/"));
    CHECK(vkserver_keyless("https://VocaKey.DEV/v1/audio/transcriptions")); /* a host name has no case */
    CHECK(vkserver_keyless("HTTPS://VOCAKEY.DEV/V1"));
    CHECK(vkserver_keyless("https://vocakey.dev./v1/audio/transcriptions")); /* the same host, spelled in full */
    CHECK(vkserver_keyless("https://vocakey.dev.:443/"));
    /* The device refuses an '@' in an endpoint, but one stored by other means still names this host */
    CHECK(vkserver_keyless("https://user@vocakey.dev/v1/audio/transcriptions"));
    CHECK(vkserver_keyless("https://user:pw@vocakey.dev:443/"));
    CHECK(vkserver_keyless("https://a@b@vocakey.dev/"));
    CHECK(vkserver_keyless("vocakey.dev/v1/audio/transcriptions"));          /* no scheme */
    CHECK(vkserver_keyless("vocakey.dev/v1?next=https://example.com/"));     /* a "://" in the query is no scheme */

    /* --- and every other host keeps its key --- */
    CHECK(!vkserver_keyless("https://api.openai.com/v1/audio/transcriptions"));
    CHECK(!vkserver_keyless("http://192.168.1.50:8000/v1/audio/transcriptions"));
    CHECK(!vkserver_keyless("https://vocakey.dev.example.com/v1/audio/transcriptions"));
    CHECK(!vkserver_keyless("https://example.com/vocakey.dev/v1/audio/transcriptions"));
    CHECK(!vkserver_keyless("https://example.com/?to=https://vocakey.dev/"));
    CHECK(!vkserver_keyless("https://example.com#vocakey.dev"));
    CHECK(!vkserver_keyless("https://vocakey.dev@example.com/"));            /* a user name, not the host */
    CHECK(!vkserver_keyless("https://notvocakey.dev/"));
    CHECK(!vkserver_keyless("https://api.vocakey.dev/"));                    /* another host */
    CHECK(!vkserver_keyless("https://vocakey.de/"));
    CHECK(!vkserver_keyless("https://vocakey.devs/"));
    CHECK(!vkserver_keyless("https://vocakey.dev../"));
    CHECK(!vkserver_keyless("https://vocakey-dev/"));
    CHECK(!vkserver_keyless("https://"));
    CHECK(!vkserver_keyless("https://:443/"));
    CHECK(!vkserver_keyless("https://./"));
    CHECK(!vkserver_keyless(""));
})
