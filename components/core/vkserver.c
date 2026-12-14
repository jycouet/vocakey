#include "core/vkserver.h"

#include <stddef.h>
#include <string.h>

bool vkserver_is(const char *url)
{
    return strcmp(url, VKSERVER_URL) == 0;
}

/* ASCII only, and no <strings.h>: glibc hides strncasecmp() under -std=c11. */
static char lower(char c)
{
    return c >= 'A' && c <= 'Z' ? (char)(c - 'A' + 'a') : c;
}

bool vkserver_keyless(const char *url)
{
    /* The authority: after the scheme, if there is one, up to the path, the query or the fragment. A "://" further
     * on (in a query, say) is no scheme. */
    const char *s = url;
    const size_t scheme = strspn(url, "abcdefghijklmnopqrstuvwxyzABCDEFGHIJKLMNOPQRSTUVWXYZ0123456789+-.");
    if (strncmp(url + scheme, "://", 3) == 0) {
        s = url + scheme + 3;
    }
    size_t n = strcspn(s, "/?#");
    /* The host in it: after any "user@", before any ":port". */
    for (size_t i = n; i > 0; i--) {
        if (s[i - 1] == '@') {
            s += i;
            n -= i;
            break;
        }
    }
    size_t h = 0;
    while (h < n && s[h] != ':') {
        h++;
    }
    /* "vocakey.dev." is the same host, spelled in full */
    if (h > 0 && s[h - 1] == '.') {
        h--;
    }
    if (h != sizeof(VKSERVER_HOST) - 1) {
        return false;
    }
    for (size_t i = 0; i < h; i++) {
        if (lower(s[i]) != VKSERVER_HOST[i]) {
            return false;
        }
    }
    return true;
}
