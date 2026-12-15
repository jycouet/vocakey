// Save is greyed until there is something to save (lib/save.ts): the request it would send differs from the one it
// would have sent right after the device's settings came. On both pages: the setup hotspot (a fresh device, and one
// that has a network) and the home network (a set-up device).
import { describe, expect, test } from 'bun:test';
import {
  AP,
  attr,
  catchDownloads,
  choose,
  chooseFile,
  downloaded,
  focused,
  inView,
  LAN,
  open,
  page,
  posted,
  PIN,
  posts,
  prop,
  retype,
  set,
  settingsFile,
  setup,
  stored,
  text,
  unlock,
  until,
  untilText,
  untilVisible,
  value,
  WINDOWS,
} from './harness';

const URL0 = 'https://api.openai.com/v1/audio/transcriptions';
const NOTHING_LAN = 'No changes to save yet.';
const NOTHING_AP = 'Enter your Wi-Fi network first.';
const NOT_LOADED = 'The device’s settings have not loaded, so saving now could undo them. Reload the page, then save.';
const VK_URL = 'https://vocakey.dev/v1/audio/transcriptions';

/** Waits for Save to be clickable (true) or greyed (false); `step` says where, if it does not come. */
const saveIs = (on: boolean, step: string) =>
  until(
    `Save ${on ? 'clickable' : 'greyed'} ${step}`,
    `document.querySelector('#sb').getAttribute('aria-disabled') == '${!on}'`,
    2000,
  );

/** Save is greyed, and stays so (a moment for the page to have asked again). */
async function stillGreyed(step: string) {
  await Bun.sleep(80);
  if ((await attr('#sb', 'aria-disabled')) != 'true') throw new Error(`Save became clickable ${step}`);
}

/** Save is clickable, and stays so. */
async function stillClickable(step: string) {
  await Bun.sleep(80);
  if ((await attr('#sb', 'aria-disabled')) != 'false') throw new Error(`Save became greyed ${step}`);
}

const saves = () => posts.filter((p) => p.path == '/save');
const enc = encodeURIComponent;

/** Stores these settings on the home network's device, as a save from another page would. */
async function storeLan(body: string) {
  const r = await fetch(`${LAN}/save`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
    body: `${body}&pin=${PIN}`,
  });
  expect(r.ok).toBe(true);
}

/** Presses Save, then waits two frames: what the bar's alert holds then. */
const pressedAgain = () =>
  page.evaluate(async () => {
    (document.querySelector('#sb') as HTMLButtonElement).click();
    await new Promise((r) => requestAnimationFrame(() => requestAnimationFrame(r)));
    return (document.querySelector('#se') as HTMLElement).textContent;
  });

/** The button's look: its background and text colours. */
const look = () =>
  page.$eval('#sb', (b) => {
    const s = getComputedStyle(b);
    return [s.backgroundColor, s.color];
  });
const GREYED = ['rgb(38, 43, 40)', 'rgb(102, 112, 106)'];
const ACTIVE = ['rgb(52, 211, 153)', 'rgb(2, 44, 34)'];

setup();

// Not on the old page (E2E_ROOT), whose Save was always clickable.
describe.skipIf(!!process.env.E2E_ROOT)('hotspot: Save greyed until there is something to save', () => {
  test('a fresh device: greyed, saying what it needs, until a network is entered; emptied, greyed again', async () => {
    await open(AP);
    await untilVisible('#ubt');
    expect(await text('#sb')).toBe('Save and connect');
    await saveIs(false, 'right after the load');
    expect(await look()).toEqual(GREYED);
    expect(await text('#sh')).toBe(NOTHING_AP);
    expect(await text('#se')).toBe('');
    // aria-disabled, not disabled: still in the Tab order, and described by the line that says why
    expect(await prop<boolean>('#sb', 'disabled')).toBe(false);
    expect(await attr('#sb', 'aria-describedby')).toBe('se sh');
    // A press sends nothing, and the browser does not check the form either (it would point at the empty network):
    // the reason, as an alert, in the line's place
    await page.click('#sb');
    await untilText('#se', NOTHING_AP);
    expect(await text('#sh')).toBe('');
    // Under the mouse it does not light up, as a button that acts does
    expect(await look()).toEqual(GREYED);
    expect(await attr('#se', 'role')).toBe('alert');
    expect(await focused()).toBe('sb');
    // Enter in a field, which presses Save: the same
    await page.focus('#pname');
    await page.keyboard.press('Enter');
    await Bun.sleep(300);
    expect(saves()).toEqual([]);
    // A network: something to save, and the alert goes
    await page.type('#ssid', 'Net');
    await saveIs(true, 'after a network was typed');
    await page.mouse.move(0, 0); // out from under the mouse, which lights a button that acts
    expect(await look()).toEqual(ACTIVE);
    expect(await text('#se')).toBe('');
    expect(await text('#sh')).toBe('');
    // Emptied again: nothing to save, and the line is back
    await set('#ssid', '');
    await saveIs(false, 'after the network was emptied');
    expect(await text('#sh')).toBe(NOTHING_AP);
    await page.type('#ssid', 'Net');
    await saveIs(true, 'with the network again');
    await page.click('#sb');
    await posted('/save');
    await untilText('h1', 'Saved');
  });

  test('a fresh device: anything else counts too, and the browser then asks for the network', async () => {
    await open(AP);
    await untilVisible('#ubt');
    await choose('#layout', 'de');
    await saveIs(true, 'after the layout changed');
    await page.click('#sb');
    await Bun.sleep(300);
    expect(saves()).toEqual([]);
    expect(await page.$eval('#ssid', (e) => (e as HTMLInputElement).matches(':invalid'))).toBe(true);
    await choose('#layout', 'us');
    await saveIs(false, 'after the layout went back');
  });

  test('a device that has a network, on its setup hotspot: Save and connect as it is joins that network again', async () => {
    const r = await fetch(`${AP}/save`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
      body: `ssid=Net&pass=pw&url=${encodeURIComponent('https://vocakey.dev/v1/audio/transcriptions')}&model=vocakey&layout=us&ph0=Hi&orient=0`,
    });
    expect(r.ok).toBe(true);
    await open(AP);
    await untilVisible('#ubt');
    expect(await value('#ssid')).toBe('Net');
    await saveIs(true, 'right after the load');
    expect(await text('#sh')).toBe('');
    await page.click('#sb');
    expect(await posted('/save')).toStartWith('ssid=Net&pass=pw&');
    await untilText('h1', 'Saved');
  });

  test('before the device’s settings have come: greyed, and a press says what it always said', async () => {
    await page.setRequestInterception(true);
    page.on('request', (r) => {
      if (r.isInterceptResolutionHandled()) return;
      if (r.url().endsWith('/config')) r.respond({ status: 500, contentType: 'text/html', body: 'busy' });
      else r.continue();
    });
    await open(AP);
    await untilVisible('#nb');
    await saveIs(false, 'after a failed load');
    expect(await text('#sh')).toBe('');
    // A press on the empty form: the refusal, not the browser's check of the network it requires (which would say
    // that a network is all it takes)
    await page.click('#sb');
    await untilText('#se', NOT_LOADED);
    expect(await focused()).toBe('sb');
    expect(await page.$eval('#ssid', (e) => (e as HTMLInputElement).matches(':invalid'))).toBe(true);
    // Nothing typed makes it look saveable, and a press says the same again
    await page.type('#ssid', 'Net');
    await stillGreyed('after a network was typed, with no settings');
    await page.click('#sb');
    await untilText('#se', NOT_LOADED);
    // Enter in a field, the same
    await page.focus('#ssid');
    await page.keyboard.press('Enter');
    await Bun.sleep(300);
    expect(await text('#se')).toBe(NOT_LOADED);
    expect(saves()).toEqual([]);
  });

  test('a network typed before the settings came is something to save, and the save sends it', async () => {
    // /config held back until the network and its password are typed (or picked from Nearby, or filled in by a
    // password manager): on a fresh device the form keeps them, and they are what Save has to send
    let release = () => {};
    const held = new Promise<void>((r) => (release = r));
    await page.setRequestInterception(true);
    page.on('request', (r) => {
      if (r.isInterceptResolutionHandled()) return;
      if (r.url().endsWith('/config')) held.then(() => r.continue());
      else r.continue();
    });
    await open(AP);
    await untilVisible('#nb');
    await saveIs(false, 'before the settings came');
    await page.type('#ssid', 'MyNet');
    await page.type('#pass', 'hunter22');
    release();
    await untilVisible('#ubt');
    expect(await value('#ssid')).toBe('MyNet');
    expect(await value('#pass')).toBe('hunter22');
    await saveIs(true, 'once the settings came');
    expect(await text('#sh')).toBe('');
    await page.click('#sb');
    expect(await posted('/save')).toStartWith('ssid=MyNet&pass=hunter22&');
    await untilText('h1', 'Saved');
  });

  test('a network picked from Nearby before the settings came, the same', async () => {
    let release = () => {};
    const held = new Promise<void>((r) => (release = r));
    await page.setRequestInterception(true);
    page.on('request', (r) => {
      if (r.isInterceptResolutionHandled()) return;
      if (r.url().endsWith('/config')) held.then(() => r.continue());
      else r.continue();
    });
    await open(AP);
    await untilVisible('#nb');
    await choose('#netsel', 'openguest');
    release();
    await untilVisible('#ubt');
    expect(await value('#ssid')).toBe('openguest');
    await saveIs(true, 'once the settings came');
  });

  test('an imported file is something to save', async () => {
    await open(AP);
    await untilVisible('#ubt');
    await saveIs(false, 'right after the load');
    await chooseFile(settingsFile());
    await until('the notes', `document.querySelectorAll('#xm p').length > 0`);
    await saveIs(true, 'after the import');
  });
});

describe.skipIf(!!process.env.E2E_ROOT)('home network: Save greyed until there is something to save', () => {
  test('greyed after the PIN step; each kind of change makes it clickable, and undoing it greys it again', async () => {
    await unlock();
    expect(await text('#sb')).toBe('Save');
    await saveIs(false, 'right after the PIN step');
    expect(await look()).toEqual(GREYED);
    expect(await text('#sh')).toBe(NOTHING_LAN);

    const steps: [string, () => Promise<unknown>, () => Promise<unknown>][] = [
      // The network: another name takes the stored password out of its field, the stored one puts it back
      ['the network', () => set('#ssid', 'Other'), () => set('#ssid', 'HomeWiFi-5G')],
      ['the password emptied (clearpass)', () => set('#pass', ''), () => set('#pass', 'correct horse')],
      ['the password', () => set('#pass', 'new one'), () => set('#pass', 'correct horse')],
      ['the profile’s name', () => set('#pname', 'Work'), () => set('#pname', '')],
      ['the endpoint', () => set('#url', 'https://stt.example.com/v1/audio/transcriptions'), () => set('#url', URL0)],
      ['the model', () => set('#model', 'whisper-1'), () => set('#model', 'gpt-transcribe')],
      ['the language', () => set('#lang', 'sv'), () => set('#lang', '')],
      ['the key emptied (clearkey)', () => set('#key', ''), () => set('#key', 'sk-mock-0000')],
      ['the key', () => set('#key', 'sk-other'), () => set('#key', 'sk-mock-0000')],
      ['the layout', () => choose('#layout', 'us'), () => choose('#layout', 'se-mac')],
      ['the Send key', () => choose('#sendkey', '0'), () => choose('#sendkey', '1')],
      ['the rotation', () => choose('#orient', '0'), () => choose('#orient', '4')],
      ['Battery saver, switched and switched back', () => page.click('#bsv'), () => page.click('#bsv')],
      ['Update firmware without asking', () => page.click('#una'), () => page.click('#una')],
      ['a phrase edited', () => set('#ph0', 'On my way!!'), () => set('#ph0', 'On my way!')],
      ['a phrase written in a new field', () => set('#ph3', 'Hi'), () => set('#ph3', '')],
      ['Use VocaKey server, and Use my server again', () => page.click('#vk'), () => page.click('#my')],
      [
        'the server chosen with an arrow key',
        () => page.focus('#my').then(() => page.keyboard.press('ArrowLeft')),
        () => page.keyboard.press('ArrowRight'),
      ],
      [
        'a profile added, then removed',
        () => page.click('#pt1').then(() => page.click('#padd1')),
        () => page.click('#prm1').then(() => page.click('#pt0')),
      ],
    ];
    // Update firmware without asking is under Advanced options, which is only the page's
    await page.click('#adv');
    await stillGreyed('after Advanced options opened');
    for (const [what, change, undo] of steps) {
      await change();
      await saveIs(true, `after ${what}`);
      expect(await text('#sh')).toBe('');
      await undo();
      await saveIs(false, `after ${what} was undone`);
      expect(await text('#sh')).toBe(NOTHING_LAN);
    }
    expect(saves()).toEqual([]);
  });

  test('what is only the page’s is no change: tabs, Advanced options, Show, a phrase field opened, Bluetooth', async () => {
    await unlock();
    await saveIs(false, 'right after the PIN step');
    for (const [what, act] of [
      ['a tab', () => page.click('#pt2')],
      ['the tab back', () => page.click('#pt0')],
      ['Advanced options', () => page.click('#adv')],
      ['Show the key', () => page.click('#tk')],
      ['Show the password', () => page.click('#tp')],
      ['Add phrase, left empty', () => page.click('#pa')],
      ['the Bluetooth switch (which acts at once)', () => page.click('#bo')],
    ] as const) {
      await act();
      await stillGreyed(`after ${what}`);
    }
    expect(await text('#sh')).toBe(NOTHING_LAN);
  });

  test('a phrase removed is a change; written back where it was, none', async () => {
    await unlock();
    await page.click('#phs .f:nth-child(1) .rx');
    await saveIs(true, 'after a phrase was removed');
    expect(await value('#ph0')).toBe('Quote " and back\\slash');
    // Back as it was: the first phrase first again
    await set('#ph0', 'On my way!');
    await set('#ph1', 'Quote " and back\\slash');
    await page.click('#pa');
    await set('#ph2', 'Sounds good, thanks!');
    await saveIs(false, 'after the phrases were written back');
  });

  test('Use this profile is a change, and back to the one in use none; Remove profile is one', async () => {
    // A device with two profiles: one added here and saved
    await unlock();
    await page.click('#pt1');
    await page.click('#padd1');
    await page.click('#sb');
    await untilText('h1', 'Saved');
    await open(LAN); // the PIN is remembered
    await untilVisible('#sf');
    await saveIs(false, 'with two profiles stored');
    await page.click('#pt1');
    await page.click('#puse1');
    await saveIs(true, 'after Use this profile');
    await page.click('#pt0');
    await page.click('#puse0');
    await saveIs(false, 'after the one in use was chosen again');
    await page.click('#pt1');
    await page.click('#prm1');
    await saveIs(true, 'after Remove profile');
  });

  for (const [what, stray, note] of [
    ['a key', '&model=vocakey&key=sk-left-behind', 'Saving deletes the API key stored for this profile.'],
    ['another model', '&model=whisper-1&clearkey=1', ''],
  ] as const)
    test(`${what} stored beside the VocaKey server: a save as it is tidies it, so there is something to save`, async () => {
      // As a page that typed the VocaKey server's address into Use my server could leave it (or an older firmware)
      const r = await fetch(`${LAN}/save`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
        body: `ssid=HomeWiFi-5G&url=${encodeURIComponent(VK_URL)}${stray}&layout=se-mac&sendkey=1&orient=4&pin=${PIN}`,
      });
      expect(r.ok).toBe(true);
      await unlock();
      expect(await attr('#vk', 'aria-checked')).toBe('true');
      if (note) expect(await text('#vd')).toBe(note);
      await saveIs(true, 'right after the PIN step');
      expect(await text('#sh')).toBe('');
      await page.click('#sb');
      expect(await posted('/save')).toContain(
        `&url=${encodeURIComponent(VK_URL)}&model=vocakey&lang=&clearkey=1&key=&`,
      );
      await untilText('h1', 'Saved');
      expect((await stored(LAN)).profiles[0]).toMatchObject({ url: VK_URL, model: 'vocakey', key: '', has_key: 0 });
      // Tidied: opened again, nothing to save
      await open(LAN);
      await untilVisible('#sf');
      await saveIs(false, 'opened again after the save');
    });

  test('Enter in a field and Save from the keyboard do nothing while it is greyed, and say why', async () => {
    await unlock();
    await page.focus('#lang');
    await page.keyboard.press('Enter');
    await untilText('#se', NOTHING_LAN);
    expect(await text('#sh')).toBe('');
    // Tab still stops at it; Space and Enter on it do nothing more
    await page.focus('#xp');
    await page.keyboard.press('Tab');
    expect(await focused()).toBe('sb');
    await page.keyboard.press('Space');
    await page.keyboard.press('Enter');
    await Bun.sleep(300);
    expect(saves()).toEqual([]);
    // A change: the alert goes, and Enter in a field saves
    await set('#lang', 'sv');
    await saveIs(true, 'after the language changed');
    expect(await text('#se')).toBe('');
    await page.focus('#lang');
    await page.keyboard.press('Enter');
    expect(await posted('/save')).toContain('&lang=sv&');
    await untilText('h1', 'Saved');
  });

  test('said again, a message is emptied first, so that a screen reader says it again: a press, a refusal', async () => {
    await unlock();
    await page.click('#sb');
    await untilText('#se', NOTHING_LAN);
    // The same press again: for a frame or more the alert is empty, then the words are back
    expect(await pressedAgain()).toBe('');
    await untilText('#se', NOTHING_LAN);
    expect(await text('#sh')).toBe(''); // the line about it stays out of the way meanwhile
    expect(saves()).toEqual([]);
    // A refusal the page makes itself, twice: the same
    await set('#ph0', 'x'.repeat(4001));
    await saveIs(true, 'with the phrases too long');
    const TOO_LONG = 'The phrases are too long together. Shorten them to save.';
    await page.click('#sb');
    await untilText('#se', TOO_LONG);
    expect(await pressedAgain()).toBe('');
    await untilText('#se', TOO_LONG);
    expect(saves()).toEqual([]);
  });

  test('a refused save: clickable while the changes are there; undone, greyed, the refusal gone', async () => {
    await unlock();
    await set('#lang', 'has space');
    await page.click('#sb');
    await untilText('#se', 'The language code must have no spaces, as in en or pt.');
    await saveIs(true, 'after the refusal');
    expect(await text('#sh')).toBe('');
    await set('#lang', 'still has space');
    await saveIs(true, 'after another edit');
    expect(await text('#se')).toBe('The language code must have no spaces, as in en or pt.');
    await set('#lang', '');
    await saveIs(false, 'after the change was undone');
    expect(await text('#se')).toBe('');
    expect(await text('#sh')).toBe(NOTHING_LAN);
  });

  test('a file exported and imported again as it is: still something to save (it sets the device’s own preferences)', async () => {
    await unlock();
    await catchDownloads();
    await page.click('#xe');
    await page.click('#xo');
    await until('the export', `!!document.querySelector('#xd').textContent`);
    const [file] = await downloaded();
    await saveIs(false, 'after the export');
    await page.click('#xp');
    await set('#xt', file.text);
    await stillGreyed('with a file’s text pasted, before it is imported');
    await page.click('#xg');
    await saveIs(true, 'after the import');
    await page.click('#sb');
    expect(await posted('/save')).toContain('&bright=4&aon=0&dim=60&beep=40&ble=1&');
    await untilText('h1', 'Saved');
  });

  for (const [window, width, height] of WINDOWS)
    test(`${window}: the line that says why is one line, over the button, which stays where it was`, async () => {
      await page.setViewport({ width, height });
      await unlock();
      await saveIs(false, 'right after the PIN step');
      const bar = () =>
        page.evaluate(() => {
          const r = (s: string) => document.querySelector(s)!.getBoundingClientRect();
          return { top: r('.sv').top, line: r('#sh').height, gap: r('#sb').top - r('#sh').bottom, save: r('#sb').bottom };
        });
      const greyed = await bar();
      expect(await inView('#sh')).toBe(true);
      expect(await inView('#sb')).toBe(true);
      expect(greyed.line).toBeLessThan(24);
      expect(greyed.gap).toBe(8);
      expect(height - greyed.save).toBe(12);
      await set('#lang', 'sv');
      await saveIs(true, 'after a change');
      const active = await bar();
      expect(active.save).toBe(greyed.save);
      expect(Math.round(active.top - greyed.top)).toBe(Math.round(greyed.line + greyed.gap));
    });
});

describe.skipIf(!!process.env.E2E_ROOT)('home network: Save, the edge cases', () => {
  const LAB = 'https://stt.lab.example/v1/audio/transcriptions';
  const DESK = 'http://192.168.1.50:8000/v1/audio/transcriptions';

  test('a profile removed, added back and typed back as it was: nothing to save, but for one of my server with no key', async () => {
    // Profile 2 on my server with a key, 3 on the VocaKey server, 4 on my server (a local one) with no key
    await storeLan(
      `ssid=HomeWiFi-5G&url=${enc(URL0)}&model=gpt-transcribe&key=sk-mock-0000` +
        `&pname1=Lab&url1=${enc(LAB)}&model1=whisper-1&key1=sk-lab-1111` +
        `&pname2=Free&url2=${enc(VK_URL)}&model2=vocakey&lang2=de&clearkey2=1&key2=` +
        `&pname3=Desk&url3=${enc(DESK)}&model3=whisper-1&key3=&layout=se-mac&sendkey=1&orient=4`,
    );
    await unlock();
    await saveIs(false, 'right after the PIN step');
    // Profile 2, its key typed back too
    await page.click('#pt1');
    await page.click('#prm1');
    await saveIs(true, 'after profile 2 was removed');
    await page.click('#padd1');
    await page.click('#my1');
    await set('#pname1', 'Lab');
    await set('#url1', LAB);
    await set('#model1', 'whisper-1');
    await set('#key1', 'sk-lab-1111');
    await saveIs(false, 'after profile 2 was typed back, with its key');
    // Profile 3 on the VocaKey server: its name and language
    await page.click('#pt2');
    await page.click('#prm2');
    await saveIs(true, 'after profile 3 was removed');
    await page.click('#padd2');
    await set('#pname2', 'Free');
    await set('#lang2', 'de');
    await saveIs(false, 'after profile 3 was typed back');
    // Profile 4, with no key to type back. Added on this page, the profile is new to it, and another page may have
    // stored a key in its slot meanwhile: so a save of a new profile with its key empty asks the device to delete any
    // key there (clearkey3=1: rules() in App.svelte), which the profile as stored did not. That is something to save,
    // and Save stays clickable.
    await page.click('#pt3');
    await page.click('#prm3');
    await saveIs(true, 'after profile 4 was removed');
    await page.click('#padd3');
    await page.click('#my3');
    await set('#pname3', 'Desk');
    await set('#url3', DESK);
    await set('#model3', 'whisper-1');
    await stillClickable('after profile 4 was typed back, with no key');
    await page.click('#sb');
    expect(await posted('/save')).toContain(
      `&pname3=Desk&url3=${enc(DESK)}&model3=whisper-1&lang3=&clearkey3=1&key3=&`,
    );
    await untilText('h1', 'Saved');
  });

  test('another host turns Accept any certificate off; typed back, the switch stays off, so Save stays clickable until it is on again', async () => {
    await storeLan(
      `ssid=HomeWiFi-5G&url=${enc(LAB)}&model=whisper-1&key=sk-lab-1111&insecure=1&layout=se-mac&sendkey=1&orient=4`,
    );
    await unlock();
    await saveIs(false, 'right after the PIN step');
    expect(await prop<boolean>('#ins', 'checked')).toBe(true);
    await retype('#url', 'https://other.example/v1/audio/transcriptions');
    await saveIs(true, 'after the host changed');
    expect(await prop<boolean>('#ins', 'checked')).toBe(false);
    // The switch vouches for the server it was switched on for: an endpoint typed in never brings it back, not even
    // one at that server's host
    await retype('#url', LAB);
    await stillClickable('after the host was typed back');
    expect(await prop<boolean>('#ins', 'checked')).toBe(false);
    await page.click('#ins');
    await saveIs(false, 'after the switch was on again');
  });

  test('a phrase of only spaces is something to save: the request carries it (the device drops it)', async () => {
    await unlock();
    await page.click('#pa');
    await stillGreyed('after Add phrase');
    // The page sends what the field holds; the device tidies each phrase as it saves it (core/phrases.c), and drops
    // one left empty. The page counts what it sends.
    await page.type('#ph3', '   ');
    await saveIs(true, 'with a phrase of spaces');
    await set('#ph3', '');
    await saveIs(false, 'with the phrase emptied');
    await page.type('#ph3', '   ');
    await saveIs(true, 'with the spaces again');
    await page.click('#sb');
    expect(await posted('/save')).toContain('&ph3=%20%20%20&ph4=&');
    await untilText('h1', 'Saved');
    expect((await stored(LAN)).phrases).toEqual(['On my way!', 'Quote " and back\\slash', 'Sounds good, thanks!']);
  });

  test('a space around the key is no change: a save trims it (a password it does not)', async () => {
    await unlock();
    await page.focus('#key');
    await page.keyboard.press('End');
    await page.keyboard.type(' ');
    await stillGreyed('with a space after the key');
    await page.keyboard.press('Home');
    await page.keyboard.type(' ');
    await stillGreyed('with a space before it too');
    await page.focus('#pass');
    await page.keyboard.press('End');
    await page.keyboard.type(' ');
    await saveIs(true, 'with a space after the password');
  });

  test('two changes, one undone: still something to save; the other undone too, nothing', async () => {
    await unlock();
    await set('#lang', 'sv');
    await choose('#layout', 'us');
    await saveIs(true, 'after two changes');
    await set('#lang', '');
    await stillClickable('after the first was undone');
    await choose('#layout', 'se-mac');
    await saveIs(false, 'after the second was undone');
  });
});
