// ui_charge.h — the charging screen: what shows when the cable, and nobody's finger, switched the board on (charge.h).
//
// A layer of its own, over whatever is up, like the setup screen. While it shows for real nothing else of VocaKey
// runs: no Wi-Fi, no Bluetooth, no keyboard, no sound. So it may read the battery (BATTERY()) and nothing of the
// model or the worker's findings. BOOT or PWR starts VocaKey: the layer then leaves by its own short animation, while
// the start goes on behind it.
//
// Brightness and dimming are ui_power.h's, as for every screen; dimmed, the picture moves a few pixels a minute
// (shifted()). Nothing here is touched but by the frame task, and charge_build() before the first frame.
// Included from ui.cpp, before ui_power.h.

static Item ch_num, ch_note;
static char ch_num_s[8];

// Once, before the first frame
static void charge_build() {}

// Every frame the layer is up. leaving — VocaKey is starting: play the way out, and return false when it is over
static bool charge_update(float dt, bool leaving) {
  (void)dt;
  const HaloView v = shifted(HaloView());
  const HaloBattery b = BATTERY();
  if (b.ok && b.present) snprintf(ch_num_s, sizeof(ch_num_s), "%d%%", b.percent);
  else ch_num_s[0] = 0;
  label(ch_num, v, n48, MID_N48, ch_num_s, CY, TEXT);
  label(ch_note, v, t24, MID24, "Press BOOT to start", 372, DIM);
  return !leaving;
}

static void charge_draw() { halo_item_draw(ch_num), halo_item_draw(ch_note); }
