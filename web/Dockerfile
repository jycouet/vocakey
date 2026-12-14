# The website, the installer's firmware and the transcription API: one Bun server (build/, from `bun run build`) on
# port 80, where CapRover expects the app, as nginx was. CI's assemble job builds the image from build/, with the four
# parts and the merged image in build/client/firmware/, checked first; then it runs the image and checks what it serves
# (scripts/check-server.ts) and that its ONNX Runtime runs a model (scripts/check-runtime.ts). The deploy job runs it
# on CapRover at https://vocakey.dev/. The same image from a checkout:
#   tools/release.sh && (cd web && bun install && bun run build)
#   docker build -t vocakey-site web && docker run --rm -p 8080:80 -e STT_ENGINE=mock vocakey-site
# and with the speech model, from a folder that has it or gets it (295 MB) in place of the mock engine:
#   docker run --rm -p 8080:80 -v "$PWD/web/.model:/data/model" vocakey-site
#
# Debian (glibc), not Alpine: ONNX Runtime, which runs the speech model, is built for glibc. The tag is Bun's
# version, the one web/package.json pins (packageManager); the build stops if the two differ.
FROM oven/bun:1.4.5-slim
WORKDIR /app
ENV NODE_ENV=production

# What the built server loads when it runs: package.json's dependencies and nothing else. The site's own packages are
# bundled into build/.
#
# onnxruntime-node, which runs the speech model, comes with ONNX Runtime for every platform (297 MB). Only this
# image's is kept: 46 MB for linux/x64. TARGETARCH is what the image is built for (amd64 in CI), so the one kept is
# the one that runs. Bun's own copy of every package it installed (its cache, the 297 MB again) goes too, in this
# same step, so that neither is in a layer.
#
# No package's scripts run (--ignore-scripts). None is needed: ONNX Runtime comes built. And onnxruntime-node's
# postinstall must not run: it only fetches the GPU providers. Bun would not run it anyway, unless package.json
# trusted the package (trustedDependencies): do not add it there.
ARG TARGETARCH
COPY package.json bun.lock ./
RUN bun -e 'const pinned = require("./package.json").packageManager; if (pinned !== `bun@${Bun.version}`) { console.error(`package.json pins ${pinned}, this image is bun@${Bun.version}`); process.exit(1); }' \
    && bun install --production --frozen-lockfile --ignore-scripts \
    && rm -rf "$(bun pm cache)" \
    && case "${TARGETARCH:-$(uname -m)}" in \
         amd64|x86_64) keep=linux/x64 ;; \
         arm64|aarch64) keep=linux/arm64 ;; \
         *) echo "onnxruntime-node has no build for ${TARGETARCH:-$(uname -m)}" >&2; exit 1 ;; \
       esac \
    && cd node_modules/onnxruntime-node/bin/napi-v6 \
    && test -f "$keep/onnxruntime_binding.node" \
    && for dir in */*; do [ "$dir" = "$keep" ] || rm -rf "$dir"; done \
    && rmdir --ignore-fail-on-non-empty * \
    && echo "onnxruntime-node: kept $keep, $(du -sh . | cut -f1); node_modules $(du -sh /app/node_modules | cut -f1)"

COPY build build
# The scripts that run in the image: the one below, and the two checks CI runs in its container. check-server.ts reads
# the API's key from where the server's source keeps it; check-runtime.ts runs a model on the ONNX Runtime kept above,
# which nothing else here loads before the server does
COPY scripts/compress.ts scripts/check-server.ts scripts/check-runtime.ts scripts/
COPY src/lib/server/stt/key.ts src/lib/server/stt/key.ts
# The firmware's .gz and .br copies, made once here and not on every request (src/lib/server/front.ts sends them).
# The site's other files got theirs when it was built.
RUN bun scripts/compress.ts build/client/firmware

# The server runs as root: it binds port 80, and it writes the model into /data/model, which is a CapRover persistent
# directory there (/data), so that the model is downloaded once and not at every deploy. Without one it is downloaded
# at every start of a new container.
#
# CapRover's nginx is the one proxy in front, and puts the client's address last in X-Forwarded-For: that is the
# address a client's requests are counted by (STT_PER_IP). With another proxy in front of that one, XFF_DEPTH is 2.
# GET /v1/whoami shows which address the server took: after a deploy it should be your own.
ENV HOST=0.0.0.0 \
    PORT=80 \
    MODEL_DIR=/data/model \
    ADDRESS_HEADER=X-Forwarded-For \
    XFF_DEPTH=1
EXPOSE 80
CMD ["bun", "./build"]
