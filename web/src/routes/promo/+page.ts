// The promo video's set, which scripts/promo-video.mjs films into static/media/vocakey-promo.mp4. Nothing links to it
// and its robots meta keeps it out of search, but it is prerendered with the rest, so a preview server can serve it as
// well as the dev server.
export const prerender = true;
