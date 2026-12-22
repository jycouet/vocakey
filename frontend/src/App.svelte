<script lang="ts">
  // The settings page the device serves: on its setup hotspot (`ap`), and on the home network behind a PIN
  // (`lan`). Every value it shows comes from the device (/config on the hotspot, /unlock on the home network); a
  // save posts the form to /save as a plain form body, as the page without a script would, and the device answers
  // with the page to show next.
  import { flushSync, onMount, tick } from 'svelte';
  import Bluetooth from './components/Bluetooth.svelte';
  import Phrases from './components/Phrases.svelte';
  import PinGate from './components/PinGate.svelte';
  import SettingsFile from './components/SettingsFile.svelte';
  import Transcription from './components/Transcription.svelte';
  import { DEVICE, type Stored } from './lib/device';
  import { host, tlsHost } from './lib/endpoint';
  import { ANY_COMPUTER, LAYOUT_GROUPS, layoutValues } from './lib/layouts';
  import { used } from './lib/phrases';
  import { json, lan, NET, rq } from './lib/net';
  import { keepPin, savedPin } from './lib/pin';
  import {
    added,
    atVocaKey,
    fromStored,
    inUse,
    moded,
    suffix,
    tidies,
    title,
    unused,
    VOCAKEY_NAME,
    type Profile,
  } from './lib/profiles';
  import { body, compared, saveState, type Field, type Rules } from './lib/save';
  import type { Imported, Prefs } from './lib/settingsfile';

  const LOCK = 'Too many wrong PINs. Open Settings, then Wi-Fi, on the device, then enter the PIN again.';
  const WRONG = 'Wrong PIN. Open Settings, then Wi-Fi, on the device to see it.';
  // What a settings file is checked against: the firmware's limits and layouts.
  const LIMITS = { ...DEVICE, layouts: layoutValues() };

  // The PIN step (home network only). A remembered PIN is tried at once, and the step says so meanwhile.
  const saved = lan ? savedPin() : '';
  let unlocked = $state(false);
  let checking = $state(/^\d{6}$/.test(saved));
  let busy = false;
  let pin = '';
  // svelte-ignore non_reactive_update
  let gate: PinGate;
  let bt: Bluetooth;
  let tr: Transcription;

  // What the device has stored, once it has said; null until then.
  let stored: Stored | null = null;

  // The form. Profile 0 starts on the firmware's default service, the VocaKey server: a fresh device sends an empty
  // endpoint and model, and these stand. The other profiles are not set up until the device says they are, or one is
  // added.
  let ssid = $state('');
  let pass = $state('');
  let profiles = $state<Profile[]>(Array.from({ length: DEVICE.profiles }, (_, k) => (k ? unused() : added(DEVICE))));
  // The profile shown, and the one in use, which is sent only once it was changed here (Transcription.svelte)
  let tab = $state(0);
  let prof = $state(0);
  let profChanged = $state(false);
  let profilesLoaded = $state(false);
  // Which stored profiles have a key, and which profiles a settings file set: emptied, their keys are deleted
  let hasKey = $state<boolean[]>(Array(DEVICE.profiles).fill(false));
  let fromFile: boolean[] = Array(DEVICE.profiles).fill(false);
  let layout = $state(ANY_COMPUTER[0]);
  let sendkey = $state('0');
  let orient = $state('0');
  let unasked = $state(false);
  // Changed on this page: only then is it sent ("1" or "0"), and the device keeps what it has otherwise. The device
  // changes it too (Settings, Updates), and a page opened before it was switched off there must not switch it on
  // again with a save about something else
  let unaskedChanged = false;
  // Battery saver: the same on the device (Settings, Battery saver), and sent by the same rule
  let saver = $state(false);
  let saverChanged = false;
  let advanced = $state(false);
  let phrases = $state<string[]>(Array(DEVICE.phrasesMax).fill(''));
  let phraseCount = $state(0);
  let phrasesLoaded = $state(false);
  let showPass = $state(false);
  let firmware = $state('');
  // The device's own preferences from an imported settings file: sent with the next save (hidden fields), which the
  // device then applies as if they had been set on it. None otherwise: a save leaves them as they are.
  let importedPrefs = $state<Prefs | null>(null);

  // The networks the device found before its hotspot came up (hotspot only).
  let nearby = $state<{ s: string; p?: number }[]>([]);
  let hint = $state('');
  let passField: HTMLInputElement;

  let saving = $state(false);
  let saveError = $state('');
  // Whether there is anything to save (lib/save.ts): the form's body as compared(), now and right after the device's
  // settings came, with the device's own values (null until then). A save as it is still does something on the
  // hotspot of a device that has a network (it joins it again), and where the device has something stored that the
  // form drops (a key beside the VocaKey server).
  let form: HTMLFormElement;
  let baseline = $state<string | null>(null);
  let now = $state('');
  let rejoin = $state(false);
  let tidy = $state(false);
  const status = $derived(saveState(baseline, now, { imported: !!importedPrefs, rejoin, tidies: tidy }));
  // What the bar says while there is nothing to save, and again as an alert when Save is pressed then. On the hotspot
  // that is a device with no network yet (rejoin otherwise): the network is what it needs.
  const NOTHING = lan ? 'No changes to save yet.' : 'Enter your Wi-Fi network first.';
  const NOT_LOADED = 'The device’s settings have not loaded, so saving now could undo them. Reload the page, then save.';
  // The bar's alert (#se). The same words again (a second press with nothing to save, a refusal said again) would
  // change nothing in it, and a screen reader would say nothing: so the line is emptied first and filled a moment
  // later (it blinks, which also shows that the press was seen). The line about nothing to save waits meanwhile.
  let saying = $state(false);
  let sayLater: ReturnType<typeof setTimeout> | undefined;
  function say(m: string) {
    clearTimeout(sayLater);
    saying = m != '' && m == saveError;
    if (!saying) {
      saveError = m;
      return;
    }
    saveError = '';
    sayLater = setTimeout(() => {
      saying = false;
      saveError = m;
    }, 100);
  }
  let erasing = $state(false);
  let eraseArmed = $state(false);
  let eraseError = $state('');
  let disarm: ReturnType<typeof setTimeout> | undefined;

  // More than one profile set up: the certificate switch says which it is for.
  const many = $derived(profiles.filter((p) => p.used).length > 1);
  // Whether a profile has a certificate switch at all: one of the person's own server. Not one on the VocaKey server,
  // nor one under "Use my server" whose endpoint is at that server's host, however it is spelled: the firmware
  // checks that host's certificate whatever is stored (vkserver_any_cert()), and a switch here would say otherwise.
  const ownServer = (p: Profile) => p.used && !p.vk && !atVocaKey(p.url, DEVICE);

  // The device sends the stored Wi-Fi password with the other settings, as it does the key, and it is filled in:
  // Show shows it. It belongs to the stored network: another name in the network field takes it out of the
  // password field (if it is still there), so a new password is not typed after it unseen, and the stored name puts
  // it back into an empty one. Emptied for the stored network, a save asks the device to delete it (clearpass: an
  // open network now).
  function networkEdited() {
    if (!stored?.has_pass) return;
    const same = ssid == stored.ssid;
    if (!same && pass == stored.pass) pass = '';
    else if (same && !pass) pass = stored.pass || '';
  }

  // Whether an answer is the device's settings, whole. A cut-off or garbled one reads as {} (json()), and one without
  // every profile would leave the form's defaults where the stored profiles should be: taken as settings, either would
  // let a save put those defaults over what is stored.
  const whole = (c: Stored) => c.ssid != null && Array.isArray(c.profiles) && c.profiles.length == DEVICE.profiles;

  // Prefills from the stored configuration, so changing one field does not mean retyping -- or silently resetting
  // -- the others. Both selects too, or saving from a reopened form silently resets them: the layout to US, the
  // send chord to Enter. An answer that is not whole fills nothing, and Save stays refused (save()).
  //
  // On the hotspot the form shows before the settings come, and what was typed there meanwhile (a network, picked
  // from Nearby or filled in by a password manager, its password, a select) is kept where the device has nothing. It
  // is a change all the same: the baseline is taken with the device's own values in those fields, then the typing goes
  // back in.
  function fill(c: Stored) {
    if (!whole(c)) return;
    stored = c;
    const typed = { ssid, pass, layout, sendkey, orient };
    if (c.fw) firmware = c.fw;
    ssid = c.ssid || '';
    profiles = fromStored(c.profiles, DEVICE.profiles, DEVICE, DEVICE.mine);
    hasKey = profiles.map((_, k) => !!c.profiles![k]?.has_key);
    prof = inUse(c.prof, profiles);
    tab = prof;
    profilesLoaded = true;
    layout = c.layout || ANY_COMPUTER[0];
    sendkey = String(c.sendkey || 0);
    orient = String(c.orient || 0);
    if (Array.isArray(c.phrases)) {
      phrases = phrases.map((_, i) => c.phrases![i] || '');
      phraseCount = Math.min(c.phrases.length, phrases.length);
      phrasesLoaded = true;
    }
    pass = c.has_pass ? c.pass || '' : '';
    tr.synced();
    unasked = !!c.unasked;
    saver = !!c.saver;
    networkEdited();
    if (profiles.some((p) => p.used && p.insecure) || c.unasked) advanced = true;
    bt.show(c.bt);
    rejoin = !lan && !!c.ssid;
    tidy = tidies(c.profiles, profiles, DEVICE);
    // What Save would send for what the device has: the baseline, once the page shows the form filled
    flushSync();
    baseline = compared(form.elements as unknown as Field[], rules());
    if (!c.ssid) ssid = typed.ssid;
    if (!c.has_pass) pass = typed.pass;
    if (!c.layout) layout = typed.layout;
    if (!c.sendkey) sendkey = typed.sendkey;
    if (!c.orient) orient = typed.orient;
    flushSync();
    now = compared(form.elements as unknown as Field[], rules());
    say('');
  }

  // What a save adds to the form's fields (lib/save.ts). An emptied key is deleted if the device has one stored. From a
  // file, an empty key is the file's: deleted, whatever the page last heard was stored. Likewise a profile added here:
  // it starts with no key, and another page may have stored one in its slot meanwhile. An emptied password is deleted
  // for the stored network, or from a file.
  const rules = (): Rules => ({
    clearKey: (k) => hasKey[k] || fromFile[k] || tr.isNew(k),
    clearPass: !!importedPrefs || !!(stored?.has_pass && ssid == stored.ssid),
    unasked: unaskedChanged,
    saver: saverChanged,
  });

  // Anything to save, asked again: after every edit, click and key in the form (and a file), once the page shows what
  // it changed. A message in the bar was about how things stood before, and goes when that changes: a refusal of
  // changes since undone, a press with nothing to save.
  function refresh() {
    if (baseline == null) return;
    const was = status;
    now = compared(form.elements as unknown as Field[], rules());
    if (status != was) say('');
  }
  let queued = false;
  function changed() {
    if (queued) return;
    queued = true;
    tick().then(() => {
      queued = false;
      refresh();
    });
  }

  // A remembered PIN that fails is forgotten at once, so it costs one of the five tries, not one per visit.
  function unlock(v: string, quiet = false) {
    if (busy) return;
    busy = true;
    rq('POST', '/unlock', 'pin=' + v, (s, r) => {
      const j = json<Stored & { error?: string; left?: number }>(r);
      const n = j.left || 0;
      busy = false;
      checking = false;
      gate.clear();
      // The PIN was right, but an answer that is not the settings, whole, would open a form of defaults: the PIN step
      // stays, and says so
      if (s == 200 && !stored && !whole(j)) {
        gate.say('The device’s answer was incomplete. Try again.');
        return;
      }
      if (s == 200) {
        pin = v;
        keepPin(v);
        unlocked = true;
        if (stored) bt.show(j.bt);
        else fill(j);
        return;
      }
      if (j.error == 'pin') keepPin('');
      gate.say(
        s != 403
          ? r || NET
          : j.error == 'locked'
            ? LOCK
            : quiet
              ? 'The saved PIN no longer works. Enter the one the device shows.'
              : 'Wrong PIN.' + (n > 0 ? ' ' + n + (n > 1 ? ' tries' : ' try') + ' left.' : ''),
      );
      gate.focus();
    });
  }

  // A refused PIN (replaced on the device meanwhile, or locked) goes back to the PIN step, the form kept as it was.
  function back(message: string) {
    bt.stop();
    keepPin('');
    unlocked = false;
    gate.say(message);
    gate.clear();
    scrollTo(0, 0);
    gate.focus();
  }

  // The settings as the device has them now, for an export: /config on the hotspot, /unlock again with the PIN on the
  // home network (a refused PIN goes back to the PIN step, as a save's does). The form is left as it is.
  function load(done: (c: Stored | null, message: string) => void) {
    const answer = (s: number, r: string) => {
      const j = json<Stored & { error?: string }>(r);
      if (s == 200 && whole(j)) return done(j, '');
      if (s == 403 && lan) {
        back(j.error == 'locked' ? LOCK : WRONG);
        return done(null, '');
      }
      done(null, s && s != 200 ? r : NET);
    };
    if (lan) rq('POST', '/unlock', 'pin=' + pin, answer);
    else rq('GET', '/config', null, answer);
  }

  // A settings file, read and checked (lib/settingsfile.ts), into the form: everything it holds, as if typed, so that
  // a save makes the device what the file says. Emptied secrets are deleted by the save, as an emptied field's are. A
  // choice this firmware lacks (null) stays as it is. Returns what is worth saying about the change: where the
  // recordings and the key would go, and how safely, and a switch that lets a computer flash the device.
  function fillFromFile(f: Imported): string[] {
    const notes: string[] = [];
    if (stored?.id && f.device && f.device != stored.id)
      notes.push(`The file is from ${f.device}; this device is ${stored.id}.`);
    // The profiles as the form will have them: the file's, each in the mode its endpoint says (one on the VocaKey
    // server without the key or the certificate switch the file may give it: neither is ever sent for that server;
    // the key is kept for "Use my server", as a stored one is), and (from a file of one service) the rest as they are
    const next = profiles.map((p, k) =>
      k < f.profiles.length
        ? f.profiles[k]
          ? moded({ ...f.profiles[k]!, name: f.profiles[k]!.name ?? p.name, used: true }, DEVICE, DEVICE.mine)
          : unused()
        : { ...p },
    );
    const several = next.filter((p) => p.used).length > 1;
    if (f.profiles.length == 1 && several)
      notes.push('The file has one service, for profile 1: the other profiles here stay as they are.');
    // Against what the device has stored, not the form: a file imported over another, or over an edit, still says
    // what Save would change on the device. Each profile against the same one stored.
    const before = stored
      ? fromStored(stored.profiles, DEVICE.profiles, DEVICE, DEVICE.mine)
      : profiles.map((_, k) => (k ? unused() : added(DEVICE)));
    f.profiles.forEach((_, k) => {
      const p = next[k];
      const w = before[k];
      if (!p.used) {
        if (w.used) notes.push(`It removes profile ${k + 1} (${title(w, k, DEVICE)}).`);
        return;
      }
      const wasUrl = w.used ? w.url : '';
      // Where the recordings would go: the VocaKey server by its name, where the profile's API key does not go with
      // them
      const to = p.vk ? `the ${VOCAKEY_NAME} (${host(p.url)})` : host(p.url);
      if (!several) {
        if (host(p.url) != host(wasUrl))
          notes.push(p.vk ? `Recordings will go to ${to}.` : `Recordings, and the API key, will go to ${to}.`);
        if (/^http:/i.test(p.url) && !/^http:/i.test(wasUrl))
          notes.push('The recordings and the API key will travel unencrypted (http://, not https://).');
        if (p.insecure && !(w.used && w.insecure && p.url == wasUrl))
          notes.push('It switches on Accept any certificate (Advanced options).');
        return;
      }
      if (host(p.url) != host(wasUrl))
        notes.push(`Profile ${k + 1} sends recordings${p.vk ? '' : ', and its API key,'} to ${to}.`);
      if (/^http:/i.test(p.url) && !/^http:/i.test(wasUrl))
        notes.push(`Profile ${k + 1}’s recordings and API key will travel unencrypted (http://, not https://).`);
      if (p.insecure && !(w.used && w.insecure && p.url == wasUrl))
        notes.push(`It switches on Accept any certificate for profile ${k + 1} (Advanced options).`);
    });
    if (f.inUse != inUse(stored?.prof, before)) notes.push(`It puts profile ${f.inUse + 1} in use.`);
    if (f.unasked && !stored?.unasked) notes.push('It switches on Update firmware without asking (Advanced options).');
    // The device's own preferences have no fields here to check: say what they change
    const was = stored?.prefs;
    if (was && !!f.prefs.ble != !!was.ble)
      notes.push(f.prefs.ble ? 'It switches Bluetooth on.' : 'It switches Bluetooth off: typing will go over USB.');
    if (was && (['bright', 'aon', 'dim', 'beep'] as const).some((k) => f.prefs[k] != was[k]))
      notes.push('It changes the device’s brightness, dimming or tones.');
    ssid = f.ssid;
    pass = f.pass;
    profiles = next;
    for (let k = 0; k < f.profiles.length; k++) fromFile[k] = true;
    // A file of every slot says which have no profile: their empty endpoints go with the save, as the device's own do
    if (f.profiles.length == profiles.length) profilesLoaded = true;
    prof = f.inUse;
    profChanged = true;
    tab = prof;
    tr.synced();
    if (f.layout != null) layout = f.layout;
    if (f.sendkey != null) sendkey = f.sendkey;
    if (f.orient != null) orient = f.orient;
    unasked = f.unasked;
    unaskedChanged = true;
    saver = f.saver;
    saverChanged = true;
    phrases = phrases.map((_, i) => f.phrases[i] || '');
    phraseCount = f.phrases.length;
    phrasesLoaded = true;
    importedPrefs = f.prefs;
    if (profiles.some((p) => p.used && p.insecure) || unasked) advanced = true;
    say('');
    changed();
    return notes;
  }

  // Sends a form in the background, so a refusal shows next to its button with nothing typed lost; a success
  // replaces the page with the device's answer. If anything here throws, the browser posts the form itself.
  //
  // The body is the form's fields with what a save adds (lib/save.ts): the keys and the Wi-Fi password go as described
  // where their fields are (emptied, as clearkey, clearkey1, ... and clearpass), a key trimmed; the PIN last.
  function send(e: SubmitEvent, busy: (on: boolean) => void, failed: (message: string) => void) {
    const form = e.currentTarget as HTMLFormElement;
    try {
      const parts = body(form.elements as unknown as Field[], rules());
      if (lan) parts.push('pin=' + pin);
      busy(true);
      failed('');
      rq('POST', form.getAttribute('action')!, parts.join('&'), (s, r) => {
        if (s == 200) {
          bt.end();
          document.open();
          document.write(r);
          document.close();
          return;
        }
        busy(false);
        if (s == 403 && lan) back(r);
        else failed(s ? r : NET);
      });
      e.preventDefault();
    } catch {}
  }

  // Before the browser checks the form (the Save button's click, which Enter in a field fires too). With nothing to
  // save, or before the device's settings have come, nothing more happens: no check (it would point at an empty
  // network, as if that were all it took), nothing sent, and the bar says why. Otherwise a field the browser would
  // refuse on a profile not shown could not be pointed at, and Save would do nothing at all: that profile is shown
  // first. A name is counted in bytes, as the device counts it.
  function press(e: MouseEvent) {
    refresh();
    if (status != 'save') {
      e.preventDefault();
      say(status == 'wait' ? NOT_LOADED : NOTHING);
      return;
    }
    for (const x of Array.from(form.querySelectorAll<HTMLInputElement>('input[id^=pname]')))
      x.setCustomValidity(
        new TextEncoder().encode(x.value).length > DEVICE.max.name
          ? `At most ${DEVICE.max.name} bytes: fewer letters, or fewer with accents.`
          : '',
      );
    const bad = form.querySelector('input:invalid, select:invalid, textarea:invalid');
    const panel = bad?.closest<HTMLElement>('[role=tabpanel]');
    if (panel && panel.hidden) flushSync(() => (tab = Number(panel.dataset.k)));
  }

  function save(e: SubmitEvent) {
    // The settings the form starts from have not come (the hotspot's /config failed, came garbled, or has not
    // answered yet): the form holds the defaults, and a save would put them over what is stored, the endpoints
    // included. Not sent.
    if (!stored) {
      e.preventDefault();
      say(NOT_LOADED);
      return;
    }
    // Nothing to save (press() has stopped it already, but a save is where a body goes out)
    if (status == 'none') {
      e.preventDefault();
      say(NOTHING);
      return;
    }
    // Phrases over their space: the device would refuse the save, so it is not sent.
    if (phrasesLoaded && used(phrases) > DEVICE.phrasesBytes) {
      e.preventDefault();
      say('The phrases are too long together. Shorten them to save.');
      return;
    }
    send(e, (on) => (saving = on), say);
  }

  // Erasing cannot be undone, so it takes a second tap, as Forget does on the device.
  function erase(e: SubmitEvent) {
    clearTimeout(disarm);
    if (!eraseArmed) {
      e.preventDefault();
      eraseArmed = true;
      disarm = setTimeout(() => (eraseArmed = false), 4000);
      return;
    }
    eraseArmed = false;
    send(
      e,
      (on) => (erasing = on),
      (m) => (eraseError = m),
    );
  }

  function pick(e: Event) {
    const v = (e.currentTarget as HTMLSelectElement).value;
    if (v) {
      ssid = v;
      networkEdited();
      flushSync();
      passField.focus();
    }
  }

  // Start: on the home network the PIN step; on the hotspot the networks found before the hotspot came up, and the
  // stored settings.
  onMount(() => {
    if (lan) {
      document.title = 'VocaKey settings';
      if (checking) unlock(saved, true);
      else gate.focus();
      return;
    }
    rq('GET', '/scan', null, (s, r) => {
      const n = json<{ s: string; p?: number }[]>(r);
      if (!(Array.isArray(n) && n.length > 0)) {
        hint = s == 200 ? 'No networks found nearby. Type the name.' : 'Type the network name.';
        return;
      }
      nearby = n;
    });
    rq('GET', '/config', null, (s, r) => {
      if (s == 200) fill(json<Stored>(r));
    });
  });
</script>

<main>
  <h1>VocaKey {lan ? 'settings' : 'setup'}</h1>
  {#if lan}
    <div hidden={unlocked}>
      <PinGate bind:this={gate} {checking} onpin={(v) => unlock(v)} />
    </div>
  {/if}
  <div id="set" hidden={lan && !unlocked}>
    {#if !lan}<p class="sub">Connect it to your Wi-Fi. The rest can stay as it is.</p>{/if}
    <!-- autocomplete=on plus a username/current-password pair is what makes a password manager offer to fill and
         to save. -->
    <!-- Every edit, click and key in it asks again whether there is anything to save (changed()): the form only
         listens, it does not act on them. -->
    <!-- svelte-ignore a11y_no_noninteractive_element_interactions -->
    <form
      id="sf"
      method="POST"
      action="/save"
      autocomplete="on"
      bind:this={form}
      onsubmit={save}
      oninput={changed}
      onchange={changed}
      onclick={changed}
      onkeydown={changed}
    >
      <h2>
        <i class="d" aria-hidden="true" style="background:#A8C7FA"
          ><svg viewBox="0 0 24 24"
            ><path d="M3 9.6a13 13 0 0 1 18 0M6.4 13a8 8 0 0 1 11.2 0M9.8 16.4a3.2 3.2 0 0 1 4.4 0" /><circle
              class="k"
              cx="12"
              cy="19.4"
              r="1.7"
            /></svg
          ></i
        >Wi-Fi
      </h2>
      <!-- The SSID stays a real <input>, not a <select>: password managers look for a text field marked
           autocomplete=username next to a password field, and a <select> breaks that detection. The scan's picker
           sits inside it and writes into it instead. Each input comes before its label, for the floating-name
           rule in app.css. -->
      <div class="f w">
        <input
          id="ssid"
          name="ssid"
          maxlength={DEVICE.max.ssid}
          required
          placeholder=" "
          autocomplete="username"
          autocapitalize="off"
          autocorrect="off"
          spellcheck="false"
          bind:value={ssid}
          oninput={networkEdited}
        />
        <label for="ssid">Network</label>
        {#if nearby.length}
          <span class="t" id="nb"
            >Nearby<select id="netsel" aria-label="Nearby networks" onchange={pick}>
              <option value="">Choose a network</option>
              <!-- Text, never markup: an SSID is 32 bytes of anything. -->
              {#each nearby as n}<option value={n.s}>{n.s + (n.p ? ' 🔒' : '')}</option>{/each}
            </select></span
          >
        {/if}
      </div>
      <p class="h" id="hint">{hint}</p>
      <div class="f w">
        <input
          id="pass"
          name="pass"
          type={showPass ? 'text' : 'password'}
          maxlength={DEVICE.max.pass}
          placeholder=" "
          autocomplete="current-password"
          autocapitalize="off"
          autocorrect="off"
          spellcheck="false"
          bind:value={pass}
          bind:this={passField}
        />
        <label for="pass">Password</label>
        <button
          type="button"
          class="t"
          id="tp"
          aria-label="Show password"
          aria-pressed={showPass}
          onclick={() => (showPass = !showPass)}>{showPass ? 'Hide' : 'Show'}</button
        >
      </div>

      <Transcription
        bind:this={tr}
        bind:profiles
        bind:tab
        bind:prof
        bind:profChanged
        loaded={profilesLoaded}
        {hasKey}
      />
      <!-- What few people need, behind a switch of its own. The switch has no name, so it is not part of the form;
           it opens by itself when something in it is on. -->
      <label class="o" id="ao">Advanced options<input type="checkbox" id="adv" bind:checked={advanced} /></label>
      <div id="advs" hidden={!advanced}>
        <!-- For a server with a self-signed certificate: each profile has its own switch, and the shown profile's
             shows. Only an https:// endpoint has a certificate: for any other the switch is disabled, so that a save
             turns it off, and so is a slot with no profile. A profile on the VocaKey server has no switch, nor has
             one whose endpoint is at that server's host (ownServer()): its certificate is always checked, and
             `insecure` is never sent for it. -->
        {#each profiles as p, k}
          {@const s = suffix(k)}
          {@const tls = ownServer(p) && tlsHost(p.url) != ''}
          <label class={tls ? 'o' : 'o off'} id="ib{s}" hidden={tab != k || !ownServer(p)}
            >Accept any certificate<input
              type="checkbox"
              id="ins{s}"
              name="insecure{s}"
              value="1"
              disabled={!tls}
              bind:checked={profiles[k].insecure}
            /></label
          >
        {/each}
        <p class="h" hidden={!ownServer(profiles[tab])}>
          For your own https:// server with a self-signed certificate.{many ? ` Profile ${tab + 1} only.` : ''}
        </p>
        <!-- A computer that wants to flash new firmware asks the device, which asks the person at it to tap Restart
             (tools/flash.sh). Switched on, it does not ask. The same switch as Settings, Updates on the device. No
             name: save() sends it only when it was changed here (unaskedChanged). -->
        <label class="o" id="ua"
          >Update firmware without asking<input
            type="checkbox"
            id="una"
            bind:checked={unasked}
            onchange={() => (unaskedChanged = true)}
          /></label
        >
        <p class={unasked ? 'h warn' : 'h'} id="uah">
          {unasked
            ? 'Any computer this keyboard is plugged into can install firmware on it, with no tap on the device.'
            : 'When a computer installs firmware, the device asks first, and you tap Restart on it.'}
        </p>
      </div>

      <h2>
        <i class="d" aria-hidden="true" style="background:#FDD663"
          ><svg viewBox="0 0 24 24"
            ><rect x="2" y="6" width="20" height="12" rx="3" /><path
              d="M6 10h.01M10 10h.01M14 10h.01M18 10h.01M8 14h8"
            /></svg
          ></i
        >Keyboard
      </h2>
      <div class="f s">
        <select id="layout" name="layout" bind:value={layout}>
          <option value={ANY_COMPUTER[0]}>{ANY_COMPUTER[1]}</option>
          {#each LAYOUT_GROUPS as [group, layouts]}
            <optgroup label={group}>
              {#each layouts as [value, label]}<option {value}>{label}</option>{/each}
            </optgroup>
          {/each}
        </select><label for="layout">Layout of the computer</label>
      </div>
      <p class="h">It must match the computer's own setting, or accented letters come out wrong.</p>
      <!-- What the on-screen Send button strikes. The value is the send_key_t index (main/config_store.h), so
           these options must stay in the enum's order. -->
      <div class="f s">
        <select id="sendkey" name="sendkey" bind:value={sendkey}>
          <option value="0">Enter</option>
          <option value="1">Cmd / Win + Enter</option>
          <option value="2">Ctrl + Enter</option>
          <option value="3">Shift + Enter</option>
        </select><label for="sendkey">Send key</label>
      </div>
      <p class="h">What the device's Send button types.</p>

      <Phrases bind:values={phrases} bind:count={phraseCount} loaded={phrasesLoaded} />

      <Bluetooth bind:this={bt} pin={() => pin} onrefused={back} />

      <h2>
        <i class="d" aria-hidden="true" style="background:#FFB030"
          ><svg viewBox="0 0 24 24"><circle cx="12" cy="12" r="8.5" /><path class="k" d="M12 3.5a8.5 8.5 0 0 1 0 17z" /></svg
          ></i
        >Display
      </h2>
      <!-- The values are orient_t's stored integers (main/config_store.h). The names are the device's own, from
           Display, Rotation. -->
      <div class="f s">
        <select id="orient" name="orient" bind:value={orient}>
          <option value="0">Upright</option>
          <option value="1">Upside down</option>
          <option value="4">Automatic</option>
        </select><label for="orient">Rotation</label>
      </div>
      <!-- The chip may sleep while the screen is dark and no computer is on the USB cable: ESP-IDF's automatic light
           sleep, with Wi-Fi and Bluetooth still connected (main/sleep_gate.h). Off by default. The same switch as
           Settings, Battery saver on the device, and the same words. No name: save() sends it only when it was
           changed here (saverChanged), as "Update firmware without asking" is. -->
      <label class="o" id="bsl"
        >Battery saver<input
          type="checkbox"
          id="bsv"
          bind:checked={saver}
          onchange={() => (saverChanged = true)}
        /></label
      >
      <p class="h" id="bsh">
        Saves battery while the screen is off. Only works on battery, when Always On is off. If something doesn't work
        as expected, turn this off.
      </p>
      <!-- The rest of the Display and Sound settings, and the Bluetooth switch: set on the device itself, so no fields
           here. An imported settings file sends them with the save. -->
      {#if importedPrefs}
        <input type="hidden" name="bright" value={importedPrefs.bright} />
        <input type="hidden" name="aon" value={importedPrefs.aon} />
        <input type="hidden" name="dim" value={importedPrefs.dim} />
        <input type="hidden" name="beep" value={importedPrefs.beep} />
        <input type="hidden" name="ble" value={importedPrefs.ble} />
      {/if}

      <SettingsFile limits={LIMITS} {load} onimport={fillFromFile} />

      <!-- Save, and what a save was refused for, in a bar that stays at the bottom of the window while the form goes
           on under it (.sv in app.css): nobody has to scroll to the end to learn that the page has a Save. It is
           still the form's last element, which is where the bar comes to rest, so the Tab order is as it was.
           With nothing to save (or before the device's settings have come) it is greyed: aria-disabled, not
           disabled, so that it stays in the Tab order, a screen reader names it dimmed and reads why (the line above
           it), and a press says so again, as an alert. -->
      <div class="sv">
        <p class="err" id="se" role="alert">{saveError}</p>
        <p class="h" id="sh">{status == 'none' && !saveError && !saying ? NOTHING : ''}</p>
        <button
          class="b"
          id="sb"
          disabled={saving}
          aria-disabled={status != 'save'}
          aria-describedby="se sh"
          onclick={press}>{saving ? 'Saving…' : lan ? 'Save' : 'Save and connect'}</button
        >
      </div>
    </form>
    <form id="ef" method="POST" action="/erase" onsubmit={erase}>
      <button class={eraseArmed ? 'b x warn' : 'b x'} id="eb" disabled={erasing}
        >{erasing ? 'Erasing…' : eraseArmed ? 'Tap again to erase' : 'Erase stored credentials'}</button
      >
      <p class="err" id="ee" role="alert">{eraseError}</p>
    </form>
    <p class="n">
      The API keys and endpoints are stored unencrypted. Anyone with this device and a USB cable can read them. Erase
      them before you lend it.
    </p>
    {#if lan}
      <button
        type="button"
        class="lk"
        id="fp"
        onclick={() => {
          keepPin('');
          location.reload();
        }}>Forget the PIN on this browser</button
      >
    {/if}
    <!-- Which commit built this firmware: handy when reporting a bug or confirming a flash. -->
    <p class="n" id="fw">{firmware ? 'Firmware ' + firmware : ''}</p>
  </div>
</main>
