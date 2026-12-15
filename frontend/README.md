# The settings page

The page the device serves on its setup hotspot and, behind a PIN, on the home network: a Svelte 5 app
(TypeScript), bundled and run by [Bun](https://bun.sh): `Bun.build` with `bun-plugin-svelte`, no Vite.

```sh
bun install          # once
bun run build        # build, and write ../main/settings_page.html, which the firmware embeds (not in git)
bun run typecheck    # svelte-check
bun run test         # unit tests (tests/)
bun run e2e          # build, then the page in headless Chrome against the mock device (e2e/)
bun run dev          # the page on :5174 (hotspot) and :5175 (PIN step), rebuilt and reloaded on save
```

## How it reaches the device

`bun run build` (`scripts/build.ts`, `scripts/page.ts`) has `Bun.build` bundle `src/main.ts` (the components
through `bun-plugin-svelte`) into one classic script and one stylesheet, in memory, and puts both inline into
`src/shell.html`. That becomes `main/settings_page.html`, which `main/CMakeLists.txt` embeds as it is
(`EMBED_FILES`). `main/provisioning.c` sends `<!doctype html><html lang=en class=ap>` (or `class=lan`) first, then
the file: the class tells the script which page to be.

Bun's bundler needs one helper to make a production Svelte bundle: Svelte's runtime guards its development code with
`if (DEV)`, `DEV` imported from `esm-env`, and Bun neither picks esm-env's production side by itself nor carries a
constant from one module into another. So a small plugin in `scripts/page.ts` turns those imports in Svelte's own
files into constants, found with acorn (Svelte's own parser), and Bun then drops the branches. An esm-env use it does
not know stops the build.

`bun run dev` (`scripts/dev.ts`) starts the mock device and serves the page as the device does, built the same way,
on :5174 (hotspot) and :5175 (home network), passing the page's requests to the mock. A change under `src/` rebuilds
it (about 0.1 s) and the browser reloads.

The built file is not in git. The firmware is built in the ESP-IDF container, which has no Bun, so the page is
built before it: by `tools/idf.sh` on the host before every firmware build (`build`, `all`, `app`), and in CI by the
frontend job, which hands it to both firmware builds as an artifact. `main/CMakeLists.txt` stops if it is missing.

The build reads from the firmware what the page must agree with (`scripts/device.ts`):

- the firmware's default service (the VocaKey server), the one **Use my server** starts from and its reset buttons
  put back, and each field's limit, from `main/config_store.h`;
- the phrases' count and shared space, from `components/core/include/core/phrases.h`;
- the keyboard layouts the firmware has (`keymap_layouts[]` in `components/core/keymap.c`): the build refuses to
  run while `src/lib/layouts.ts` lists others.

Change one of those and the next build of the page follows it.

## What it supports

Bun's bundler does not lower syntax for older browsers, so the script is what Svelte's runtime is written in:
private class fields and methods, logical assignment, `replaceAll`. That needs Safari 15, Chrome 85 or Firefox 90.
An older browser (the hand-written page before this one worked in any captive-portal web view) cannot run the
script; a last, plain ES3 script in the shell then says the browser is too old, rather than leave the page black. The page uses XMLHttpRequest, not fetch, and the stylesheet avoids flex
`gap`.

## Talking to the device

As a form would: `application/x-www-form-urlencoded`, built from the form's own fields in their order, with
`clearkey`/`clearpass` before an emptied key or password and the PIN last on the home network. The transcription
profiles go one after another: profile 1's fields with no number (`pname`, `url`, `model`, `lang`, `key`), the
others' with their index after (`url1`, `key1`, ...; `clearkey1`, `insecure1`). A slot
with no profile sends only its empty endpoint (`url2=`), which deletes a stored one; a slot the form leaves out
entirely stays as stored. `prof`, the profile in use (from 0), goes only when it was changed on the page: the device
switches profiles too. A success
(`200`) replaces the page with the device's answer page. `e2e/` checks those bodies byte for byte.
`src/lib/save.ts` builds the body (`body()`), and `tests/save.test.ts` holds it to these rules.

### Save, greyed until there is something to save

Save is clickable only when the request it would send differs from the one it would have sent right after the
device's settings came: `compared()` in `src/lib/save.ts`, taken once the form is filled with the device's values (the
baseline) and again after every `input`, `change`, `click` and `keydown` in the form, once the page has drawn what it
changed. So it counts exactly what a save would change, and nothing that is only the page's: a tab, Advanced options,
Show, the Bluetooth switch (which acts at once), a phrase field opened and left empty. Undone, a change is no change.
The one difference from the body itself: `prof`, `unasked` and `saver` go only once they were changed on the page
(above, and the settings file's section), and the comparison counts them by their value, so a switch thrown and thrown
back is no change; a save with something else changed still sends it, as before.

On the hotspot the form shows before `/config` answers, and what is typed meanwhile where the device has nothing (the
network, picked from Nearby or filled in by a password manager, its password, a select) stays in the form, as it
always did. It is a change: `fill()` takes the baseline with the device's own values in those fields, then puts the
typing back.

Three cases always have something to save, because a save as it is still does something:

- **An imported file**, even one that matches what the device has: its save also sets the device's own preferences
  (`bright`, `aon`, `dim`, `beep`, `ble`), which have no fields to compare, and the person asked for the device to be
  what the file says (the page tells them to check, then tap Save).
- **The setup hotspot of a device that has a network** (`ssid` in `/config`): there, **Save and connect** as it is
  stores nothing new, but the device leaves its hotspot and joins that network again (`EV_PROVISIONED`), as its own
  Back does. The hotspot comes up on a set-up device only when asked for, on the device (Settings, Wi-Fi), so that is
  what an unchanged save is for. A fresh or erased device has no network: there Save is greyed until something is
  entered, in practice the network, which the form requires.
- **Something stored that the form drops** (`tidies()` in `src/lib/profiles.ts`): a key beside the VocaKey server's
  endpoint, which the page says a save deletes ("Saving deletes the API key stored for this profile."), another model
  there, which a save makes the server's own, or "Accept any certificate" at that server's host (which the firmware
  never sends back, but the page would drop all the same).

Before the device's settings have come (or when `/config` failed) Save is greyed too, with no line, and a press, or
Enter in a field, is refused with the reason in the bar ("The device's settings have not loaded…"). The browser does
not check the form first: an empty network would be all it pointed at, as if that were all it took.

Greyed is `aria-disabled="true"`, never `disabled`: a disabled button leaves the Tab order, a screen reader may skip
it, and nothing could say why it does nothing. This one stays where Tab finds it, a screen reader names it dimmed and
reads the line above it (`aria-describedby`): **No changes to save yet.** on the home network, **Enter your Wi-Fi
network first.** on the hotspot. A press, or Enter in a field (which presses it), sends nothing, and the browser does
not check the form either: the line moves into the bar's alert (`#se`, `role=alert`), where a refusal goes. The same
words said again (a second press, a refusal the page makes again) would change nothing in the alert, and a screen
reader would stay silent: so `say()` empties the line and fills it 100 ms later, a blink that also shows the press was
seen. A message in the bar goes when the form turns from something to save to nothing or back: a refusal of changes
since undone, or that alert. `disabled` stays for the moment a save is under way.

`e2e/controls.test.ts` holds Save to this control by control. On one page load for each of two situations (the home
network of a device with a profile of every kind, phrases and both switches on, and a fresh device's hotspot) it
changes every control in the form and changes it back, what a change shows included (a profile added, **Use my
server**), and Save must be clickable exactly while the request differs from the one as loaded: read as the browser
reads a form (`FormData`), compared as `compared()` compares. It takes the controls from the form itself, so it fails
on one it does not know: a new control gets a kind there, or a line in its `PAGE_ONLY` if it is only the page's. It
also fails on an id the page has twice. `e2e/save.test.ts` has the cases a walk does not reach: a profile removed and
typed back (one of the person's own server with no key stays something to save, since a new profile's save sends
`clearkey`), an endpoint's new host under **Accept any certificate**, a phrase of spaces, a key's spaces.

**Use VocaKey server** or **Use my server**, at the top of each profile (`src/lib/profiles.ts`), stores nothing of its
own: a profile on the VocaKey server is one whose endpoint is that server's, `CONFIG_DEFAULT_STT_URL`, which is also
what a device with nothing stored uses. So a fresh device, and a profile added with **Add profile**, start there. Such
a profile shows only its name and language. Its other fields go as hidden ones in the same places, and its key as one
to delete, with every save, whatever the device has stored:

```
pname=&url=https%3A%2F%2Fvocakey.dev%2Fv1%2Faudio%2Ftranscriptions&model=vocakey&lang=&clearkey=1&key=
```

and `insecure` is never sent for it. The model, `vocakey` (`CONFIG_DEFAULT_STT_MODEL`), is an alias: it means the
VocaKey server's current model, which the server chooses and can change without a firmware update. No API key of the profile's is kept for the VocaKey server or sent to it (the
firmware never takes the profile's key for that host either, and sends its own built-in one: `core/vkserver.h`). **Use
my server** is the form as it always was, starting from `CONFIG_MY_SERVER_STT_URL` and `_MODEL` (OpenAI's), which its
reset buttons put back. Going from one to the other and back keeps what was typed. The choice is set from the endpoint
whenever the form is filled (from the device, from a file, by **Add profile**) and after that only by the two buttons,
so the VocaKey server's address typed into **Use my server** does not take the fields away under the hand; the next
visit opens that profile on the VocaKey server.

Two things follow from a key or a switch that can be stored beside the VocaKey server's endpoint all the same (that
address typed into **Use my server**, a settings file):

- A key that comes with a profile on the VocaKey server is never shown or sent there, and a save of the profile as
  it is deletes it (the page says so). But it is not lost before that: **Use my server** puts it in the key field, at
  the service that button starts from, to keep with a save or to clear (`moded()` in `src/lib/profiles.ts`). The note
  under the key field says what Save will do with a stored key: **Clear the field to delete the stored key** while
  the field holds one, **Saving deletes the stored key** once it is empty.
- **Accept any certificate** goes by the endpoint's host, as the firmware does (`atVocaKey()`, which the unit tests
  hold to the cases of `test/host/test_vkserver.c`): an endpoint at the VocaKey server's host, however it is spelled
  (capitals, a port, another path), has no switch under **Use my server** either, and `insecure` is never sent for
  it. The firmware would not store it (`vkserver_any_cert()`).

Run against another checkout with `E2E_ROOT=/path/to/checkout bun run e2e` (it uses that checkout's page and mock),
the same tests compare two versions of the page.

## The settings file

`src/lib/settingsfile.ts` writes and reads it; `src/components/SettingsFile.svelte` is its part of the page. The
device never sees the file: an export is built in the browser from `/config` (hotspot) or `/unlock` (home network,
asked again with the PIN, so the file is what the device has now, not what the page loaded), and an import fills the
form, which **Save** sends as usual. Version 2, indented JSON, every key always written:

```json
{
  "format": "vocakey-settings",
  "version": 2,
  "device": "VocaKey-A1B2",
  "firmware": "1.0-0614a31",
  "exported": "2026-12-07T10:00:00.000Z",
  "wifi": { "network": "HomeWiFi", "password": "<the Wi-Fi password>" },
  "transcription": {
    "inUse": 1,
    "profiles": [
      {
        "name": "",
        "endpoint": "https://api.openai.com/v1/audio/transcriptions",
        "model": "gpt-transcribe",
        "language": "",
        "apiKey": "<the API key>",
        "acceptAnyCertificate": false
      },
      null,
      null,
      null
    ]
  },
  "keyboard": { "layout": "se-mac", "sendKey": "cmd-enter" },
  "phrases": ["On my way!"],
  "display": { "rotation": "auto", "brightness": 6, "alwaysOn": true, "dimAfterSeconds": 30, "batterySaver": false },
  "sound": { "volume": 65 },
  "bluetooth": { "on": true },
  "updates": { "withoutAsking": false }
}
```

`sendKey` is one of `enter`, `cmd-enter`, `ctrl-enter`, `shift-enter` (send_key_t's order); `rotation` one of
`upright`, `upside-down`, `auto`; `dimAfterSeconds` 0 (never), 15, 30, 60 or 300, the choices the device's Display screen has; `brightness` 0 to 8; `volume` 0 to 100.
An empty endpoint or model on the device is written as the default it stands for: the VocaKey server's. A profile on
the VocaKey server is written as any other, with that server's endpoint and model, an empty `apiKey` and
`acceptAnyCertificate` false, whatever the device has stored beside that endpoint: a key the page keeps out of sight
is not written into a file. Read, a profile with that endpoint is on the VocaKey server, without the
`acceptAnyCertificate` the file may give it, and with the key it may give it kept only for **Use my server**, as a
stored one is. Any other endpoint at that server's host is written and read as it is, but with
`acceptAnyCertificate` false.
`profiles` has one entry per slot,
`CONFIG_PROFILES` of them, `null` where none is set up (never the first); `inUse` counts from 1, as the screens number
them, and names one that is set up. A profile's `name` is optional, at most 24 bytes, on one line.

Version 1, from before profiles, had one service where `transcription` now has its profiles (`endpoint`, `model`,
`language`, `apiKey`, `acceptAnyCertificate`). Such a file imports as profile 1, put in use, with the other profiles
left as the form has them, but only if it has `display.batterySaver`: a version 1 file exported before Battery saver
existed (2026-12-11) has none, and is refused. That is the owner's decision: no device but the owner's own is in use,
so nothing is kept for files from older pages.

Reading one checks every value against the firmware's own limits (the same `DEVICE` the fields' `maxlength` comes
from, in bytes of UTF-8 as the device counts them) and refuses the whole file on any wrong type, length or range, or
an unknown `format` or `version`. A layout, Send key or rotation this firmware lacks is the exception: that setting
stays as it is, with a note. Display, Sound and the Bluetooth switch have no fields on the page: after an import, five
hidden fields carry them in the save, `bright`, `aon`, `dim`, `beep` and `ble`, after `orient`. A save without them
leaves the device's preferences alone; the device takes all five or refuses the save. `tests/settingsfile.test.ts`
covers the reading; `e2e/` the dialog, the download, the paste and the exact bodies.

A file must hold every key written above (a version 1 file its one service in place of `inUse` and `profiles`): one
that lacks any is refused, `display.batterySaver` (Battery saver: the chip may sleep while the screen is dark)
included. That one has a switch on the page, under Display, which is not a named field: like "Update firmware without
asking", the page sends it (`saver=1` or `saver=0`, after `orient`) only when it was changed there or came from a
file, and a save without it leaves the device's own alone, because the device has the same switch (Settings → Battery
saver).

The file never holds the Bluetooth pairings, and the page neither asks the device for them nor sends any. A file
written by an earlier build of this page may have `identity` and `pairings` in `bluetooth`: reading it ignores them,
as it ignores any key it does not know.

## tools/cdp.ts: the page in Chrome, a command at a time

For testing by hand or by an agent: a small server keeps a Chrome running (headless unless `--headed`), and each
command is one call.

```sh
bun tools/cdp.ts serve --port 9444 &              # MOCK_PORT=4174 by default: `open mock-ap`, `open mock-lan`
bun tools/cdp.ts --port 9444 open mock-ap
bun tools/cdp.ts --port 9444 type '#ssid' 'My network'
bun tools/cdp.ts --port 9444 net                  # the requests so far, bodies included
bun tools/cdp.ts --port 9444 shot /tmp/page.png --full
bun tools/cdp.ts                                  # every command
```

On a real device, `--secrets FILE` names a JSON file, kept out of the repo, with the device's address and PIN:
`{"host": "192.168.1.23", "pin": "123456"}`. `open device` goes there, and `seed-pin` and `type-pin` use the PIN
without showing it. Everything the tool prints is filtered first: the PIN, the address, and the SSID, Wi-Fi
password and API key that the device itself sends are replaced with «labels», and a screenshot of the device's
page has those fields covered. It is a guard against showing them by accident, not a wall.
