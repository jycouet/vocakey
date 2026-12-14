import { describe, expect, test } from 'bun:test';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { device, firmwareLayouts, ROOT } from '../scripts/device';
import { PageError, withoutEsmEnv } from '../scripts/page';
import { host, tlsHost } from '../src/lib/endpoint';
import { layoutValues } from '../src/lib/layouts';
import { tidy, used, utf8 } from '../src/lib/phrases';
import {
  added,
  atVocaKey,
  fromStored,
  inUse,
  isVocaKey,
  moded,
  suffix,
  title,
  toOwn,
  toVocaKey,
  unused,
  VOCAKEY_LANGUAGES,
  type Profile,
} from '../src/lib/profiles';

describe('phrases, counted as the device counts them (core/phrases.c)', () => {
  test('tidied as a transcript is: control characters out, whitespace runs one space, the ends trimmed', () => {
    expect(tidy('  a \t\r\n b  ')).toBe('a b');
    expect(tidy('a  b')).toBe('a b');
    expect(tidy('a\x00\x07b\x1fc')).toBe('abc');
    expect(tidy('   ')).toBe('');
  });

  test('in bytes of UTF-8, a lone surrogate at the most it could be', () => {
    expect(utf8('abc')).toBe(3);
    expect(utf8('å')).toBe(2);
    expect(utf8('Привіт')).toBe(12);
    expect(utf8('😀')).toBe(4);
    expect(utf8('\ud800')).toBe(3);
  });

  test('one byte between each two, and nothing for an empty one', () => {
    expect(used([])).toBe(0);
    expect(used(['', '  ', ''])).toBe(0);
    expect(used(['ab'])).toBe(2);
    expect(used(['ab', '', 'cd'])).toBe(5);
    expect(used([' a ', 'b'])).toBe(3);
  });
});

describe('the certificate switch vouches for one https:// host', () => {
  test('host', () => {
    expect(host('https://api.example.com/v1/x')).toBe('api.example.com');
    expect(host('http://10.0.0.2:8000/v1')).toBe('10.0.0.2:8000');
    expect(host('nothing')).toBe('nothing');
  });

  test('tlsHost', () => {
    expect(tlsHost('https://a.b/c')).toBe('a.b');
    expect(tlsHost('http://a.b/c')).toBe('');
    expect(tlsHost('HTTPS://a.b/c')).toBe('');
    expect(tlsHost('')).toBe('');
  });
});

describe('what the page reads from the firmware', () => {
  test('the defaults and limits', () => {
    const d = device();
    // The firmware's default service is the VocaKey server; "Use my server" starts from OpenAI's
    expect(d.url).toBe('https://vocakey.dev/v1/audio/transcriptions');
    // An alias, not a model's own name: the VocaKey server's current model, which the server chooses
    expect(d.model).toBe('vocakey');
    expect(d.mine).toEqual({ url: 'https://api.openai.com/v1/audio/transcriptions', model: 'gpt-transcribe' });
    expect(d.phrasesMax).toBe(10);
    expect(d.phrasesBytes).toBe(4000);
    expect(d.max).toEqual({ ssid: 32, pass: 64, key: 255, url: 255, model: 63, lang: 15, name: 24 });
    expect(d.profiles).toBe(4);
    expect(d.profileColors).toEqual(['#34D399', '#7CACF8', '#FDD663', '#F6B5EA']);
  });

  test('the page offers every layout the firmware has, and no other', () => {
    expect(layoutValues().sort()).toEqual([...firmwareLayouts()].sort());
  });
});

describe("Svelte's development code switched off at build time (scripts/page.ts)", () => {
  test('esm-env imports become constants, aliases kept, nothing else touched', () => {
    const code = "import { DEV, BROWSER as B } from 'esm-env';\nimport x from 'y';\nif (DEV) x(B);";
    expect(withoutEsmEnv(code, 'a.js')).toBe("const DEV = false; const B = true;\nimport x from 'y';\nif (DEV) x(B);");
    expect(withoutEsmEnv("import x from 'y';", 'b.js')).toBe("import x from 'y';");
  });

  test('any other use of esm-env stops the build', () => {
    for (const code of [
      "import env from 'esm-env';",
      "import * as env from 'esm-env';",
      "export { DEV } from 'esm-env';",
      "export * from 'esm-env';",
      "const m = import('esm-env');",
      "import { FOO } from 'esm-env';",
    ])
      expect(() => withoutEsmEnv(code, 'c.js')).toThrow(PageError);
  });
});

describe('transcription profiles (lib/profiles.ts)', () => {
  // The firmware's default service, which is the VocaKey server, and the one Use my server starts from
  const D = { url: 'https://default/v1', model: 'm-default' };
  const MINE = { url: 'https://mine/v1', model: 'm-mine' };

  test('the form fields of profile 0 are named as before profiles, the others after their index', () => {
    expect([0, 1, 2, 3].map(suffix)).toEqual(['', '1', '2', '3']);
  });

  test('from what the device sends: profile 0 always set up, its empty endpoint and model the defaults', () => {
    const p = fromStored(
      [
        { name: '', url: '', model: '', lang: '', key: 'sk-0', insecure: 0, has_key: 1 },
        { name: 'Groq', url: 'https://groq/v1', model: 'w3', lang: 'sv', key: 'gsk', insecure: 1, has_key: 1 },
        { name: 'ghost', url: '', model: 'x', lang: '', key: 'k', insecure: 1, has_key: 1 },
      ],
      4,
      D,
      MINE,
    );
    expect(p).toEqual([
      // On the VocaKey server (the default endpoint): the key stored beside it is not the profile's to send there,
      // and is kept for Use my server
      {
        used: true,
        name: '',
        url: D.url,
        model: D.model,
        lang: '',
        key: '',
        insecure: false,
        vk: true,
        own: { url: MINE.url, model: MINE.model, key: 'sk-0', insecure: false },
      },
      { used: true, name: 'Groq', url: 'https://groq/v1', model: 'w3', lang: 'sv', key: 'gsk', insecure: true, vk: false },
      unused(),
      unused(),
    ]);
    // Garbled: still four, profile 0 the defaults
    expect(fromStored(undefined, 4, D, MINE)).toEqual([added(D), unused(), unused(), unused()]);
    expect(fromStored([{ url: 5 as any, key: null as any }], 4, D, MINE)[0]).toEqual(added(D));
  });

  test('the one in use is one that is set up, or the first', () => {
    const p = fromStored([{}, { url: 'https://a/v1' }], 4, D, MINE);
    expect(inUse(1, p)).toBe(1);
    for (const v of [2, 3, 4, -1, 1.5, '1', null, undefined]) expect(inUse(v, p)).toBe(0);
  });

  test('a profile is called by its name, else its server (the VocaKey server by that name), else its number', () => {
    expect(title({ ...added(D), name: '  Work ' }, 1, D)).toBe('Work');
    expect(title({ ...added(D), url: 'http://10.0.0.2:8000/v1' }, 1, D)).toBe('10.0.0.2:8000');
    expect(title({ ...added(D), url: '' }, 2, D)).toBe('Profile 3');
    expect(title(added(D), 0, D)).toBe('VocaKey server');
    expect(title({ ...added(D), name: '   ' }, 3, D)).toBe('VocaKey server');
    // Only the server's own endpoint, to the letter: anything else there goes by its host, as on the device
    expect(title({ name: '', url: D.url + '/' }, 0, D)).toBe('default');
  });
});

describe('Use VocaKey server / Use my server (lib/profiles.ts)', () => {
  const D = { url: 'https://vocakey.test/v1/audio/transcriptions', model: 'vk-model' };
  const MINE = { url: 'https://api.mine.test/v1/audio/transcriptions', model: 'mine-model' };
  const own = (over: Partial<Profile> = {}): Profile => ({
    used: true,
    name: 'Work',
    url: 'https://groq/v1',
    model: 'w3',
    lang: 'sv',
    key: 'gsk-1',
    insecure: true,
    vk: false,
    ...over,
  });

  test('the mode is the endpoint: the VocaKey server’s URL, to the letter, and nothing else', () => {
    expect(isVocaKey(D.url, D)).toBe(true);
    for (const url of [D.url + '/', D.url.replace('https', 'http'), D.url.toUpperCase(), MINE.url, ''])
      expect(isVocaKey(url, D)).toBe(false);
  });

  test('at the VocaKey server’s host, however the endpoint is spelled: as the firmware tells (vkserver_host())', () => {
    for (const url of [
      D.url,
      D.url + '/',
      'https://vocakey.test',
      'https://vocakey.test/v2/anything?model=x',
      'https://vocakey.test?x=1',
      'https://vocakey.test#top',
      'http://vocakey.test/v1/audio/transcriptions',
      'https://vocakey.test:443/v1/audio/transcriptions',
      'https://VocaKey.TEST/v1/audio/transcriptions',
      'HTTPS://VOCAKEY.TEST/V1',
      'https://vocakey.test./v1/audio/transcriptions',
      'https://user:pw@vocakey.test:443/',
      'vocakey.test/v1?next=https://example.com/',
    ])
      expect([url, atVocaKey(url, D)]).toEqual([url, true]);
    for (const url of [
      MINE.url,
      'http://192.168.1.50:8000/v1/audio/transcriptions',
      'https://vocakey.test.example.com/v1/audio/transcriptions',
      'https://example.com/vocakey.test/v1',
      'https://example.com/?to=https://vocakey.test/',
      'https://vocakey.test@example.com/',
      'https://api.vocakey.test/',
      'https://vocakey.tes/',
      'https://vocakey.tests/',
      'https://vocakey.test../',
      'https://',
      'https://:443/',
      '',
    ])
      expect([url, atVocaKey(url, D)]).toEqual([url, false]);
    // The firmware's own cases, with the firmware's own endpoint: every vkserver_host() check of its host test, so
    // that the page and the device cannot come to tell two hosts apart
    const real = device();
    const cases = [
      ...readFileSync(join(ROOT, 'test/host/test_vkserver.c'), 'utf8').matchAll(
        /CHECK\((!?)vkserver_host\("((?:[^"\\]|\\.)*)"\)\)/g,
      ),
    ];
    expect(cases.length).toBeGreaterThanOrEqual(30);
    for (const [, no, url] of cases) expect([url, atVocaKey(url, real)]).toEqual([url, no == '']);
    expect(atVocaKey(real.url, real)).toBe(true);
    expect(atVocaKey(real.mine.url, real)).toBe(false);
  });

  test('a new profile, and a device that was never given a service, are on the VocaKey server', () => {
    expect(added(D)).toEqual({ used: true, name: '', url: D.url, model: D.model, lang: '', key: '', insecure: false, vk: true });
    expect(fromStored([{}], 4, D, MINE)[0]).toEqual(added(D));
    expect(unused().vk).toBe(false);
  });

  test('filled from the device or a file: the endpoint says the mode', () => {
    const stored = { used: true, name: 'N', lang: 'de' };
    expect(moded({ ...stored, url: MINE.url, model: 'x', key: 'k', insecure: true }, D, MINE)).toEqual({
      ...stored,
      url: MINE.url,
      model: 'x',
      key: 'k',
      insecure: true,
      vk: false,
    });
    // On the VocaKey server a profile is what a save makes of it: the server's model, no key, its certificate checked
    expect(moded({ ...stored, url: D.url, model: D.model, key: '', insecure: false }, D, MINE)).toEqual({
      ...stored,
      url: D.url,
      model: D.model,
      key: '',
      insecure: false,
      vk: true,
    });
    const p = fromStored(
      [
        { url: D.url, model: D.model, lang: 'fr' },
        { url: MINE.url, model: 'm', key: 'k', has_key: 1 },
      ],
      4,
      D,
      MINE,
    );
    expect(p.map((x) => x.vk)).toEqual([true, false, false, false]);
  });

  test('a key that came beside the VocaKey server’s endpoint is not lost: it is what Use my server starts with', () => {
    // As a save through Use my server left it (the address typed in), or a settings file, or older firmware: none of
    // it is sent to the VocaKey server, the model and the certificate switch are that server's own, and the key is
    // kept for the service Use my server starts from
    const stray = moded(
      { used: true, name: 'N', lang: 'de', url: D.url, model: 'gpt-transcribe', key: 'sk-stray', insecure: true },
      D,
      MINE,
    );
    expect(stray).toEqual({
      used: true,
      name: 'N',
      lang: 'de',
      url: D.url,
      model: D.model,
      key: '',
      insecure: false,
      vk: true,
      own: { url: MINE.url, model: MINE.model, key: 'sk-stray', insecure: false },
    });
    expect(toOwn(stray, MINE)).toEqual({
      used: true,
      name: 'N',
      lang: 'de',
      url: MINE.url,
      model: MINE.model,
      key: 'sk-stray',
      insecure: false,
      vk: false,
    });
    // A device from before the VocaKey server was the default: a key, and no endpoint or model stored
    const old = fromStored([{ name: '', url: '', model: '', lang: '', key: 'sk-old', insecure: 0, has_key: 1 }], 4, D, MINE)[0];
    expect(old.vk).toBe(true);
    expect(old.key).toBe('');
    expect(toOwn(old, MINE)).toMatchObject({ vk: false, url: MINE.url, model: MINE.model, key: 'sk-old', insecure: false });
    // Back to the VocaKey server and to my server again: still there
    expect(toOwn(toVocaKey(toOwn(old, MINE), D), MINE).key).toBe('sk-old');
    // Without a key there is nothing to keep
    expect('own' in moded({ used: true, name: '', lang: '', url: D.url, model: 'x', key: '', insecure: true }, D, MINE)).toBe(false);
  });

  test('Accept any certificate is never on for an endpoint at the VocaKey server’s host, in either mode', () => {
    const p = { used: true, name: '', lang: '', model: 'm', key: 'k', insecure: true };
    for (const url of ['https://VOCAKEY.TEST/v1/audio/transcriptions', 'https://vocakey.test:443/v1', D.url + '/']) {
      const m = moded({ ...p, url }, D, MINE);
      // Not the URL to the letter, so Use my server, with what it holds: but not the switch
      expect([url, m.vk, m.insecure, m.key]).toEqual([url, false, false, 'k']);
    }
    expect(moded({ ...p, url: D.url }, D, MINE).insecure).toBe(false);
    expect(moded({ ...p, url: 'https://vocakey.test.example.com/v1' }, D, MINE).insecure).toBe(true);
    expect(fromStored([{ url: 'https://VOCAKEY.TEST/v1', model: 'm', insecure: 1 }], 4, D, MINE)[0].insecure).toBe(false);
  });

  test('Use VocaKey server: the server’s endpoint and model, no key, its certificate checked; the name and language stay', () => {
    const p = toVocaKey(own(), D);
    expect(p).toEqual({
      used: true,
      name: 'Work',
      url: D.url,
      model: D.model,
      lang: 'sv',
      key: '',
      insecure: false,
      vk: true,
      own: { url: 'https://groq/v1', model: 'w3', key: 'gsk-1', insecure: true },
    });
    // Chosen again, nothing changes: what was kept is not replaced by the VocaKey server's own values
    expect(toVocaKey(p, D)).toBe(p);
  });

  test('Use my server, back and forth: nothing typed is lost', () => {
    const typed = own({ url: 'http://10.0.0.2:8000/v1', model: 'whisper-large', key: 'typed-key', insecure: false });
    const back = toOwn(toVocaKey(typed, D), MINE);
    expect(back).toEqual(typed);
    expect('own' in back).toBe(false);
    // The name and the language are the profile's in either mode: an edit made on the VocaKey server stays
    const renamed = { ...toVocaKey(typed, D), name: 'Home', lang: 'pt' };
    expect(toOwn(renamed, MINE)).toEqual({ ...typed, name: 'Home', lang: 'pt' });
    // And again, with what was edited in between
    const edited = { ...back, key: 'another-key' };
    expect(toOwn(toVocaKey(edited, D), MINE)).toEqual(edited);
    expect(toOwn(typed, MINE)).toBe(typed);
  });

  test('Use my server, the first time: the service it starts from, with no key', () => {
    expect(toOwn(added(D), MINE)).toEqual({
      used: true,
      name: '',
      url: MINE.url,
      model: MINE.model,
      lang: '',
      key: '',
      insecure: false,
      vk: false,
    });
    // A profile the device has on the VocaKey server: the model stored beside that endpoint does not come along
    const stored = fromStored([{ url: D.url, model: 'old', has_key: 0, insecure: 1, lang: 'en' }], 4, D, MINE)[0];
    expect(toOwn(stored, MINE)).toEqual({ ...stored, vk: false, url: MINE.url, model: MINE.model });
    expect(toOwn(stored, MINE).key).toBe('');
  });

  test('typing the VocaKey server’s endpoint into Use my server does not change the mode under the hand', () => {
    // The mode is set when the form is filled, and then by the two buttons only
    const p = { ...own(), url: D.url };
    expect(p.vk).toBe(false);
    // Loaded again, such a profile is on the VocaKey server
    expect(moded({ ...p }, D, MINE).vk).toBe(true);
  });

  test('the languages the VocaKey server takes a code for', () => {
    expect(VOCAKEY_LANGUAGES).toEqual(['en', 'fr', 'de', 'it', 'es', 'pt', 'el', 'nl', 'pl', 'zh', 'ja', 'ko', 'vi', 'ar']);
  });
});
