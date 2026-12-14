# The website, the installer's firmware and the transcription API: one Bun server (build/, from `bun run build`) on
# port 80, where CapRover expects the app, as nginx was. CI's assemble job builds the image from build/, with the four
# parts and the merged image in build/client/firmware/, checked first; then it runs the image and checks what it serves
# (scripts/check-server.ts). The deploy job runs it on CapRover at https://vocakey.dev/. The same image from a checkout:
#   tools/release.sh && (cd web && bun install && bun run build)
#   docker build -t vocakey-site web && docker run --rm -p 8080:80 -e STT_ENGINE=mock vocakey-site
#
# Debian (glibc), not Alpine: the speech engine is a native addon built for glibc. The tag is Bun's version, the one
# web/package.json pins (packageManager); the build stops if the two differ.
FROM oven/bun:1.4.5-slim
WORKDIR /app
ENV NODE_ENV=production

# What the built server loads when it runs: package.json's dependencies and nothing else. The site's own packages are
# bundled into build/. Installed here, in the image, so that a native addon is the one for this platform.
COPY package.json bun.lock ./
RUN bun -e 'const pinned = require("./package.json").packageManager; if (pinned !== `bun@${Bun.version}`) { console.error(`package.json pins ${pinned}, this image is bun@${Bun.version}`); process.exit(1); }' \
    && bun install --production --frozen-lockfile

COPY build build
# The two scripts the image runs: the one below, and the check CI runs in its container, which reads the API's key
# from where the server's source keeps it
COPY scripts/compress.ts scripts/check-server.ts scripts/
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
