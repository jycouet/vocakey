// Every control in the settings form, changed and changed back in place, on one page load for each situation: Save is
// clickable exactly while what a save would send differs from what it would have sent as the page loaded
// (lib/save.ts). The test reads the request the browser's own way (FormData: the form's named, enabled, checked
// fields), compared as save.ts compares it: a key trimmed, and the three switches a save sends only once they were
// changed here (prof, unasked, saver) by their value.
//
// The walk takes the controls from the form as the page has them (form.elements), so a control added to the form is
// walked too, and one the walk does not know fails it: give it a kind in kindOf(), or, if it is only the page's and
// never sent, a line in PAGE_ONLY. What a change shows (a profile added, Use my server) is walked before the change is
// undone. Each time it takes the controls, it also checks that every id in the page is unique.
import { describe, expect, test } from 'bun:test';
import { AP, attr, focused, LAN, open, page, PIN, set, setup, unlock, untilVisible, visible } from './harness';

const enc = encodeURIComponent;
const VK_URL = 'https://vocakey.dev/v1/audio/transcriptions';

/** A set-up device with a profile of every kind: 1 its own server with a key (the mock's), 2 the VocaKey server, 3 an
 *  https:// server of its own with a key and Accept any certificate, in use, 4 an http:// one with no key; four
 *  phrases of ten; Update firmware without asking and Battery saver on. The Wi-Fi password stays the mock's. */
const SEEDED = [
  'ssid=HomeWiFi-5G',
  `pname=Work&url=${enc('https://api.openai.com/v1/audio/transcriptions')}&model=gpt-transcribe&lang=en`,
  'key=sk-mock-0000',
  `pname1=Free&url1=${enc(VK_URL)}&model1=vocakey&lang1=de&clearkey1=1&key1=`,
  `pname2=Lab&url2=${enc('https://stt.lab.example/v1/audio/transcriptions')}&model2=whisper-large-v3&lang2=sv`,
  'key2=sk-lab-2222&insecure2=1',
  `pname3=&url3=${enc('http://192.168.1.50:8000/v1/audio/transcriptions')}&model3=whisper-1&lang3=&key3=`,
  'unasked=1&layout=de&sendkey=2',
  ['On my way!', 'Thanks', 'Quote " and back\\slash', 'Bis gleich'].map((p, i) => `ph${i}=${enc(p)}`).join('&'),
  `orient=1&saver=1&prof=2&pin=${PIN}`,
].join('&');

/** A control of the form, as the walk finds it. */
interface Ctl {
  /** A selector: its id, else its name (a hidden field), else its label (a phrase's x) */
  sel: string;
  id: string;
  name: string;
  tag: string;
  type: string;
  label: string;
  disabled: boolean;
}

type Kind =
  | 'text'
  | 'select'
  | 'switch'
  | 'server'
  | 'reset'
  | 'use'
  | 'remove'
  | 'add'
  | 'phrase x'
  | 'hidden'
  | 'page';

/** What is only the page's: no name, so never in a save, and never something to save. Each is used as a person would,
 *  where that is harmless here, and Save must not move. */
const PAGE_ONLY: [RegExp, string, ((sel: string) => Promise<unknown>) | null][] = [
  [/^pt\d$/, 'a profile’s tab', click],
  [/^(tp|tk\d?)$/, 'Show, then Hide', twice],
  [/^adv$/, 'Advanced options, closed and opened', twice],
  [/^pa$/, 'Add phrase (every field is open by now)', click],
  [/^bo$/, 'the Bluetooth switch, which acts at once, off and on', twice],
  [/^(bp|bf)$/, 'Pair a computer, which acts at once; Forget computer, whose first tap only asks for a second', click],
  [/^xe$/, 'Export settings: its question, then Cancel', (sel) => click(sel).then(() => click('#xc'))],
  [/^xp$/, 'Paste a file’s text: opened and closed', twice],
  [/^(xi|xf|xt|xg|xw|xj|xy)$/, 'the rest of the settings file (an import is something to save: save.test.ts)', null],
  [/^sb$/, 'Save', null],
];

/** What the walk does with a control; undefined: it does not know it. */
function kindOf(c: Ctl): Kind | undefined {
  const { id, name, type } = c;
  // Carried by the control that sets it: an endpoint and a model on the VocaKey server, its key deleted, an empty
  // slot's endpoint, the profile in use
  if (type == 'hidden') return !id && /^((url|model|clearkey|key)\d?|prof)$/.test(name) ? 'hidden' : undefined;
  // Sent, each under its own id but Accept any certificate (insecure, insecure1, ...)
  if (name) {
    if (/^ins\d?$/.test(id) && name == 'insecure' + id.slice(3) && type == 'checkbox') return 'switch';
    if (id != name) return undefined;
    if (c.tag == 'select') return /^(layout|sendkey|orient)$/.test(id) ? 'select' : undefined;
    return c.tag == 'input' && /^(ssid|pass|(pname|url|model|lang|key)\d?|ph\d)$/.test(id) ? 'text' : undefined;
  }
  // Not sent themselves, but they change what is
  if (/^(una|bsv)$/.test(id) && type == 'checkbox') return 'switch'; // sent as unasked, saver
  if (id == 'netsel') return 'select'; // Nearby: writes the network's name
  if (/^(vk|my)\d?$/.test(id)) return 'server';
  if (/^r[um]\d?$/.test(id)) return 'reset';
  if (/^puse\d$/.test(id)) return 'use';
  if (/^prm\d$/.test(id)) return 'remove';
  if (/^padd\d$/.test(id)) return 'add';
  if (!id && /^Remove phrase \d+$/.test(c.label)) return 'phrase x';
  if (PAGE_ONLY.some(([ids]) => ids.test(id))) return 'page';
}

/** Clicks it as a person would, scrolled to the middle of the window first (not under the bar Save is in). */
async function click(sel: string) {
  await page.$eval(sel, (e) => e.scrollIntoView({ block: 'center' }));
  await page.click(sel);
}

async function twice(sel: string) {
  await click(sel);
  await click(sel);
}

/** Whether Save is clickable, and the request as compared: the form's own fields, each key trimmed, then the three
 *  switches by their value. Taken once the page has answered the last event (it asks after each, once it has drawn
 *  what the event changed). */
const state = () =>
  page.evaluate(async () => {
    await new Promise((r) => setTimeout(r));
    const form = document.querySelector('#sf') as HTMLFormElement;
    const parts: string[] = [];
    for (const [n, v] of new FormData(form))
      if (n != 'prof') parts.push(`${n}=${/^key\d?$/.test(n) ? String(v).trim() : v}`);
    const on = (s: string) => (document.querySelector(s) as HTMLInputElement).checked;
    parts.push(`prof=${(form.elements.namedItem('prof') as HTMLInputElement).value}`);
    parts.push(`unasked=${on('#una')}`, `saver=${on('#bsv')}`);
    const clickable = document.querySelector('#sb')!.getAttribute('aria-disabled') == 'false';
    return { clickable, request: parts.join('&') };
  });

/** The request as the page loaded. */
let loaded = '';
/** Why Save stays clickable with that request, if it does (a profile typed back as new: removeAndAddBack()). */
let stays = '';

/** Save is clickable if, and only if, the request differs from the one as loaded. Gives the request. */
async function check(step: string) {
  const { clickable, request } = await state();
  expect({ step, clickable }).toEqual({ step, clickable: request != loaded || !!stays });
  return request;
}

/** The form's controls, each one the walk knows; and every id in the page, unique. */
async function controls(where: string): Promise<Ctl[]> {
  const { all, ids } = await page.$eval('#sf', (f) => ({
    all: Array.from((f as HTMLFormElement).elements, (x) => {
      const e = x as HTMLInputElement;
      const label = e.getAttribute('aria-label') || '';
      const sel = e.id ? '#' + e.id : e.name ? `[name="${e.name}"]` : `[aria-label="${label}"]`;
      const tag = e.tagName.toLowerCase();
      return { sel, id: e.id, name: e.name || '', tag, type: e.type, label, disabled: e.disabled };
    }),
    ids: Array.from(document.querySelectorAll('[id]'), (e) => e.id),
  }));
  const twins = [...new Set(ids.filter((id, i) => ids.indexOf(id) != i))];
  expect({ where, twins }).toEqual({ where, twins: [] });
  expect({ where, unknown: all.filter((c) => !kindOf(c)).map((c) => c.sel) }).toEqual({ where, unknown: [] });
  return all;
}

/** What the named fields hold (a switch: whether it is on), and Nearby's choice, by id. */
const values = () =>
  page.$eval('#sf', (f) => {
    const out: Record<string, string | boolean> = {};
    for (const e of Array.from((f as HTMLFormElement).elements) as HTMLInputElement[]) {
      if (!e.id || e.type == 'hidden') continue;
      if (e.type == 'checkbox') {
        if (e.name || e.id == 'una' || e.id == 'bsv') out[e.id] = e.checked;
      } else if (e.tagName == 'SELECT' || (e.tagName == 'INPUT' && e.name)) out[e.id] = e.value;
    }
    return out;
  });

/** Puts back what values() gave: the switches last, as an endpoint typed back leaves Accept any certificate off. */
async function restore(before: Record<string, string | boolean>) {
  let now = await values();
  for (const [id, v] of Object.entries(before)) {
    if (typeof v != 'string' || !(id in now) || now[id] == v) continue;
    if (await page.$eval('#' + id, (e) => e.tagName == 'SELECT')) await page.select('#' + id, v);
    else await set('#' + id, v);
  }
  now = await values();
  for (const [id, v] of Object.entries(before))
    if (typeof v == 'boolean' && id in now && now[id] != v) {
      await reveal('#' + id);
      await click('#' + id);
    }
}

/** Shows the profile a control is in, or whose certificate switch it is, if another profile is shown. */
async function reveal(sel: string) {
  const k = await page.$eval(sel, (e) => {
    const panel = e.closest<HTMLElement>('[role=tabpanel]');
    const ins = /^ins(\d?)$/.exec(e.id);
    return panel ? Number(panel.dataset.k) : ins ? Number(ins[1] || 0) : -1;
  });
  if (k < 0 || (await attr(`#pt${k}`, 'aria-selected')) == 'true') return;
  await click(`#pt${k}`);
  await check(`profile ${k + 1}’s tab`);
}

/** A field typed in, the way a person would: x at its end. */
async function typeX(sel: string) {
  await page.focus(sel);
  expect(await focused()).toBe(sel.slice(1));
  await page.keyboard.press('End');
  await page.keyboard.type('x');
  await check(`${sel}: x typed at the end`);
}

/** After a change that shows controls of its own: Save, then the controls it showed (or enabled), walked. */
async function walkShown(step: string, before: Ctl[], skip: string[] = []) {
  await check(step);
  const was = new Map(before.map((c) => [c.sel, c.disabled]));
  const now = await controls(step);
  await walk(
    now.filter((c) => !was.has(c.sel) || (was.get(c.sel) && !c.disabled)),
    skip,
  );
}

/** Each kind's change, with its undo where a person would undo it as part of it; visit() then puts back whatever is
 *  left (restore()) and holds the request to the one before. */
const CHANGE: Record<Exclude<Kind, 'hidden' | 'page' | 'remove'>, (c: Ctl) => Promise<unknown>> = {
  text: async (c) => {
    await typeX(c.sel);
    await page.keyboard.press('Backspace');
  },
  select: async (c) => {
    const other = await page.$eval(c.sel, (e) => {
      const s = e as HTMLSelectElement;
      return Array.from(s.options).find((o) => o.value && o.value != s.value)!.value;
    });
    await page.select(c.sel, other);
    await check(`${c.sel}: ${other} chosen`);
  },
  switch: async (c) => {
    await click(c.sel);
    await check(`${c.sel} switched`);
    await click(c.sel);
  },
  // The chosen one, clicked: nothing. The other one, chosen with an arrow key from the one that is (a keydown, and no
  // other event, tells the page), and what it shows walked; then a click on the first again.
  server: async (c) => {
    if ((await attr(c.sel, 'aria-checked')) == 'true') {
      await click(c.sel);
      return check(`${c.sel}, chosen already, clicked`);
    }
    const other = (c.id.startsWith('vk') ? '#my' : '#vk') + c.id.replace(/^\D+/, '');
    const before = await controls(`before ${c.sel}`);
    await page.focus(other);
    await page.keyboard.press('ArrowRight');
    expect(await attr(c.sel, 'aria-checked')).toBe('true');
    await walkShown(`${c.sel} chosen with an arrow key`, before);
    await click(other);
  },
  // A reset puts back the default of Use my server. At the default already, its button shows once the field holds
  // something else.
  reset: async (c) => {
    if (!(await visible(c.sel))) await typeX(c.sel.replace(/^#ru/, '#url').replace(/^#rm/, '#model'));
    await click(c.sel);
    await check(`${c.sel} pressed`);
  },
  use: async (c) => {
    const inUse = await page.$eval('[name=prof]', (e) => (e as HTMLInputElement).value);
    await click(c.sel);
    await check(`${c.sel} pressed`);
    await reveal(`#pp${inUse}`);
    await click(`#puse${inUse}`);
  },
  // Added, what it shows walked (its Remove profile is the undo), and removed
  add: async (c) => {
    const k = c.id.slice(4);
    const before = await controls(`before ${c.sel}`);
    await click(c.sel);
    await walkShown(`${c.sel}: profile ${Number(k) + 1} added`, before, [`#prm${k}`]);
    await reveal(`#prm${k}`);
    await click(`#prm${k}`);
  },
  // The phrases under it move up one; written back, and the last field opened again
  'phrase x': async (c) => {
    const before = await values();
    await click(c.sel);
    await check(`${c.label} pressed`);
    await restore(before);
    await click('#pa');
  },
};

async function visit(c: Ctl, kind: Kind) {
  if (kind == 'hidden') return;
  if (!(await page.$(c.sel))) throw new Error(`${c.sel} is gone`);
  await reveal(c.sel);
  const { shown, disabled } = await page.$eval(c.sel, (e) => ({
    shown: e.getClientRects().length > 0,
    disabled: (e as HTMLInputElement).disabled,
  }));
  // Nothing a person can change: Accept any certificate with no https:// endpoint, Pair while connected, ...
  if (disabled) return;
  if (kind == 'page') {
    const [, what, use] = PAGE_ONLY.find(([ids]) => ids.test(c.id))!;
    if (use && shown) {
      await use(c.sel);
      await check(`${c.sel}: ${what}`);
    }
    return;
  }
  if (!shown && kind != 'reset') throw new Error(`${c.sel} is not shown`);
  const before = await values();
  const was = await check(`before ${c.sel}`);
  await CHANGE[kind as keyof typeof CHANGE](c);
  await restore(before);
  const step = `${c.sel} changed back`;
  expect({ step, request: await check(step) }).toEqual({ step, request: was });
}

/** Each control in turn. A stored profile's Remove profile comes last: see removeAndAddBack(). */
async function walk(all: Ctl[], skip: string[] = []) {
  const removes: Ctl[] = [];
  for (const c of all) {
    if (skip.includes(c.sel)) continue;
    const kind = kindOf(c)!;
    if (kind == 'remove') removes.push(c);
    else await visit(c, kind);
  }
  for (const c of removes) await removeAndAddBack(c);
}

/** A stored profile removed, added back, and typed back as it was: the request is the one as loaded. For one of the
 *  person's own server with no key, Save stays clickable all the same, and from then on: added on this page, the
 *  profile is new to it, and a save of a new one with its key empty sends clearkey1=1 (and so on), as another page
 *  may have stored a key in its slot meanwhile (rules() in App.svelte; save.test.ts presses Save to show it). So
 *  these come last, and such a profile last of all (the seeded device has one, the last). */
async function removeAndAddBack(c: Ctl) {
  const k = Number(c.id.slice(3));
  await reveal(c.sel);
  const before = await values();
  const own = (await attr(`#my${k}`, 'aria-checked')) == 'true';
  await click(c.sel);
  await check(`${c.sel}: profile ${k + 1} removed`);
  await click(`#padd${k}`);
  await check(`profile ${k + 1} added back`);
  if (own) {
    await click(`#my${k}`);
    await check(`profile ${k + 1} on Use my server again`);
    if (!String(before[`key${k}`]).trim()) stays = `profile ${k + 1}, added back with no key, sends clearkey${k}=1`;
  }
  await restore(before);
  await check(`profile ${k + 1} typed back as it was`);
}

/** The walk, on a page just loaded: Save greyed; Advanced options and every phrase field opened (only the page's);
 *  then every control. */
async function everyControl(where: string) {
  const { clickable, request } = await state();
  expect(clickable).toBe(false);
  loaded = request;
  stays = '';
  if (!(await page.$eval('#adv', (e) => (e as HTMLInputElement).checked))) await click('#adv');
  while (await visible('#pa')) await click('#pa');
  await check('Advanced options and every phrase field open');
  await walk(await controls(where));
}

setup();

// Not on the old page (E2E_ROOT), whose Save was always clickable.
describe.skipIf(!!process.env.E2E_ROOT)('every control: Save clickable while a save would send something else', () => {
  test('home network: four profiles of every kind, phrases, both switches on', async () => {
    const r = await fetch(`${LAN}/save`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
      body: SEEDED,
    });
    expect(r.ok).toBe(true);
    await unlock();
    await everyControl('home network');
    // The last profile, typed back with no key, left Save clickable (removeAndAddBack())
    expect(stays).toBe('profile 4, added back with no key, sends clearkey3=1');
  });

  test('setup hotspot: a fresh device, its other profiles added one by one', async () => {
    await open(AP);
    await untilVisible('#ubt');
    await untilVisible('#netsel');
    await everyControl('setup hotspot');
    expect(stays).toBe('');
  });
});
