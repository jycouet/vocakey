// What a save sends (App.svelte's send()), and whether there is anything to save.
//
// The body is the form's own fields, in their order, as a form would send them (application/x-www-form-urlencoded),
// with the page's additions: clearkey before an emptied key, clearpass before an emptied password, and the two
// switches without a name (unasked, saver) once they were changed here. A key is trimmed: one copied with a space or a
// line break around it is still the key (the device refuses one with either in it). A password is not: a space at
// either end of one is part of it.
//
// "Something to save" is that body against the one the page would have sent right after the device's settings came,
// with the device's own values (anything typed before they came is a change), as compared(). So it counts exactly what
// Save would change, and nothing that is only the page's (the tab shown, Advanced options, Show, the Bluetooth switch,
// a phrase field opened and left empty).

/** A field of the form, as a save reads it: an input, a select, a textarea, or a button (no name: never sent). */
export interface Field {
  id: string;
  name: string;
  value: string;
  type: string;
  checked?: boolean;
  disabled: boolean;
}

export interface Rules {
  /** Profile k's key, emptied, is to be deleted (clearkey, clearkey1, ...). */
  clearKey: (k: number) => boolean;
  /** The Wi-Fi password, emptied, is to be deleted (clearpass). */
  clearPass: boolean;
  /** "Update firmware without asking" was changed here, or by a file: only then is it sent. */
  unasked: boolean;
  /** Battery saver, the same. */
  saver: boolean;
}

/** The body's parts, `name=value`, in the form's order. */
export function body(fields: ArrayLike<Field>, rules: Rules): string[] {
  return parts(fields, rules, false);
}

/** The body as compared for "anything to save": the switches a save sends only once they were changed here
 *  (unasked, saver, and prof, the profile in use) count by their value, changed or not, so that one switched and
 *  switched back is no change. Everything else as body() has it. */
export function compared(fields: ArrayLike<Field>, rules: Rules): string {
  return parts(fields, rules, true).join('&');
}

function parts(fields: ArrayLike<Field>, rules: Rules, all: boolean): string[] {
  const out: string[] = [];
  for (const x of Array.from(fields)) {
    let v = x.value;
    const km = /^key(\d?)$/.exec(x.id);
    if (km) {
      v = v.replace(/^\s+|\s+$/g, '');
      if (!v && rules.clearKey(Number(km[1] || 0))) out.push('clearkey' + km[1] + '=1');
    }
    if (x.id == 'pass' && !v && rules.clearPass) out.push('clearpass=1');
    if (x.id == 'una' && (rules.unasked || all)) out.push('unasked=' + (x.checked ? '1' : '0'));
    if (x.id == 'bsv' && (rules.saver || all)) out.push('saver=' + (x.checked ? '1' : '0'));
    // prof is a hidden field, disabled until the profile in use is changed here
    if (x.name && (!x.disabled || (all && x.name == 'prof')) && (x.type != 'checkbox' || x.checked))
      out.push(encodeURIComponent(x.name) + '=' + encodeURIComponent(v));
  }
  return out;
}

/** What Save does now:
 *  - `wait`: the device's settings have not come (no baseline): a press refuses, saying why;
 *  - `none`: nothing to save: the form says what the device sent;
 *  - `save`: something to save.
 *  Three cases always have something to save, as a save as it is does something:
 *  - `imported`: a settings file. Its save also sets the device's own preferences (brightness, dimming, tones,
 *    Bluetooth), which the page has no fields for, and the person asked for the device to be what the file says.
 *  - `rejoin`: the setup hotspot of a device that has a network. A save leaves the hotspot and joins that network, as
 *    the device's own Back does.
 *  - `tidies`: the device has something stored that the form, as filled, drops (tidies() in lib/profiles.ts): a key
 *    beside the VocaKey server, which the page says a save deletes. */
export function saveState(
  baseline: string | null,
  now: string,
  o: { imported: boolean; rejoin: boolean; tidies: boolean },
): 'wait' | 'none' | 'save' {
  if (baseline == null) return 'wait';
  return o.imported || o.rejoin || o.tidies || now != baseline ? 'save' : 'none';
}
