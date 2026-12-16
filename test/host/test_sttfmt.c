/* core/sttfmt.c: FLAC to the VocaKey server and OpenAI, by their hosts; WAV to everything else. */
#include "core/sttfmt.h"
#include "core/vkserver.h"
#include "test_util.h"

TEST_MAIN("sttfmt", {
    /* The two services that take FLAC, however their endpoints are spelled */
    CHECK(sttfmt_for(VKSERVER_URL, true) == STTFMT_FLAC);
    CHECK(sttfmt_for("https://VocaKey.dev:443/v1/audio/transcriptions", true) == STTFMT_FLAC);
    CHECK(sttfmt_for("https://api.openai.com/v1/audio/transcriptions", true) == STTFMT_FLAC);
    CHECK(sttfmt_for("https://API.OpenAI.com./v1/audio/transcriptions", true) == STTFMT_FLAC);
    CHECK(sttfmt_for("https://api.openai.com:443/v1/audio/translations", true) == STTFMT_FLAC);

    /* With FLAC off, neither */
    CHECK(sttfmt_for(VKSERVER_URL, false) == STTFMT_WAV);
    CHECK(sttfmt_for("https://api.openai.com/v1/audio/transcriptions", false) == STTFMT_WAV);

    /* Everything else gets the WAV it always got: a server of one's own may take nothing else */
    CHECK(sttfmt_for("http://192.168.1.50:8000/v1/audio/transcriptions", true) == STTFMT_WAV);
    CHECK(sttfmt_for("https://api.groq.com/openai/v1/audio/transcriptions", true) == STTFMT_WAV);
    CHECK(sttfmt_for("https://openai.com/v1/audio/transcriptions", true) == STTFMT_WAV);
    CHECK(sttfmt_for("https://api.openai.com.example.com/v1/audio/transcriptions", true) == STTFMT_WAV);
    CHECK(sttfmt_for("https://example.com/api.openai.com/v1/audio/transcriptions", true) == STTFMT_WAV);
    CHECK(sttfmt_for("https://api.openai.com@example.com/", true) == STTFMT_WAV);
    CHECK(sttfmt_for("", true) == STTFMT_WAV);
    CHECK(sttfmt_for(NULL, true) == STTFMT_WAV);

    /* The file part says what it is: OpenAI goes by the name's extension */
    CHECK_EQ_STR(sttfmt_filename(STTFMT_FLAC), "audio.flac");
    CHECK_EQ_STR(sttfmt_mime(STTFMT_FLAC), "audio/flac");
    CHECK_EQ_STR(sttfmt_filename(STTFMT_WAV), "audio.wav");
    CHECK_EQ_STR(sttfmt_mime(STTFMT_WAV), "audio/wav");
})
