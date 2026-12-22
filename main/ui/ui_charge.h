// ui_charge.h — the charging screen: what shows when the cable, and nobody's finger, switched the board on (charge.h).
//
// A layer of its own, over whatever is up, like the setup screen. While it shows for real nothing else of VocaKey
// runs: no Wi-Fi, no Bluetooth, no keyboard, no sound. So it may read the battery (BATTERY()) and nothing of the
// model or the worker's findings. PWR starts VocaKey: the layer then leaves by its own short animation, while the start
// goes on behind it.
//
// The picture. A vessel in the app's own shape, the wave of 10 lobes that the talk button turns into (ui_shape.h),
// slowly turning, filled with emerald to the battery's level, the percentage in it. The charge comes in where the
// cable does: the USB-C port is in the middle of the right edge, so that is where a drop swells, lets go, flies over
// and is swallowed. The vessel gives way to it, the liquid splashes, bubbles rise. Held the other way up, the port is
// on the left, and so are the drops.
//   * coming in: the first drop flies to the middle and opens into the vessel, which then fills up to the level;
//   * charged: full to the brim, no more drops, a check mark for the bolt, its colour slowly breathing;
//   * leaving: the vessel fills, shrinks and is the main screen's big button, in its place, with the main screen
//     coming up around it. So the frame after the last one here changes nothing.
//
// How it is drawn. Vessel, liquid and drops are distances (to the edge, negative inside), joined by a smooth minimum:
// that is what makes them stick together like something wet. They are worked out on a grid of 4 px, near the edges
// only, and are straight lines in between: a square of the grid that no edge crosses is a run of one colour, the rest
// is done per pixel in whole numbers (charge_draw, ch_cells). The digits take their colour from what they lie on,
// pixel by pixel: dark over the liquid, light over the empty vessel, so the surface can go right through them.
//
// It redraws two fifths of the screen, every frame, and takes some 60 % of the instructions the main screen does while
// it listens (counted in QEMU). What costs: the vessel's size (CH_R), the edges in it (the wave behind, the light line)
// and the digits.
//
// All motion goes in steps of 1/60 s from update's dt, with no clock and no chance in it: the same frames every time.
// It may be up for days, so what counts time either stops or goes round. Brightness and dimming are ui_power.h's, as
// for every screen; dimmed, the picture moves a few pixels a minute (shifted()). Nothing here is touched but by the
// frame task, and charge_build() before the first frame.
// Included from ui.cpp, before ui_power.h.

#define CH_R 108.0f       // the vessel; its middle is the big button's, the middle of the screen
#define CH_LOBE 4.0f      // the depth of its lobes
#define CH_SEED_R 17.0f   // the drop it opens from
#define CH_BTN_R 64.0f    // the big button at rest (rc_shape, ui_record.h): what it leaves as
#define CH_PORT_Y 230.0f  // the USB-C port, down the right edge
#define CH_PWR_Y 357.0f   // and the PWR button below it
#define CH_GOO 22.0f      // how far apart two shapes start to reach for each other (small ones, less: ChCircle)
#define CH_NOTE_Y 388.0f
#define CH_LIP 2.6f       // the light line along the liquid's surface
#define CH_OUT_S 0.45f    // the way out
#define CH_ROUND (20 * HALO_PI)  // s: every sine of CH.wave below goes round a whole number of times in it

#define CH_DEEP 0x0C9A6C  // the liquid at the bottom of the vessel (C_PRIMARY at its surface)
#define CH_BACK 0x146B50  // the wave behind the front one

#define CH_DROPS 6
#define CH_BUBBLES 8
#define CH_NODES 31  // of the surface, 8 px apart
#define CH_GRID (HALO_W / 4 + 1)

static HaloSpringK K_CH_BLOOM, K_CH_FLY, K_CH_LEVEL, K_CH_JOLT, K_CH_DOME, K_CH_ROLL;

struct ChDrop {
  float x, y, vx, vy, r;  // on the screen, px and px/s
  uint8_t st;             // 0 — none, 1 — on its way, 2 — in the vessel, falling, 3 — in the liquid, dissolving,
                          // 4 — thrown up by a splash
};
struct ChBubble {
  float x, y, r, ph;  // from the vessel's middle
};
struct ChDigit {  // a character of the percentage: the one shown and the one leaving, as HaloRoll does it
  char now, old;
  HaloSpring t, x;  // the change, 0 → 1; the pen, from the middle
  float wait, old_x;
};
struct ChCircle {
  float x, y, r;
  float goo() const { return fminf(CH_GOO, 2 * r); }
};
// Where something wet is: rows of the screen, and points of the grid, so that a band holds whole squares
struct ChBox {
  int16_t i0, i1, y0, y1;  // i1 <= i0 — nowhere
  void take(float x0, float ya, float x1, float yb) {  // and this too
    const int a = constrain(halo_floor(x0 / 4), 0, CH_GRID - 1), b = constrain((int)(x1 / 4) + 1, 0, CH_GRID - 1);
    const int c = max(halo_floor(ya), 0), d = min((int)yb + 1, H - 1);
    if (a >= b || c > d) return;
    if (i1 <= i0) i0 = a, i1 = b, y0 = c, y1 = d;
    else i0 = min((int)i0, a), i1 = max((int)i1, b), y0 = min((int)y0, c), y1 = max((int)y1, d);
  }
};

static struct {
  bool up, leaving, bolt_on;
  float t, out;                    // s since it came up, no further than a minute; since it began to leave
  uint32_t step;                   // and in steps, with no end
  float wave;                      // s, back to 0 at CH_ROUND: what the surface goes by
  float breath;                    // 0..1: charged, the colour breathes
  HaloSpring r, fly, level;        // the vessel's radius; its way in, px from the middle; 0..1 of its height
  HaloSpring jolt, squash, lobe;   // a drop's push: sideways, px; its width against its height; the lobes' depth
  HaloSpring dome, icon;           // the drop swelling at the port, px out of the edge; the bolt's size
  float turn;                      // the vessel's rotation
  float next;                      // s to the next drop
  int seq, bseq;                   // drops and bubbles so far
  float h[CH_NODES], v[CH_NODES];  // the surface: how far below its level, px, and how fast
  ChDrop drop[CH_DROPS];
  ChBubble bub[CH_BUBBLES];
  ChDigit dig[4];                  // up to three digits and "%"
  char text[5];
  float state_for;                 // s the battery has said something else than the screen does
  int state;                       // CH_WAIT…
} CH;

// What charge_draw needs, made once a frame
static struct {
  float cx, cy, sx, sy;     // the vessel's middle, and its squash
  float ly;                 // the liquid's level
  ShapeK k;
  float ro;                 // no part of the vessel is farther out than this
  ChCircle c[CH_DROPS * 2 + 2];
  int n;                    // of them in use
  int16_t front[CH_GRID], back[CH_GRID];  // the two waves' surface at every 4th column, 1/16 px down the screen
  int high, low;            // above the one there is no liquid, below the other nothing else (1/16 px)
  uint32_t top, deep, behind, empty, lip;
  float num;                // the opacity of what is in the vessel: the digits, the icon, the bubbles
  float main;               // the main screen coming up, 0..1
  ChBox was[CH_DROPS + 2], now[CH_DROPS + 2];  // what was drawn where: vessel, port, drops
} CD;
static Line ch_title, ch_note;
static Item ch_pwr;

enum { CH_WAIT, CH_CHARGING, CH_FULL, CH_IDLE };

// Once, before the first frame
static void charge_build() {
  K_CH_BLOOM = halo_spring(0.46f, 0.58f);
  K_CH_FLY = halo_spring(0.34f, 1);
  K_CH_LEVEL = halo_spring(1.0f, 0.72f);
  K_CH_JOLT = halo_spring(0.36f, 0.38f);
  K_CH_DOME = halo_spring(0.26f, 0.55f);
  K_CH_ROLL = halo_spring(0.55f, 0.72f);
}

// ---------- The liquid's surface: a row of springs that pull on each other ----------
static float ch_level_y() {  // from the vessel's middle
  return CH.r.x * (1 - 2 * CH.level.x);
}
static void ch_push(float x, float v, float wide) {  // x — from the vessel's middle; v — px/s, down is positive
  for (int i = 0; i < CH_NODES; i++) {
    const float d = ((i - CH_NODES / 2) * 8 - x) / wide;
    if (fabsf(d) < 1) CH.v[i] += v * (1 - d * d);
  }
}
static void ch_surface_step() {
  float a[CH_NODES];
  const float dry = constrain((CH.r.x - ch_level_y()) * 0.45f, 0.0f, 26.0f);  // never down to the vessel's bottom
  for (int i = 0; i < CH_NODES; i++) {
    const float l = CH.h[i ? i - 1 : 0], r = CH.h[i < CH_NODES - 1 ? i + 1 : i];
    a[i] = (l + r - 2 * CH.h[i]) * 0.20f - CH.h[i] * 0.006f;
  }
  for (int i = 0; i < CH_NODES; i++) {
    CH.v[i] = (CH.v[i] + a[i] * 60) * 0.975f;
    CH.h[i] = constrain(CH.h[i] + CH.v[i] / 60, -26.0f, dry);
  }
}
static float ch_surface_y(float x) {
  const int i = constrain((int)lroundf(x / 8) + CH_NODES / 2, 0, CH_NODES - 1);
  return ch_level_y() + CH.h[i];
}

// ---------- Bubbles ----------
static float ch_vary(int k, int salt) {  // 0..1, the same every time: what makes one drop or bubble unlike the next
  uint32_t h = (uint32_t)(k * 73 + salt) * 2654435761u;
  h ^= h >> 15, h *= 2246822519u, h ^= h >> 13;
  return (h & 1023) / 1023.0f;
}
static void ch_bubble(float x, float y, float r) {
  y = fminf(y, sqrtf(fmaxf(CH_R * CH_R - x * x, 0)) - CH_LOBE - r - 6);
  for (auto &b : CH.bub) {
    if (b.r > 0) continue;
    b = {x, y, r, 6.28f * ch_vary(CH.bseq++, 1)};
    return;
  }
}

// ---------- The percentage ----------
static void ch_text_set(const char *s) {
  if (!strcmp(CH.text, s)) return;
  strlcpy(CH.text, s, sizeof(CH.text));
  const int n = (int)strlen(s);
  int was = 0;
  for (const ChDigit &d : CH.dig) was += d.now != 0;
  float w = 0, pen[4] = {};
  for (int i = 0; i < n; i++) {
    const HaloMask *g = halo_glyph(s[i] == '%' ? n48 : n80, s[i]);
    pen[i] = w + (s[i] == '%' ? 3 : 0) - (n == 4 && i ? 3 : 0), w = pen[i] + (g ? g->adv : 0);  // "100%": closer
  }
  int order = 0;
  for (int i = 3; i >= 0; i--) {  // from the right, one after another; all at once if their places change (9 → 10)
    ChDigit &d = CH.dig[i];
    const char now = i < n ? s[i] : 0;
    if (i < n) d.x.target = pen[i] - w / 2;
    if (now == d.now) continue;
    d.old = d.now, d.old_x = d.x.x, d.now = now, d.wait = !was || was == n ? order++ * 0.06f : 0;
    halo_spring_set(d.t, 0);
    if (i < n) halo_spring_set(d.x, d.x.target);  // the old one leaves from where it was, the new one comes in its own
  }
}

// ---------- One step of 1/60 s ----------
static void ch_reset() {
  memset(&CH, 0, sizeof(CH));
  CH.up = true, CH.state = -1;
  halo_spring_set(CH.r, CH_SEED_R), halo_spring_set(CH.fly, CX + CH_SEED_R + 6), halo_spring_set(CH.level, 1.2f);
  CH.next = 1.3f;
  ch_title.s[0][0] = ch_note.s[0][0] = 0, ch_title.t = ch_note.t = 9;
  line_set(ch_title, "", t_title, C_ON_SURFACE, false), line_set(ch_note, "", t24, DIM, false);
  halo_damage_all();
}

static void ch_drop(float x, float y, float vx, float vy, float r, uint8_t st) {
  for (auto &d : CH.drop) {
    if (d.st) continue;
    d = {x, y, vx, vy, r, st};
    return;
  }
}

static void ch_drop_step(ChDrop &d) {
  const float dt = 1 / 60.0f, side = halo_flipped() ? -1 : 1;
  const float dx = d.x - CX, dy = d.y - CY, R = CH.r.x;
  const float bottom = sqrtf(fmaxf(R * R - dx * dx, 0)) - CH_LOBE - d.r;  // of the vessel, for a drop of this size
  const float below = dy - fminf(ch_surface_y(dx), bottom);               // how far under the surface it is
  if (d.st == 1) {
    d.vx -= side * 1000 * dt;
    // The board was turned over while it flew: it is pulled away, and does not come back
    if (d.x < -80 || d.x > W + 80 || d.y < -80 || d.y > H + 80) {
      d.st = 0;
      return;
    }
    if (dx * dx + dy * dy < (R + 2) * (R + 2)) {  // it is taken in
      // It loses speed to the vessel, and falls beside the digits; with little liquid, nearer the middle, where that is
      d.st = 2, d.vx *= 0.80f - 0.55f * halo_clamp01(CH.level.x);
      CH.jolt.v -= side * (30 + 7 * d.r), CH.squash.v -= 0.09f * d.r, CH.lobe.v += 6 * d.r, CH.icon.v += 0.35f * d.r;
      ch_push(side * R, -10 * d.r, 60);
    }
  } else if (d.st == 2) {
    d.vx *= 0.955f, d.vy += 1100 * dt;
    if (below > -d.r * 0.4f) {
      d.st = 3;
      const float k = expf(-fmaxf(below, 0) / 45);  // taken in under the surface, that hardly stirs
      ch_push(dx, (90 + 0.35f * d.vy) * k * d.r / 10, 28), ch_push(dx, -35 * k * d.r / 10, 64);
      const int n = CH.seq * 3;
      for (int i = 0; i < 3; i++)
        ch_bubble(dx + (ch_vary(n + i, 7) - 0.5f) * 30, dy + 10 + 24 * ch_vary(n + i, 9), 2 + 2.6f * ch_vary(n + i, 5));
      if (k > 0.9f && d.r > 10)
        for (int i = 0; i < 2; i++)
          ch_drop(d.x, d.y - 6, (i ? 34 : -34) + 20 * ch_vary(n + i, 15), -165 - 60 * ch_vary(n + i, 17), 4.2f, 4);
    }
  } else if (d.st == 3) {
    d.vx *= 0.90f, d.vy *= dy > bottom ? 0.5f : 0.92f, d.r -= 42 * dt;
  } else {
    d.vy += 1100 * dt;
    if (d.vy > 0 && below > 2) ch_push(dx, 40, 16), d.st = 0;
  }
  d.x += d.vx * dt, d.y += d.vy * dt;
}

static void ch_step() {
  const float dt = 1 / 60.0f, side = halo_flipped() ? -1 : 1;
  CH.t = fminf(CH.t + dt, 60), CH.step++;
  CH.wave += dt;
  if (CH.wave > CH_ROUND) CH.wave -= CH_ROUND;
  if (CH.leaving) CH.out += dt;

  // The battery, and what the screen says of it. A change is shown once it has lasted: near full the chip goes back
  // and forth between charging and not
  const HaloBattery b = BATTERY();
  const bool has = b.ok && b.present && b.percent >= 0;
  const int st = !b.ok                                    ? CH_WAIT
                 : has && b.charging && b.percent < 100 ? CH_CHARGING
                 : has && b.percent >= 90               ? CH_FULL
                                                        : CH_IDLE;
  CH.state_for = st == CH.state ? 0 : CH.state_for + dt;
  if (st != CH.state && (CH.state <= CH_WAIT || CH.state_for > 2.5f)) CH.state = st, CH.state_for = 0;
  const bool open = CH.t > 0.25f, full = CH.state == CH_FULL, go = CH.leaving;

  // The vessel: in from the port, open, and out as the big button
  CH.fly.target = CH.t > 0.07f || go ? 0 : CH.fly.x;
  CH.r.target = go ? CH_BTN_R : open ? CH_R : CH_SEED_R;
  halo_spring_run(CH.fly, K_CH_FLY, dt), halo_spring_run(CH.r, go ? K_M3X_FAST : K_CH_BLOOM, dt);
  CH.lobe.target = go || !open ? 0 : CH_LOBE, CH.jolt.target = CH.squash.target = 0;
  halo_spring_run(CH.lobe, go ? K_M3_FAST : K_CH_JOLT, dt);
  halo_spring_run(CH.jolt, go ? K_M3_FAST : K_CH_JOLT, dt), halo_spring_run(CH.squash, go ? K_M3_FAST : K_CH_JOLT, dt);
  CH.turn -= dt * (2 * HALO_PI / 10) / (full ? 6 : 4);
  if (CH.turn < -2 * HALO_PI / 10) CH.turn += 2 * HALO_PI / 10;

  // Its liquid: all of the drop it was; spread over the vessel, next to nothing; then up to the level
  float want = 0.07f;
  if (go || (full && b.percent >= 97 && CH.t > 0.5f)) want = 1.12f;  // to the brim
  else if (!open) want = 1.2f;
  else if (CH.t > 0.5f && has) want = 0.07f + 0.86f * b.percent / 100;
  CH.level.target = want;
  halo_spring_run(CH.level, go || CH.t < 0.5f ? K_M3_DEFAULT : K_CH_LEVEL, dt);
  ch_surface_step();
  CH.breath += ((full && !go ? 1 : 0) - CH.breath) * 0.02f;

  // Drops: one swells at the port, lets go, and the next; a big one and a small one after it
  const bool feed = CH.state == CH_CHARGING && !go;
  float dome = CH.t < 0.07f ? 22 : 0;
  if (feed) {
    CH.next -= dt;
    const float r = CH.seq & 1 ? 8.5f : 12.5f;
    if (CH.next < 0.40f) dome = r * 1.25f;
    if (CH.next <= 0) {
      const float y = 6 * (ch_vary(CH.seq, 3) - 0.5f) + (side > 0 ? CH_PORT_Y : HALO_H - CH_PORT_Y);
      const float x = (side > 0 ? W : 0) + side * (r - CH.dome.x + 2);
      ch_drop(x, y, -side * 90, -150 + 50 * ch_vary(CH.seq, 5), r, 1);
      CH.next = CH.seq & 1 ? 1.45f : 0.55f, CH.seq++;
      CH.dome.v = -160;
    }
  }
  CH.dome.target = dome;
  halo_spring_run(CH.dome, K_CH_DOME, dt);
  for (auto &d : CH.drop) {
    if (!d.st) continue;
    ch_drop_step(d);
    if (go) d.r -= 90 * dt;
    if (d.r < 2) d.st = 0;
  }

  // Bubbles: after a drop, and one now and then
  if (open && !go && has && CH.step % (full ? 50 : 34) == 0) {
    const float q = ch_vary(CH.bseq, 11), x = (q - 0.5f) * 110;
    ch_bubble(x, CH_R, 1.6f + 2.2f * ch_vary(CH.bseq, 13));
  }
  for (auto &u : CH.bub) {
    if (u.r <= 0) continue;
    u.ph += dt * 5, u.y -= dt * (34 + 13 * u.r), u.x += sinf(u.ph) * 0.35f;
    const float rim = CH_R - CH_LOBE - u.r - 5;
    if (u.y < ch_surface_y(u.x) + u.r + CH_LIP) ch_push(u.x, 5 * u.r, 14), u.r = 0;  // it bursts at the surface
    else if (u.y < 0 && u.x * u.x + u.y * u.y > rim * rim) u.r = 0;                   // full: at the top of the vessel
  }

  // The number
  if (has && CH.t > 0.60f) {
    char s[5];
    snprintf(s, sizeof(s), "%d%%", constrain((int)b.percent, 0, 100));
    ch_text_set(s);
  }
  for (auto &d : CH.dig) {
    halo_spring_run(d.x, K_M3X_FAST, dt);
    if (d.wait > 0) d.wait -= dt;
    else d.t.target = 1;
    halo_spring_run(d.t, K_CH_ROLL, dt);
    if (d.t.x == 1 && d.t.v == 0) d.old = 0;
  }
  const bool icon = (CH.state == CH_CHARGING || full) && CH.t > 0.85f && CH.bolt_on != full;
  CH.icon.target = icon ? 1 : 0;
  halo_spring_run(CH.icon, K_CH_JOLT, dt);
  if (CH.icon.x < 0.05f && !icon) CH.bolt_on = !full;

  for (Line *l : {&ch_title, &ch_note}) {
    l->t = fminf(l->t + dt, 9);
    // In place: once more, exactly. The last step of its way in is too small for the item to notice (HaloItem's hash)
    if (l->t > 0.362f && l->t < 1) l->t = 9, halo_damage(0, (int)l->it[0].b[1], W - 1, (int)l->it[0].b[3]);
  }
}

// ---------- Every frame the layer is up ----------
// leaving — VocaKey is starting: play the way out, and return false when it is over
static bool charge_update(float dt, bool leaving) {
  if (!CH.up || (CH.leaving && !leaving)) ch_reset();
  CH.leaving = leaving;
  for (int n = constrain((int)(dt * 60 + 0.5f), 1, 6); n > 0; n--) ch_step();

  const HaloView v = shifted(HaloView());
  const float side = halo_flipped() ? -1 : 1, gone = halo_clamp01(CH.out / 0.10f);

  // The two lines, where the main screen has its own
  static const char *const TITLE[] = {"", "Charging", "Charged", "Plugged in"};
  if (CH.t > 0.25f) line_set(ch_title, TITLE[max(CH.state, 0)], t_title, C_ON_SURFACE);
  if (CH.t > 0.70f) line_set(ch_note, "Press PWR to start", t24, DIM);
  HaloView vt = v;
  vt.a = 1 - gone;
  line_layout(ch_title, vt, RC_TITLE_Y), line_layout(ch_note, vt, CH_NOTE_Y);

  // The vessel as it is this frame
  CD.sx = 1 + CH.squash.x * 0.5f, CD.sy = 1 - CH.squash.x * 0.5f;
  CD.cx = CX + v.x + side * CH.fly.x + CH.jolt.x, CD.cy = CY + v.y;
  CD.k.a = CH.r.x - CH.lobe.x * 0.5f, CD.k.b = fabsf(CH.lobe.x) < 0.02f ? 0 : CH.lobe.x;
  CD.k.ia = 1 / CD.k.a, CD.k.m = 0;
  CD.ro = (CD.k.a + fabsf(CD.k.b)) * fmaxf(CD.sx, CD.sy);
  sh_c10 = cosf(10 * CH.turn), sh_s10 = sinf(10 * CH.turn);

  // The surface
  const float ly = CD.ly = CD.cy + ch_level_y(), calm = halo_clamp01(CH.r.x / CH_R), ph = CH.wave;
  CD.high = 1 << 20, CD.low = -(1 << 20);
  for (int i = 0; i < CH_GRID; i++) {
    const float x = i * 4 - CD.cx, u = constrain(x / 8 + CH_NODES / 2, 0.0f, CH_NODES - 1.001f);
    const int j = (int)u;
    const float h = CH.h[j] + (CH.h[j + 1] - CH.h[j]) * (u - j);
    const float f = 3.2f * sinf(x * 0.052f + ph * 2.6f) + 1.6f * sinf(x * 0.087f - ph * 3.7f);
    const float b = 4.6f * sinf(x * 0.041f - ph * 1.9f) + 1.5f * sinf(x * 0.10f + ph * 2.9f);
    CD.front[i] = (int16_t)(16 * constrain(ly + h + calm * f, -900.0f, 1500.0f));
    CD.back[i] = (int16_t)(16 * constrain(ly - 6 + 0.6f * h + calm * b, -900.0f, 1500.0f));
    CD.high = min(CD.high, min(CD.front[i], CD.back[i]) - 8);
    CD.low = max(CD.low, CD.front[i] + (int)(16 * CH_LIP) + 8);
  }

  // The drops, each with a smaller one behind it, where it was a moment ago: a tail as long as it is fast
  ChBox *box = CD.now;
  const float reach = CH_GOO / 4 + 2;
  CD.n = 0;
  for (int i = 0; i < CH_DROPS + 2; i++) box[i] = {};
  box[0].take(CD.cx - CD.ro - reach, CD.cy - CD.ro - reach, CD.cx + CD.ro + reach, CD.cy + CD.ro + reach);
  if (leaving && gone < 1) box[0].take(CD.cx - 100, CD.cy - 72, CD.cx + 100, CD.cy + 72);  // the digits: wider than it
  // What is on the edge of the screen stays on it: of the dimmed picture's shift it takes the part along the edge only
  if (CH.dome.x > 0.3f) {
    const float R = 26, x = (side > 0 ? W : 0) + side * (R - CH.dome.x);
    const float y = (side > 0 ? CH_PORT_Y : H - CH_PORT_Y) + v.y;
    CD.c[CD.n++] = {x, y, R};
    box[1].take(x - R - reach, y - R - reach, x + R + reach, y + R + reach);
  }
  const float seed = CH_SEED_R * 0.62f - (CH.r.x - CH_SEED_R) * 0.5f;
  if (CH.t < 0.4f && !leaving && seed > 1) {  // the first drop's own tail, on its way to the middle
    const float x = CD.cx + side * fminf(-CH.fly.v * 0.05f, CH_SEED_R + 8), r = seed;
    CD.c[CD.n++] = {x, CD.cy, r};
    box[0].take(x - r - reach, CD.cy - r, x + r + reach, CD.cy + r);
  }
  for (int i = 0; i < CH_DROPS; i++) {
    const ChDrop &d = CH.drop[i];
    if (!d.st) continue;
    // Off the edge it takes the rest of the shift little by little, all of it by the time it is at the vessel
    const float in = halo_clamp01((side > 0 ? W - d.x : d.x) / (CX - CH_R));
    const ChCircle a = {d.x + v.x * in, d.y + v.y, d.r};
    const ChCircle z = {a.x - d.vx * 0.038f, a.y - d.vy * 0.038f, d.st == 4 ? 1 : d.r * 0.55f};
    for (const ChCircle &c : {a, z}) {
      const float R = c.r + reach;
      CD.c[CD.n++] = c, box[2 + i].take(c.x - R, c.y - R, c.x + R, c.y + R);
    }
  }
  for (int i = 0; i < CH_DROPS + 2; i++) {
    for (const ChBox *q : {&CD.was[i], &CD.now[i]})
      if (q->i0 < q->i1) halo_damage(q->i0 * 4, q->y0, q->i1 * 4 - 1, q->y1);
    CD.was[i] = CD.now[i];
  }

  // Colours; leaving, all of it turns into the big button's
  const float btn = halo_ease(EASE_EMPH, (CH.out - 0.05f) / 0.28f);
  const uint32_t c_btn = mix_rgb(C_NOT_READY, C_PRIMARY, rc_ready.x);
  const float dim = CH.breath * (0.5f - 0.5f * cosf(CH.wave)) * 0.6f;
  CD.top = mix_rgb(mix_rgb(C_PRIMARY, C_PRIMARY_DIM, dim), c_btn, btn), CD.deep = mix_rgb(CH_DEEP, c_btn, btn);
  CD.behind = CH_BACK, CD.empty = C_RING_TRACK, CD.lip = C_RING;
  CD.num = 1 - halo_clamp01(CH.out / 0.06f);  // gone before the vessel is smaller than it

  // PWR's place on the edge
  const float beat = (int)(CH.step % 240 - 84) / 54.0f;  // every 4 s, for 0.9 s
  const float nudge = beat > 0 && beat < 1 ? 0.5f - 0.5f * cosf(beat * 2 * HALO_PI) : 0;
  const float show = halo_clamp01((CH.t - 1.0f) * 3) * (1 - gone);
  ch_pwr.kind = HI_RRECT, ch_pwr.w = 14, ch_pwr.h = 44, ch_pwr.r = 7, ch_pwr.scale = 1, ch_pwr.on_black = true;
  const float proud = roundf((3.5f + 4 * nudge) * show * 16) / 16;  // in the steps the item tells apart
  ch_pwr.x = side > 0 ? HALO_W + 7 - proud : proud - 7;
  ch_pwr.y = side > 0 ? CH_PWR_Y : HALO_H - CH_PWR_Y;
  ch_pwr.color = mix_rgb(C_ICON_OFF, C_PRIMARY, nudge), ch_pwr.alpha = show;
  HaloView ve = v;
  ve.x = 0;
  halo_view_commit(ch_pwr, ve);

  // The main screen, under the shrinking vessel (in steps its items tell apart)
  CD.main = leaving && halo_nav_at_home() ? roundf(256 * halo_ease(EASE_EMPH, (CH.out - 0.10f) / 0.32f)) / 256 : 0;
  if (CD.main > 0) {
    HaloView m;
    m.a = CD.main, m.s = 0.9f + 0.1f * CD.main;
    record_layout(m);
  }
  if (CH.out < CH_OUT_S) return true;
  CH.up = false;
  return false;
}

// ---------- Drawing ----------
// Halo.h's own helpers are compiled for -O3 and are not inlined into this file (ui.cpp, -O2): each would be a call. So
// what runs per pixel or per point of the grid has its own copy here. None of it is in IRAM (HALO_HOT): that is
// internal RAM taken for good, for a screen that has the chip and its caches to itself
static inline uint16_t *ch_row(int y) { return hb.buf + (y - hb.y) * hb.w - hb.bx; }
static inline float ch_min(float a, float b) { return a < b ? a : b; }
static inline float ch_max(float a, float b) { return a > b ? a : b; }
static inline float ch_sqrt(float x) { return x * pl_rsqrt(x + 1e-4f); }

// A 565 pixel spread over 32 bits, green on top, with gaps between the channels: colours are then mixed with one
// multiplication each, in 32 steps
static inline uint32_t ch_wide(uint16_t p) {
  const uint32_t d = __builtin_bswap16(p);
  return (d | d << 16) & 0x07E0F81F;
}
static inline uint16_t ch_narrow(uint32_t d) {
  d = (d >> 5) & 0x07E0F81F;
  return __builtin_bswap16((uint16_t)(d | d >> 16));
}
#define CH_HALF 0x02008010u  // half a level in each channel

static inline float ch_smin(float a, float b, float k, float ik4) {  // ik4 — 1/4k
  const float h = k - fabsf(a - b);
  return ch_min(a, b) - (h > 0 ? h * h * ik4 : 0);
}

struct ChRow {  // one row of the grid, 1/16 px: the distance to the silhouette (vessel and drops), to the liquid (all
                // that is under the surface, vessel or not, and drops), and to the wave behind it
  int16_t s[CH_GRID], e[CH_GRID], b[CH_GRID];
};
static ChRow ch_rows[2];

// From (dx, dy), from the vessel's middle, to its edge: shape_dist (ui_shape.h) without the pill, one root for both
static inline float ch_vessel(float dx, float dy, float d2) {
  const ShapeK &k = CD.k;
  const float ir = pl_rsqrt(d2 + 1e-4f), ux = dx * ir, uy = dy * ir;
  const float x2 = ux * ux - uy * uy, y2 = 2 * ux * uy, x4 = x2 * x2 - y2 * y2, y4 = 2 * x2 * y2;
  const float x8 = x4 * x4 - y4 * y4, y8 = 2 * x4 * y4, x10 = x8 * x2 - y8 * y2, y10 = x8 * y2 + y8 * x2;
  const float C = x10 * sh_c10 + y10 * sh_s10, S = y10 * sh_c10 - x10 * sh_s10, g = 10 * k.b * S * k.ia;
  return (d2 * ir - k.a - k.b * C) * (1 - 0.5f * g * g);
}

#define CH_FAR 8.0f  // px: past this it is only known to be far. More than a square is wide: an edge is never past it
// A row of squares from y down: which there is anything in at all, and which of those are well inside the vessel, away
// from the surface and from every drop, so that they are one colour with nothing worked out for them: most of them are
struct ChSpan {
  int from, to;    // squares from … to − 1; none — from >= to
  int kind, a, b;  // of them a … b − 1 are all of this kind; 0 — none
  bool liquid;     // some of them may be the liquid's colour
};
static ChSpan ch_span(int y, int i0, int i1) {
  // From the vessel's middle to the row, at its nearest and its farthest
  const float d0 = (CD.cy - y - 4) / CD.sy, d1 = (y - CD.cy) / CD.sy;
  const float near = ch_max(ch_max(d0, d1), 0), dist = -ch_min(d0, d1);
  const float out = CD.k.a + fabsf(CD.k.b) + 2, in = CD.k.a - fabsf(CD.k.b) - 1.5f;
  const float ho = near < out ? ch_sqrt(out * out - near * near) * CD.sx : -99;
  float from = CD.cx - ho, to = CD.cx + ho;
  const float hi = dist < in ? ch_sqrt(in * in - dist * dist) * CD.sx - 4 : -99;
  float a = CD.cx - hi, b = CD.cx + hi;
  ChSpan o;
  o.kind = y * 16 >= CD.low ? 3 : (y + 4) * 16 <= CD.high ? 1 : 0, o.liquid = o.kind != 1;
  for (int c = 0; c < CD.n; c++) {
    const ChCircle &q = CD.c[c];
    const float m = q.r + CH_GOO + 4;
    if (q.y + m < y || q.y - m > y + 4) continue;
    from = ch_min(from, q.x - m), to = ch_max(to, q.x + m), o.liquid = true;
    if (q.x > CD.cx) b = ch_min(b, q.x - m);
    else a = ch_max(a, q.x + m);
  }
  o.from = max(i0, (int)(from / 4)), o.to = min(i1, (int)(to / 4) + 1);
  o.a = max((int)(a / 4) + 1, i0), o.b = min((int)(b / 4), i1);
  if (o.a >= o.b) o.kind = 0;
  return o;
}

// The points i0 … i1 of a row, but for skip0 … skip1 (nobody will ask for those)
static void __attribute__((noinline)) ch_nodes(ChRow &o, int i0, int i1, float y, int skip0, int skip1) {
  const float dy = (y - CD.cy) / CD.sy, dy2 = dy * dy, isx = 1 / CD.sx;
  const int yq = (int)(y * 16), far = (int)(16 * CH_FAR);
  bool any = false;
  for (int c = 0; c < CD.n; c++) any |= fabsf(y - CD.c[c].y) < CD.c[c].r + CH_GOO + 4;
  // The vessel, exactly where its edge is near (or a drop could be reaching for it)
  const float out = CD.k.a + fabsf(CD.k.b) + (any ? CH_GOO + 4 : CH_FAR);
  const float in = fmaxf(CD.k.a - fabsf(CD.k.b) - CH_FAR, 0);
  const float out2 = out * out, in2 = in * in;
  for (int i = i0; i <= i1; i++) {
    if (i == skip0 && skip0 <= skip1) {
      i = skip1;
      continue;
    }
    const float dx = (i * 4 - CD.cx) * isx, d2 = dx * dx + dy2;
    o.s[i] = d2 >= out2 ? 16 * 40 : d2 <= in2 ? -far : (int)(16 * ch_vessel(dx, dy, d2));
    o.e[i] = CD.front[i] - yq, o.b[i] = CD.back[i] - yq;
  }
  // The drops, one after another, each on the few columns it can reach
  for (int c = 0; any && c < CD.n; c++) {
    const ChCircle &q = CD.c[c];
    const float m = q.r + CH_GOO + 4, ey = y - q.y, k = 16 * q.goo(), ik4 = 0.25f / k;
    if (fabsf(ey) >= m) continue;
    const int a = max(i0, (int)((q.x - m) / 4)), z = min(i1, (int)((q.x + m) / 4) + 1);
    for (int i = a; i <= z; i++) {
      const float ex = i * 4 - q.x, d = 16 * (ch_sqrt(ex * ex + ey * ey) - q.r);
      o.s[i] = (int16_t)ch_smin(o.s[i], d, k, ik4), o.e[i] = (int16_t)ch_smin(o.e[i], d, k, ik4);
    }
  }
}

struct ChInk {  // the colours of 4 rows, in the display's format and spread (ch_wide)
  uint16_t run[4][4][4];  // of a run: kind (1 — empty vessel, 2 — the wave behind, 3 — the liquid), row, column & 3
  uint32_t wide[4][4][4], lip;
};
struct ChSide {  // one side of a square, its two points
  int s0, s1, e0, e1, b0, b1, d1;
  inline void take(const ChRow &p, const ChRow &q, int i) {
    const int sp = p.s[i], sq = q.s[i], ep = p.e[i], eq = q.e[i], bp = p.b[i], bq = q.b[i];
    s0 = min(sp, sq), s1 = max(sp, sq), e0 = min(ep, eq), e1 = max(ep, eq), b0 = min(bp, bq), b1 = max(bp, bq);
    d1 = max(ep - sp, eq - sq);
  }
};

// A run of whole squares in one colour. A band's own columns go from an even one to an odd one (halo_frame.cpp): so do
// these, two pixels to a word
static inline void ch_run(int kind, int xa, int xb, int y, const ChInk &k) {
  xa = max(xa, hb.x0), xb = min(xb, hb.x1);
  if (!kind || xa > xb) return;
  uint16_t *row = ch_row(y) + xa;
  for (int r = 0; r < 4; r++, row += hb.w) {
    const uint32_t *c = (const uint32_t *)k.run[kind][r], w0 = c[xa >> 1 & 1], w1 = c[~xa >> 1 & 1];
    uint32_t *q = (uint32_t *)row;
    int n = (xb + 1 - xa) >> 1;
    for (; n >= 4; n -= 4, q += 4) q[0] = w0, q[1] = w1, q[2] = w0, q[3] = w1;
    if (n >= 2) q[0] = w0, q[1] = w1, q += 2, n -= 2;
    if (n) *q = w0;
  }
}

// How much of a pixel a distance to an edge (1/16 px) leaves in it, of 32
static inline int ch_cover(int d) { return d <= -8 ? 32 : d >= 8 ? 0 : 16 - 2 * d; }

// A square on the silhouette, with one colour inside: most of those on the vessel's edge
static inline void ch_rim(const ChRow &p, const ChRow &q, int i, int kind, int y, const ChInk &k) {
  const int s0 = p.s[i] * 8, s1 = p.s[i + 1] * 8, d0 = q.s[i] - p.s[i], d1 = q.s[i + 1] - p.s[i + 1];
  uint16_t *row = ch_row(y) + i * 4;
  for (int r = 0; r < 4; r++, row += hb.w) {
    const uint16_t *flat = k.run[kind][r];
    const uint32_t *wide = k.wide[kind][r];
    const int l = s0 + d0 * (2 * r + 1), step = s1 + d1 * (2 * r + 1) - l;
    int s = l * 8 + step;
    for (int x = 0; x < 4; x++, s += 2 * step) {
      if (s >= 8 << 6) continue;
      if (s < -7 * 64) {
        row[x] = flat[x];
        continue;
      }
      const int w = 16 - 2 * (s >> 6);
      uint32_t c = wide[x] * w + CH_HALF;
      if (row[x]) c += ch_wide(row[x]) * (32 - w);  // black, but for the main screen on the way out
      row[x] = ch_narrow(c);
    }
  }
}

// A square well inside the silhouette with one edge in it, f0 and f1 its distances: the liquid's (over = 3) against
// what is behind it (under), with the light line along it, or that of the wave behind against the empty vessel
static inline void ch_line(const int16_t *f0, const int16_t *f1, int i, int over, int under, int y, const ChInk &k) {
  const int s0 = f0[i] * 8, s1 = f0[i + 1] * 8, d0 = f1[i] - f0[i], d1 = f1[i + 1] - f0[i + 1];
  const int band = (int)(16 * CH_LIP) + 8;
  uint16_t *row = ch_row(y) + i * 4;
  for (int r = 0; r < 4; r++, row += hb.w) {
    const uint32_t *a = k.wide[over][r], *b = k.wide[under][r];
    const int l = s0 + d0 * (2 * r + 1), step = s1 + d1 * (2 * r + 1) - l;
    int s = l * 8 + step;
    for (int x = 0; x < 4; x++, s += 2 * step) {
      const int d = s >> 6, w = ch_cover(d), lit = over != 3 || d <= -band ? 0 : min(band + d, 16) * w >> 4;
      uint32_t c = a[x] * (w - lit) + b[x] * (32 - w) + CH_HALF;
      if (over == 3) c += k.lip * lit;
      row[x] = ch_narrow(c);
    }
  }
}

// Any other square with an edge in it: more than one, or near the silhouette
static inline void ch_edge(const ChRow &p, const ChRow &q, int i, int y, const ChInk &k) {
  uint16_t *row = ch_row(y) + i * 4;
  for (int r = 0; r < 4; r++, row += hb.w) {
    const int v = 2 * r + 1, u = 8 - v;
    const int el = p.e[i] * u + q.e[i] * v, es = p.e[i + 1] * u + q.e[i + 1] * v - el;
    const int bl = p.b[i] * u + q.b[i] * v, bs = p.b[i + 1] * u + q.b[i + 1] * v - bl;
    const int sl = p.s[i] * u + q.s[i] * v, ss = p.s[i + 1] * u + q.s[i + 1] * v - sl;
    int e = el * 8 + es, b = bl * 8 + bs, s = sl * 8 + ss;
    for (int x = 0; x < 4; x++, s += 2 * ss, e += 2 * es, b += 2 * bs) {
      const int ws = ch_cover(s >> 6);
      if (!ws) continue;
      const int eq = e >> 6, we = min(ws, ch_cover(eq)), wb = max(0, min(ws, ch_cover(b >> 6)) - we);
      uint32_t c = k.wide[1][r][x] * (ws - we - wb) + k.wide[2][r][x] * wb + CH_HALF;
      if (we) {
        // The light line: near the liquid's edge, where that is not the silhouette's too
        int lit = (int)(16 * CH_LIP) + 8 + eq;
        lit = lit <= 0 ? 0 : min(lit, 16) * constrain(eq - (s >> 6) - 24, 0, 32) * we >> 9;
        c += k.lip * lit + k.wide[3][r][x] * (we - lit);
      }
      if (ws < 32 && row[x]) c += ch_wide(row[x]) * (32 - ws);
      row[x] = ch_narrow(c);
    }
  }
}

static void __attribute__((noinline)) ch_cells(int i0, int i1) {
  static const uint8_t BAYER[4][4] = {{0, 8, 2, 10}, {12, 4, 14, 6}, {3, 11, 1, 9}, {15, 7, 13, 5}};
  alignas(4) ChInk k;
  const uint16_t empty = halo_565(CD.empty), behind = halo_565(CD.behind);
  for (int i = 0; i < 16; i++) {
    k.run[1][i >> 2][i & 3] = empty, k.run[2][i >> 2][i & 3] = behind;
    k.wide[1][i >> 2][i & 3] = ch_wide(empty), k.wide[2][i >> 2][i & 3] = ch_wide(behind);
  }
  k.lip = ch_wide(halo_565(CD.lip));
  ChRow *p = &ch_rows[0], *q = &ch_rows[1];
  ChSpan in = ch_span(hb.y, i0, i1);
  ch_nodes(*p, in.from, in.to, hb.y, in.kind ? in.a + 1 : 0, in.kind ? in.b - 1 : -1);
  const float top = fmaxf(CD.ly, CD.cy - CD.ro), inv = 1 / fmaxf(CD.cy + CD.ro - top, 60);
  for (int y = hb.y; y < hb.y + hb.rows; y += 4) {
    const bool last = y + 4 >= hb.y + hb.rows;
    const ChSpan next = last ? in : ch_span(y + 4, i0, i1);
    ch_nodes(*q, min(in.from, next.from), max(in.to, next.to), y + 4, max(in.a, next.a) + 1,
             in.kind && next.kind ? min(in.b, next.b) - 1 : -1);
    // The liquid gets deeper in colour towards the bottom: in 565 with a 4×4 pattern, so that the steps do not show
    for (int r = 0; r < 4 && in.liquid; r++) {
      const uint32_t c = mix_rgb(CD.top, CD.deep, (y + r - top) * inv);
      const int R = (c >> 16 & 255) << 1, G = (c >> 8 & 255) << 2, B = (c & 255) << 1;
      for (int i = 0; i < 4; i++) {
        const int t = BAYER[r][i];
        const uint16_t c565 = min(31, (R + t) >> 4) << 11 | min(63, (G + t) >> 4) << 5 | min(31, (B + t) >> 4);
        k.run[3][r][i] = __builtin_bswap16(c565), k.wide[3][r][i] = ch_wide(k.run[3][r][i]);
      }
    }
    int kind = 0, from = in.from;  // the run under way
    ChSide l = {}, m;              // the least and the most of each distance on a square's left side and its right
    for (int i = in.from; i < in.to; i++, l = m) {
      if (in.kind && i == in.a) {
        ch_run(kind, from * 4, i * 4 - 1, y, k), ch_run(in.kind, in.a * 4, in.b * 4 - 1, y, k);
        kind = 0, i = in.b;
        if (i >= in.to) break;
        l.take(*p, *q, i);
      } else if (i == in.from) {
        l.take(*p, *q, i);
      }
      m.take(*p, *q, i + 1);
      const int far = max(l.s1, m.s1);
      int fill = 0;            // the one colour of what is in the square; 0 — more than one
      int under = 0, over = 3;  // or the two either side of the one edge in it
      bool out = false, edge = false;
      if (min(l.s0, m.s0) >= 8) {
        out = true;
      } else {
        const int em = max(l.e1, m.e1);
        edge = far > -8;
        if (em <= -(int)(16 * CH_LIP) - 8) fill = 3;
        else if (max(l.d1, m.d1) <= (em <= -8 ? 24 : 1)) fill = 3;  // a drop on its own
        else {
          under = em <= -8 || min(l.b0, m.b0) >= 8 ? 1 : max(l.b1, m.b1) <= -8 ? 2 : 0;
          if (min(l.e0, m.e0) >= 8) fill = under, over = 2, under = 1;
        }
      }
      const int now = out || edge ? 0 : fill;
      if (now != kind) ch_run(kind, from * 4, i * 4 - 1, y, k), kind = now, from = i;
      if (out || now || i * 4 < hb.x0 || i * 4 + 3 > hb.x1) continue;
      if (fill) ch_rim(*p, *q, i, fill, y, k);
      else if (far > -112 || !under) ch_edge(*p, *q, i, y, k);
      else if (over == 3) ch_line(p->e, q->e, i, 3, under, y, k);
      else ch_line(p->b, q->b, i, 2, 1, y, k);
    }
    ch_run(kind, from * 4, in.to * 4 - 1, y, k);
    ChRow *z = p;
    p = q, q = z, in = next;
  }
}

// ---------- The digits and the icon: dark on the liquid, light on anything else ----------
static const uint8_t CH_ZERO[64] = {};
static inline int ch_nib(const uint8_t *b, int i) { return i & 1 ? b[i >> 1] & 15 : b[i >> 1] >> 4; }
static inline void ch_ink(uint16_t *p, int a) {  // a — 0..32
  const uint32_t L = 0x07E0E81E, D = 0x01600004;  // C_ON_SURFACE and C_ON_PRIMARY, spread
  // By the green of what is there (its six bits lie at both ends of the swapped pixel): the wave behind has 26 of it,
  // the liquid 38 and more
  const uint32_t was = *p;
  const int g = (was & 7) << 3 | was >> 13;
  if (a >= 32 && (g <= 28 || g >= 36)) {
    *p = g <= 28 ? 0xFEEF : 0x6401;  // the two, as the display has them
    return;
  }
  const int k = constrain((g - 28) * 4, 0, 32);
  const uint32_t ink = ((L * (32 - k) + D * k + CH_HALF) >> 5) & 0x07E0F81F;
  *p = ch_narrow(ink * a + ch_wide(was) * (32 - a) + CH_HALF);
}
// At scale 1, the top at a fraction of a pixel
static void __attribute__((noinline)) ch_glyph(const HaloMask &m, float fx, float fy, float alpha) {
  const int A = (int)(halo_clamp01(alpha) * 256);
  const int X = halo_floor(fx + 0.5f), Y = halo_floor(fy), t = (int)((fy - Y) * 16);
  if (A <= 2 || !halo_hits(X, Y, X + m.w, Y + m.h + 1)) return;
  const int stride = (m.w + 1) / 2, ya = max(Y, hb.y), yb = min(Y + m.h, hb.y + hb.rows - 1);
  const int xa = max(X, hb.x0), xb = min(X + m.w - 1, hb.x1);
  uint8_t a16[16];
  for (int c = 0; c < 16; c++) a16[c] = (c * 16 * A * 34 + 32768) >> 16;
  for (int y = ya; y <= yb; y++) {
    const int r = y - Y;
    const uint8_t *b0 = r < m.h ? m.bits + r * stride : CH_ZERO, *b1 = r >= 1 ? m.bits + (r - 1) * stride : CH_ZERO;
    uint16_t *row = ch_row(y);
    // Only the columns that have something in either row
    const uint8_t *e0 = m.ext + 2 * min(r, m.h - 1), *e1 = m.ext + 2 * max(r - 1, 0);
    const int from = max(xa, X + min(e0[0], e1[0])), to = min(xb, X + max(e0[1], e1[1]));
    if (t) {
      for (int x = from; x <= to; x++) {
        const int c = ch_nib(b0, x - X) * (16 - t) + ch_nib(b1, x - X) * t;  // 0..240
        if (c) ch_ink(row + x, (c * A * 34 + 32768) >> 16);
      }
    } else {
      for (int x = from; x <= to; x++) {
        const int c = ch_nib(b0, x - X);
        if (c) ch_ink(row + x, a16[c]);
      }
    }
  }
}
// Any scale, its middle at (cx, cy)
static void __attribute__((noinline)) ch_icon(const HaloMask &m, float cx, float cy, float s, float alpha) {
  const float hw = m.w * s / 2, hh = m.h * s / 2;
  if (s < 0.06f || alpha <= 0.01f || !halo_hits(cx - hw - 1, cy - hh - 1, cx + hw + 1, cy + hh + 1)) return;
  const int stride = (m.w + 1) / 2, A = (int)(halo_clamp01(alpha) * 256);
  const int32_t st = (int32_t)(65536 / s);
  for (int y = max(hb.y, halo_floor(cy - hh)); y <= min(hb.y + hb.rows - 1, (int)(cy + hh) + 1); y++) {
    const int32_t v = (int32_t)(((y + 0.5f - cy + hh) / s - 0.5f) * 65536);
    const int j = v >> 16, fj = v >> 12 & 15;
    const uint8_t *b0 = j >= 0 && j < m.h ? m.bits + j * stride : CH_ZERO;
    const uint8_t *b1 = j >= -1 && j + 1 < m.h ? m.bits + (j + 1) * stride : CH_ZERO;
    const uint8_t *e0 = m.ext + 2 * constrain(j, 0, m.h - 1), *e1 = m.ext + 2 * constrain(j + 1, 0, m.h - 1);
    const int xa = max(hb.x0, halo_floor(cx - hw + (min(e0[0], e1[0]) - 1) * s));
    const int xb = min(hb.x1, (int)(cx - hw + (max(e0[1], e1[1]) + 2) * s) + 1);
    int32_t u = (int32_t)(((xa + 0.5f - cx + hw) / s - 0.5f) * 65536);
    uint16_t *row = ch_row(y);
    for (int x = xa; x <= xb; x++, u += st) {
      const int i = u >> 16, fi = u >> 12 & 15;
      const bool l = i >= 0 && i < m.w, r = i >= -1 && i + 1 < m.w;
      const int p0 = (l ? ch_nib(b0, i) : 0) * (16 - fi) + (r ? ch_nib(b0, i + 1) : 0) * fi;
      const int p1 = (l ? ch_nib(b1, i) : 0) * (16 - fi) + (r ? ch_nib(b1, i + 1) : 0) * fi;
      const int c = (p0 * (16 - fj) + p1 * fj) >> 4;
      if (c) ch_ink(row + x, (c * A * 34 + 32768) >> 16);
    }
  }
}

static void ch_number() {
  const float base = CD.cy + 9;  // the line the digits stand on
  for (const ChDigit &d : CH.dig) {
    for (int old = 0; old < 2; old++) {
      const char c = old ? d.old : d.now;
      const HaloFont &f = c == '%' ? n48 : n80;
      const HaloMask *g = c ? halo_glyph(f, c) : nullptr;
      if (!g) continue;
      // The old one is gone before the new one shows: their colour is told from what is under them, so two never meet
      const float t = d.t.x, y = base - f.ascent + g->oy + (old ? -t : 1 - t) * 30;
      ch_glyph(*g, CD.cx + (old ? d.old_x : d.x.x) + g->ox, y, CD.num * (old ? 1 - 3 * t : (t - 0.33f) * 2));
    }
  }
}

static void charge_draw() {
  if (CD.main > 0) record_draw();
  int i0 = CH_GRID, i1 = 0;  // the columns of this band that anything wet is in
  for (const ChBox &q : CD.now)
    if (q.i0 < q.i1 && q.y0 < hb.y + hb.rows && q.y1 >= hb.y) i0 = min(i0, (int)q.i0), i1 = max(i1, (int)q.i1);
  if (i0 < i1) ch_cells(i0, i1);
  const float s = CD.k.a / CH_R;
  for (const ChBubble &u : CH.bub)
    if (u.r > 0) halo_circle(CD.cx + u.x * s, CD.cy + u.y * s, u.r, C_RING, 0.55f * CD.num);
  ch_number();
  const HaloMask *icon = halo_glyph(ic24, CH.bolt_on ? 0xf0e7 : 0xf00c);  // bolt, check
  if (icon) ch_icon(*icon, CD.cx, CD.cy + 50, CH.icon.x * 1.25f, CD.num);
  if (CD.main > 0) halo_item_draw(rc_big_ic);  // the microphone, on what is now the big button
  line_draw(ch_title), line_draw(ch_note);
  halo_item_draw(ch_pwr);
}
