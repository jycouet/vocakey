#include "core/sttfmt.h"

#include "core/vkserver.h"

sttfmt_t sttfmt_for(const char *url, bool flac)
{
    if (!flac || url == 0) {
        return STTFMT_WAV;
    }
    return vkserver_host(url) || vkserver_host_is(url, STTFMT_OPENAI_HOST) ? STTFMT_FLAC : STTFMT_WAV;
}

const char *sttfmt_filename(sttfmt_t f) { return f == STTFMT_FLAC ? "audio.flac" : "audio.wav"; }

const char *sttfmt_mime(sttfmt_t f) { return f == STTFMT_FLAC ? "audio/flac" : "audio/wav"; }
