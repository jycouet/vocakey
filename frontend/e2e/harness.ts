// The end-to-end tests' harness: a mock device (tools/preview_portal.py) and Chrome, driven over the DevTools
// protocol. Each test gets a fresh tab and a mock reset to how it started; every POST the page sends is recorded,
// body and all, so a test can say exactly what went to the device.
//
// E2E_ROOT runs the tests against another checkout's page and mock (an older commit's, in a git worktree) to see
// both pages behave the same. CHROME names the browser; the default is Google Chrome where it usually is.
import { afterAll, beforeAll, beforeEach, expect } from 'bun:test';
import { existsSync, mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import puppeteer, { type Browser, type ElementHandle, type HTTPRequest, type Page } from 'puppeteer-core';

export const PIN = '123456';
const ROOT = resolve(process.env.E2E_ROOT || join(import.meta.dir, '..', '..'));
const PORT = Number(process.env.E2E_PORT || 4374);
export const AP = `http://127.0.0.1:${PORT}`;
export const LAN = `http://127.0.0.1:${PORT + 1}`;

function chromePath(): string {
  if (process.env.CHROME) return process.env.CHROME;
  for (const p of [
    '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome',
    '/usr/bin/google-chrome',
    '/usr/bin/google-chrome-stable',
    '/usr/bin/chromium',
  ])
    if (existsSync(p)) return p;
  throw new Error('no Chrome found: set CHROME to its executable');
}

let mock: ReturnType<typeof Bun.spawn> | undefined;
let browser: Browser;
export let page: Page;
/** Every POST the page has sent since the test began: where to, and the body. */
export let posts: { path: string; body: string }[] = [];

async function startMock() {
  mock = Bun.spawn(['python3', join(ROOT, 'tools/preview_portal.py'), '--port', String(PORT), '--pin', PIN], {
    stdout: 'pipe',
    stderr: 'inherit',
  });
  const reader = (mock.stdout as ReadableStream<Uint8Array>).getReader();
  let seen = '';
  while (!seen.includes('home network')) {
    const { value, done } = await reader.read();
    if (done) throw new Error(`the mock device did not start:\n${seen}`);
    seen += new TextDecoder().decode(value);
  }
  reader.releaseLock();
}

/** The hooks: each test file calls this once, at its top. */
export function setup() {
  beforeAll(async () => {
    await startMock();
    // Chrome's sandbox needs user namespaces, which GitHub's Ubuntu runners restrict: none there.
    const args = ['--no-first-run', ...(process.env.CI ? ['--no-sandbox'] : [])];
    browser = await puppeteer.launch({ executablePath: chromePath(), headless: true, args });
  });
  afterAll(async () => {
    await browser?.close();
    mock?.kill();
    page = undefined as unknown as Page;
  });
  beforeEach(fresh);
}

async function fresh() {
  await fetch(`${AP}/__reset`);
  if (page && !page.isClosed()) await page.close();
  // Each test in a browser context of its own: no remembered PIN from the one before.
  const context = await browser.createBrowserContext();
  page = await context.newPage();
  await page.setViewport({ width: 420, height: 900 });
  posts = [];
  page.on('request', (r: HTTPRequest) => {
    if (r.method() == 'POST') posts.push({ path: new URL(r.url()).pathname, body: r.postData() || '' });
  });
  page.on('pageerror', (e) => console.error('page error:', e));
}

/** A hook of the mock's (tools/preview_portal.py): what the device's own screen would do. */
export async function device(port: string, what: string) {
  const r = await fetch(`${port}${what}`);
  if (!r.ok) throw new Error(`${what}: ${r.status}`);
}

export async function open(url: string) {
  await page.goto(url, { waitUntil: 'load' });
}

export const text = (sel: string) => page.$eval(sel, (e) => (e as HTMLElement).innerText.trim());
export const value = (sel: string) => page.$eval(sel, (e) => (e as HTMLInputElement).value);
export const prop = <T>(sel: string, name: string) => page.$eval(sel, (e, n) => (e as any)[n], name) as Promise<T>;
export const attr = (sel: string, name: string) => page.$eval(sel, (e, n) => e.getAttribute(n), name);
export const focused = () => page.evaluate(() => document.activeElement?.id || '');

/** Whether the element is there and takes up room (not hidden, nor inside something hidden). */
export const visible = (sel: string) =>
  page.evaluate((s) => {
    const e = document.querySelector(s) as HTMLElement | null;
    return !!e && e.getClientRects().length > 0;
  }, sel);

/** Whether the element is in the window, all of it, with nothing over its middle: what a person sees and can tap. */
export const inView = (sel: string) =>
  page.evaluate((s) => {
    const e = document.querySelector(s) as HTMLElement | null;
    if (!e || !e.getClientRects().length) return false;
    const r = e.getBoundingClientRect();
    const d = document.documentElement;
    if (r.top < 0 || r.left < 0 || r.bottom > d.clientHeight || r.right > d.clientWidth) return false;
    const top = document.elementFromPoint(r.left + r.width / 2, r.top + r.height / 2);
    return !!top && e.contains(top);
  }, sel);

/** Waits for a condition in the page, and says which when it does not come. */
export async function until(what: string, fn: string, timeout = 5000) {
  try {
    await page.waitForFunction(fn, { timeout, polling: 50 });
  } catch {
    throw new Error(`timed out waiting for ${what}`);
  }
}

export const untilText = (sel: string, want: string, timeout = 5000) =>
  until(
    `${sel} to say ${JSON.stringify(want)}`,
    `(() => { const e = document.querySelector(${JSON.stringify(sel)}); return !!e && e.innerText.trim() == ${JSON.stringify(want)} })()`,
    timeout,
  );

export const untilVisible = (sel: string, timeout = 5000) =>
  until(
    `${sel} to show`,
    `(() => { const e = document.querySelector(${JSON.stringify(sel)}); return !!e && e.getClientRects().length > 0 })()`,
    timeout,
  );

/** Sets a field the way typing would end (one input event), much faster than typing thousands of letters. */
export async function set(sel: string, v: string) {
  await page.$eval(
    sel,
    (e, v) => {
      const i = e as HTMLInputElement;
      i.value = v;
      i.dispatchEvent(new Event('input', { bubbles: true }));
    },
    v,
  );
}

/** Replaces what a field holds by typing, as a person would. */
export async function retype(sel: string, v: string) {
  await set(sel, '');
  await page.type(sel, v);
}

/** Picks an option of a select as a person would: the value changes, and change fires. */
export async function choose(sel: string, v: string) {
  await page.select(sel, v);
}

/** The PIN step, then the settings. */
export async function unlock(pin = PIN) {
  await open(LAN);
  await page.type('#pi', pin);
  await untilVisible('#sf');
}

/** A phone's window and a desktop's, for what depends on the window's size. */
export const WINDOWS = [
  ['a phone', 390, 844],
  ['a desktop', 1280, 800],
] as const;

/** The form's Save (#sb) is in sight wherever the form is scrolled to: its bar (.sv in app.css) sticks to the bottom
 *  of the window while the form goes on under it, and comes to rest at the form's end. On the settings as they are
 *  shown, from the top of the page: at the top, in the middle, a field that takes the focus where the bar is, the
 *  end, and the keyboard's way to the button. */
export async function saveInSight() {
  const at = () =>
    page.evaluate(() => {
      const box = (s: string) => document.querySelector(s)!.getBoundingClientRect();
      const d = document.documentElement;
      // What the form holds last, before the bar
      let last = document.querySelector('.sv')!.previousElementSibling;
      while (last && !last.getClientRects().length) last = last.previousElementSibling;
      return {
        y: Math.round(scrollY),
        end: d.scrollHeight - d.clientHeight,
        window: d.clientHeight,
        width: d.clientWidth,
        wide: d.scrollWidth,
        form: box('#sf').bottom,
        bar: box('.sv').top,
        save: box('#sb').bottom,
        last: last!.getBoundingClientRect().bottom,
      };
    });
  const covers = (sel: string) =>
    page.$eval(sel, (e) => e.getBoundingClientRect().bottom > document.querySelector('.sv')!.getBoundingClientRect().top);

  // At the top: the form ends far below the window, and Save is at the window's bottom edge all the same
  let m = await at();
  expect(m.y).toBe(0);
  expect(m.form).toBeGreaterThan(m.window + 400);
  expect(await inView('#sb')).toBe(true);
  expect(m.window - m.save).toBe(12);
  // The bar reaches into the page's margin, and makes the page no wider than the window
  expect(m.wide).toBe(m.width);

  // In the middle: still there
  await page.evaluate((y) => scrollTo(0, y), Math.round(m.end / 2));
  m = await at();
  expect(m.y).toBeGreaterThan(m.window / 2);
  expect(m.form).toBeGreaterThan(m.window);
  expect(await inView('#sb')).toBe(true);
  expect(m.window - m.save).toBe(12);

  // A field under the bar is in the window, yet not in sight. Once it takes the focus it scrolls clear of the bar
  await page.$eval('#orient', (e) => scrollBy(0, e.getBoundingClientRect().bottom - (document.documentElement.clientHeight - 20)));
  expect(await covers('#orient')).toBe(true);
  expect(await inView('#orient')).toBe(false);
  await page.focus('#orient');
  expect(await covers('#orient')).toBe(false);
  expect(await inView('#orient')).toBe(true);
  expect(await inView('#sb')).toBe(true);

  // At the end: the bar is at rest under the last thing the form holds, over nothing, with Erase in sight below it
  await page.evaluate(() => scrollTo(0, document.documentElement.scrollHeight));
  m = await at();
  expect(m.y).toBe(m.end);
  expect(m.bar).toBeGreaterThanOrEqual(m.last);
  expect(m.window - m.save).toBeGreaterThan(12);
  expect(await inView('#sb')).toBe(true);
  expect(await inView('#eb')).toBe(true);

  // Still the form's last control and its submit button, where Tab gets to after everything else, with a ring to show
  expect(
    await page.$eval('#sf', (f) => {
      const all = Array.from((f as HTMLFormElement).elements) as HTMLButtonElement[];
      const reached = all.filter((x) => !x.disabled && x.tabIndex >= 0 && x.getClientRects().length > 0);
      reached[reached.length - 2].focus();
      return [all[all.length - 1].id, all[all.length - 1].type, reached[reached.length - 1].id];
    }),
  ).toEqual(['sb', 'submit', 'sb']);
  await page.keyboard.press('Tab');
  expect(await focused()).toBe('sb');
  expect(
    await page.$eval('#sb', (e) => {
      const s = getComputedStyle(e);
      return [e.matches(':focus-visible'), s.outlineStyle, s.outlineWidth, s.outlineColor, s.outlineOffset];
    }),
  ).toEqual([true, 'solid', '2px', 'rgb(52, 211, 153)', '2px']);
  await page.evaluate(() => scrollTo(0, 0));
}

export const lastPost = (path: string) => [...posts].reverse().find((p) => p.path == path);

/** Waits until a POST to `path` has gone, and gives its body. */
export async function posted(path: string, timeout = 5000): Promise<string> {
  const end = Date.now() + timeout;
  for (;;) {
    const p = lastPost(path);
    if (p) return p.body;
    if (Date.now() > end) throw new Error(`no POST to ${path}`);
    await Bun.sleep(25);
  }
}

/** A settings file as an export from before profiles wrote one (version 1 of frontend/src/lib/settingsfile.ts: one
 *  service, which an import takes as profile 1), changed by `edit`. */
export function settingsFile(edit: (f: any) => void = () => {}): string {
  const f = {
    format: 'vocakey-settings',
    version: 1,
    device: 'VocaKey-9F00',
    firmware: '1.0-abc1234',
    exported: '2026-12-07T10:00:00.000Z',
    wifi: { network: 'Cabin', password: 'pine cones' },
    transcription: {
      endpoint: 'https://stt.example.com/v1/audio/transcriptions',
      model: 'whisper-1',
      language: 'de',
      apiKey: 'sk-file-1',
      acceptAnyCertificate: true,
    },
    keyboard: { layout: 'de', sendKey: 'ctrl-enter' },
    phrases: ['Bis gleich!', 'Danke & tschüss'],
    // No batterySaver: a file from before that setting, which must still import, and leave the setting alone
    display: { rotation: 'upside-down', brightness: 2, alwaysOn: false, dimAfterSeconds: 0 },
    sound: { volume: 0 },
    bluetooth: { on: false },
    updates: { withoutAsking: false },
  };
  edit(f);
  return JSON.stringify(f, null, 2);
}

/** From now on, a download the page starts is kept, not saved: its file name and what it holds (downloaded()). */
export async function catchDownloads() {
  await page.evaluate(() => {
    const w = window as any;
    w.__downloads = [];
    HTMLAnchorElement.prototype.click = function (this: HTMLAnchorElement) {
      if (this.download) w.__downloads.push({ name: this.download, href: this.href });
    };
  });
}

/** The downloads the page has started since catchDownloads(), each with its text. */
export async function downloaded(): Promise<{ name: string; text: string }[]> {
  return page.evaluate(async () => {
    const out = [];
    for (const d of (window as any).__downloads) out.push({ name: d.name, text: await (await fetch(d.href)).text() });
    return out;
  });
}

/** Chooses a file with this text in the page's file picker (#xf), as a person would. */
export async function chooseFile(text: string, name = 'settings.json') {
  const dir = mkdtempSync(join(tmpdir(), 'vocakey-e2e-'));
  const path = join(dir, name);
  writeFileSync(path, text);
  const input = await page.$('#xf');
  if (!input) throw new Error('no file picker');
  await (input as ElementHandle<HTMLInputElement>).uploadFile(path);
}

/** The settings the mock device has stored, through the page's own door: /config on the hotspot, /unlock on the
 *  home network. */
export async function stored(port: string): Promise<Record<string, any>> {
  const r =
    port == AP
      ? await fetch(`${AP}/config`)
      : await fetch(`${LAN}/unlock`, {
          method: 'POST',
          headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
          body: `pin=${PIN}`,
        });
  return r.json();
}
