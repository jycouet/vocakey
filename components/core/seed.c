#include "core/seed.h"

#include <string.h>

bool seed_given(const char *value, const char *example)
{
    return value[0] != '\0' && strcmp(value, example) != 0;
}
