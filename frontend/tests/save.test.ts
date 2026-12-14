import { describe, expect, test } from 'bun:test';
import { fromStored, tidies, type StoredProfile } from '../src/lib/profiles';
import { body, compared, saveState, type Field, type Rules } from '../src/lib/save';

/** A field as the form has it. */
const f = (id: string, value = '', o: Partial<Field> = {}): Field => ({
  id,
  name: id,
  value,
  type: 'text',
  disabled: false,
  ...o,
});
const box = (id: string, checked: boolean, o: Partial<Field> = {}) => f(id, '1', { type: 'checkbox', checked, ...o });
/** A switch without a name: sent by the page's own rule, never as a field. */
const sw = (id: string, checked: boolean) => f(id, 'on', { name: '', type: 'checkbox', checked });

const NONE: Rules = { clearKey: () => false, clearPass: false, unasked: false, saver: false };

describe('what a save sends (lib/save.ts)', () => {
  test('the named fields, in the form’s order, as a form encodes them; nothing without a name, nothing disabled', () => {
    const form = [
      f('ssid', 'Café & co'),
      f('pass', 'a b+c'),
      f('sb', '', { name: '', type: 'submit' }),
      f('ph0', 'x', { disabled: true }),
      f('layout', 'se-mac', { type: 'select-one' }),
    ];
    expect(body(form, NONE)).toEqual(['ssid=Caf%C3%A9%20%26%20co', 'pass=a%20b%2Bc', 'layout=se-mac']);
  });

  test('a checkbox with a name only when it is on, and then its value', () => {
    expect(body([box('insecure', true), box('insecure1', false)], NONE)).toEqual(['insecure=1']);
    // disabled (an endpoint that is not https://), it goes even less
    expect(body([box('insecure', true, { disabled: true })], NONE)).toEqual([]);
  });

  test('a key is trimmed; emptied, clearkey goes before it when the rule says so, numbered as its profile', () => {
    expect(body([f('key', '  sk-1\n')], NONE)).toEqual(['key=sk-1']);
    const asked: number[] = [];
    const rules = { ...NONE, clearKey: (k: number) => (asked.push(k), k == 1) };
    expect(body([f('key', ' '), f('key1', ''), f('key2', '')], rules)).toEqual([
      'key=',
      'clearkey1=1',
      'key1=',
      'key2=',
    ]);
    expect(asked).toEqual([0, 1, 2]);
    // A key field is known by its id: a hidden one (a profile on the VocaKey server) brings its own clearkey
    expect(body([f('', '1', { name: 'clearkey', type: 'hidden' }), f('', '', { name: 'key', type: 'hidden' })], rules)).toEqual([
      'clearkey=1',
      'key=',
    ]);
  });

  test('a password is not trimmed; emptied, clearpass goes before it when the rule says so', () => {
    expect(body([f('pass', ' pw ')], NONE)).toEqual(['pass=%20pw%20']);
    expect(body([f('pass', '')], NONE)).toEqual(['pass=']);
    expect(body([f('pass', '')], { ...NONE, clearPass: true })).toEqual(['clearpass=1', 'pass=']);
    expect(body([f('pass', 'pw')], { ...NONE, clearPass: true })).toEqual(['pass=pw']);
  });

  test('the two switches without a name go, as 1 or 0, only once they were changed', () => {
    const form = [f('orient', '4'), sw('una', true), sw('bsv', false)];
    expect(body(form, NONE)).toEqual(['orient=4']);
    expect(body(form, { ...NONE, unasked: true })).toEqual(['orient=4', 'unasked=1']);
    expect(body(form, { ...NONE, saver: true })).toEqual(['orient=4', 'saver=0']);
  });

  test('the profile in use goes only once it was changed (its hidden field enabled)', () => {
    expect(body([f('prof', '2', { type: 'hidden', disabled: true })], NONE)).toEqual([]);
    expect(body([f('prof', '2', { type: 'hidden' })], NONE)).toEqual(['prof=2']);
  });
});

describe('what is compared for "anything to save" (lib/save.ts)', () => {
  const form = (o: { una: boolean; bsv: boolean; prof: string; changed: boolean }) => [
    f('ssid', 'Net'),
    f('prof', o.prof, { type: 'hidden', disabled: !o.changed }),
    sw('una', o.una),
    sw('bsv', o.bsv),
  ];

  test('the body, but the switches sent only once changed count by their value, changed or not', () => {
    const loaded = compared(form({ una: false, bsv: false, prof: '0', changed: false }), NONE);
    expect(loaded).toBe('ssid=Net&prof=0&unasked=0&saver=0');
    // Switched and switched back: no change, though a save would now send them
    const back = form({ una: false, bsv: false, prof: '0', changed: true });
    const rules = { ...NONE, unasked: true, saver: true };
    expect(compared(back, rules)).toBe(loaded);
    expect(body(back, rules).join('&')).toBe('ssid=Net&prof=0&unasked=0&saver=0');
    expect(body(back, NONE).join('&')).toBe('ssid=Net&prof=0');
    // Each one switched: a change
    for (const o of [
      { una: true, bsv: false, prof: '0' },
      { una: false, bsv: true, prof: '0' },
      { una: false, bsv: false, prof: '1' },
    ])
      expect(compared(form({ ...o, changed: true }), rules)).not.toBe(loaded);
  });

  test('everything else as a save has it: an emptied key or password is a change, a key’s spaces are not', () => {
    const rules = { ...NONE, clearKey: () => true, clearPass: true };
    const loaded = compared([f('pass', 'pw'), f('key', 'sk-1')], rules);
    expect(compared([f('pass', 'pw'), f('key', ' sk-1 ')], rules)).toBe(loaded);
    expect(compared([f('pass', ''), f('key', 'sk-1')], rules)).not.toBe(loaded);
    expect(compared([f('pass', 'pw'), f('key', '')], rules)).not.toBe(loaded);
    expect(compared([f('pass', 'pw '), f('key', 'sk-1')], rules)).not.toBe(loaded);
  });
});

describe('what Save does (lib/save.ts)', () => {
  const o = { imported: false, rejoin: false, tidies: false };

  test('before the device’s settings have come it waits (and save() says why), whatever else', () => {
    expect(saveState(null, '', o)).toBe('wait');
    expect(saveState(null, 'a=1', { imported: true, rejoin: true, tidies: true })).toBe('wait');
  });

  test('nothing to save while the body is the one the page loaded; something as soon as it differs', () => {
    expect(saveState('a=1&b=2', 'a=1&b=2', o)).toBe('none');
    expect(saveState('a=1&b=2', 'a=1&b=3', o)).toBe('save');
    expect(saveState('', '', o)).toBe('none');
  });

  test('an imported file, a device with a network on its setup hotspot, and one with something the form drops, always have something to save', () => {
    expect(saveState('a=1', 'a=1', { ...o, imported: true })).toBe('save');
    expect(saveState('a=1', 'a=1', { ...o, rejoin: true })).toBe('save');
    expect(saveState('a=1', 'a=1', { ...o, tidies: true })).toBe('save');
  });
});

describe('a save as it is tidies what is stored beside the VocaKey server (tidies() in lib/profiles.ts)', () => {
  const VK = { url: 'https://vocakey.dev/v1/audio/transcriptions', model: 'vocakey' };
  const MINE = { url: 'https://api.openai.com/v1/audio/transcriptions', model: 'gpt-transcribe' };
  const none: StoredProfile = { name: '', url: '', model: '', lang: '', key: '', insecure: 0, has_key: 0 };
  const said = (...first: StoredProfile[]) => [...first.map((p) => ({ ...none, ...p })), none, none, none].slice(0, 4);
  const t = (list: StoredProfile[]) => tidies(list, fromStored(list, 4, VK, MINE), VK);

  test('nothing: a device that was never given a service, the VocaKey server as it keeps it, a service of one’s own', () => {
    expect(t(said({}))).toBe(false);
    expect(t(said({ url: VK.url, model: VK.model }))).toBe(false);
    expect(t(said({ url: VK.url }))).toBe(false); // its model empty: the default, the VocaKey server's
    expect(t(said({ url: MINE.url, model: 'whisper-1', key: 'sk-1', has_key: 1, insecure: 1 }))).toBe(false);
    expect(t(said({}, { url: 'https://stt.example.com/v1/audio/transcriptions', key: 'k', has_key: 1, insecure: 1 }))).toBe(
      false,
    );
  });

  test('a key beside the VocaKey server: deleted by a save, as the page says', () => {
    expect(t(said({ url: VK.url, model: VK.model, key: 'sk-left', has_key: 1 }))).toBe(true);
    expect(t(said({}, { url: VK.url, has_key: 1 }))).toBe(true);
    // ... but not one beside an endpoint that is only at that server's host: that is "Use my server", key and all
    expect(t(said({ url: 'https://VOCAKEY.dev/v1/audio/transcriptions', key: 'sk-1', has_key: 1 }))).toBe(false);
  });

  test('another model beside the VocaKey server, which a save makes the server’s own', () => {
    expect(t(said({ url: VK.url, model: 'whisper-1' }))).toBe(true);
  });

  test('"Accept any certificate" at the VocaKey server’s host, which the page never keeps (nor does the firmware send)', () => {
    expect(t(said({ url: VK.url, insecure: 1 }))).toBe(true);
    expect(t(said({ url: 'https://vocakey.dev:443/v1/audio/transcriptions', model: 'm', insecure: 1 }))).toBe(true);
  });

  test('a slot with no profile is nothing, whatever else it says', () => {
    expect(t(said({}, { key: 'k', has_key: 1, insecure: 1, model: 'x' }))).toBe(false);
  });
});
