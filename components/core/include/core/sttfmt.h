/* What a recording is uploaded as: FLAC where the service is known to take it, WAV everywhere else.
 *
 * FLAC (core/flacenc.h) is the same samples in about half the bytes, which a slow or lossy Wi-Fi link sends in about
 * half the time. It goes to two services, by their host (vkserver_host_is(), however the endpoint is spelled):
 *  - the VocaKey server, which decodes it (web/src/lib/server/stt/flac.ts);
 *  - OpenAI's API, whose transcription endpoint lists flac among the files it takes, for every model.
 * Any other endpoint ("Use my server": whisper.cpp, faster-whisper, LocalAI ...) gets the WAV it always got, with its
 * length up front: some take nothing else.
 *
 * A FLAC upload is sent as it is encoded, in HTTP chunks (Transfer-Encoding: chunked), since its length is known only
 * at its end: main/stt_client.c. Both services take a chunked request. */
#pragma once

#include <stdbool.h>

#define STTFMT_OPENAI_HOST "api.openai.com"

typedef enum {
    STTFMT_WAV,  /* 16-bit PCM in a WAV file, Content-Length up front */
    STTFMT_FLAC, /* FLAC, chunked */
} sttfmt_t;

/* The format for an upload to `url`. `flac` is whether FLAC may be sent at all (CONFIG_VOCAKEY_UPLOAD_FLAC): with
 * it off, WAV everywhere. */
sttfmt_t sttfmt_for(const char *url, bool flac);

/* The file part's name and Content-Type. OpenAI's API wants a name with the format's extension. */
const char *sttfmt_filename(sttfmt_t f);
const char *sttfmt_mime(sttfmt_t f);
