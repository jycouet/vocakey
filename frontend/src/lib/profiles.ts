// Transcription profiles: up to CONFIG_PROFILES services (main/config_store.h), each a whole Transcription section,
// one of them in use. Numbered 1 to 4 on the page and the device, 0 to 3 here and in what the page and the device say
// to each other. Profile 0 always exists; another exists while it has an endpoint.
//
// Each profile is either on the VocaKey server ("Use VocaKey server": the free service at vocakey.dev, which is the
// firmware's default endpoint, so a device that was never given one is on it) or on a service of the person's own
// ("Use my server"). Nothing is stored for the choice: a VocaKey profile is one whose endpoint is the VocaKey
// server's. Such a profile has no key of its own (a profile's is never sent there) and its certificate is always
// checked.
//
// The firmware holds to both by the endpoint's host, however the rest of it is spelled (vkserver_host() in
// components/core/vkserver.c), so also for an endpoint at that host typed into "Use my server". The page tells
// such an endpoint the same way (atVocaKey()), and has no certificate switch for it.
//
// Pure, so that the unit tests hold it: the firmware's defaults come in as an argument, not from DEVICE.
import { host } from './endpoint';

/** What the screens and the tabs call a profile on the VocaKey server that has no name (VKSERVER_NAME in
 *  components/core/include/core/vkserver.h). */
export const VOCAKEY_NAME = 'VocaKey server';

/** The languages the VocaKey server takes a code for; with any other, or none, it detects the language. */
export const VOCAKEY_LANGUAGES = ['en', 'fr', 'de', 'it', 'es', 'pt', 'el', 'nl', 'pl', 'zh', 'ja', 'ko', 'vi', 'ar'];

/** The fields "Use my server" shows and "Use VocaKey server" hides. */
export interface Own {
  url: string;
  model: string;
  key: string;
  insecure: boolean;
}

/** One profile, as the form holds it: what a save sends for it. */
export interface Profile extends Own {
  /** set up: profile 0 always; another while the page has it */
  used: boolean;
  name: string;
  lang: string;
  /** "Use VocaKey server" is chosen. Set from the endpoint whenever the form is filled (the device's settings, a file,
   *  Add profile), and after that only by the two buttons: an endpoint being typed does not change it under the
   *  hand that types. */
  vk: boolean;
  /** What "Use my server" held when "Use VocaKey server" was chosen on this page, for "Use my server" to put back.
   *  And for a profile that came with a key beside the VocaKey server's endpoint, that key, with the service "Use my
   *  server" starts from (moded()). */
  own?: Own;
}

/** What /config and /unlock send of each profile (send_config() in main/provisioning.c). */
export interface StoredProfile {
  name?: string;
  url?: string;
  model?: string;
  lang?: string;
  key?: string;
  insecure?: number;
  has_key?: number;
}

/** An endpoint and its model: the ones a device with nothing stored uses, which are the VocaKey server's; or the
 *  ones "Use my server" starts from. */
export interface Defaults {
  url: string;
  model: string;
}

/** Whether an endpoint is the VocaKey server's: `d.url`, to the letter (vkserver_is() in the firmware). */
export const isVocaKey = (url: string, d: Defaults) => url == d.url;

/** The host an endpoint names, as the firmware reads it (vkserver_host() in components/core/vkserver.c): what
 *  follows the scheme, if there is one, up to the path, the query or the fragment; of that, what follows any "user@"
 *  and comes before any ":port"; without the one dot that may end it, and in lower case (ASCII's, as the firmware's
 *  is). */
function hostName(url: string): string {
  const authority = url.replace(/^[A-Za-z0-9+.-]*:\/\//, '').split(/[/?#]/)[0];
  const name = authority.slice(authority.lastIndexOf('@') + 1).split(':')[0];
  return (name.endsWith('.') ? name.slice(0, -1) : name).replace(/[A-Z]/g, (c) => c.toLowerCase());
}

/** Whether an endpoint is at the VocaKey server's host, whatever its scheme, port and path and however the host is
 *  spelled. Wider than isVocaKey(): the firmware sends no key of the profile's to that host and always checks its
 *  certificate, so the page offers no "Accept any certificate" for such an endpoint, in either mode. */
export function atVocaKey(url: string, d: Defaults): boolean {
  const name = hostName(url);
  return name != '' && name == hostName(d.url);
}

/** A profile filled from elsewhere (the device, a file), in the mode its endpoint says. On the VocaKey server it is
 *  what a save will make it: the server's model, no key, its certificate checked. A key that came with it is not
 *  lost, though it is never sent there: it is what "Use my server" starts with, at the service that starts from
 *  (`start`), where a key stored beside no endpoint of its own was most likely for. On any other endpoint at that
 *  server's host, the certificate is checked as well. */
export function moded(p: Omit<Profile, 'vk' | 'own'>, d: Defaults, start: Defaults): Profile {
  if (!isVocaKey(p.url, d)) return { ...p, vk: false, insecure: p.insecure && !atVocaKey(p.url, d) };
  const vk: Profile = { ...p, vk: true, model: d.model, key: '', insecure: false };
  return p.key ? { ...vk, own: { url: start.url, model: start.model, key: p.key, insecure: false } } : vk;
}

/** "Use VocaKey server": the server's endpoint and model, no key, its certificate checked. What "Use my server" held
 *  is kept, to come back to. */
export function toVocaKey(p: Profile, d: Defaults): Profile {
  if (p.vk) return p;
  const own: Own = { url: p.url, model: p.model, key: p.key, insecure: p.insecure };
  return { ...p, vk: true, url: d.url, model: d.model, key: '', insecure: false, own };
}

/** "Use my server": what it held before "Use VocaKey server" was chosen on this page, or, the first time, the
 *  service it starts from (`start`): with the key the profile came with (moded()), or none. */
export function toOwn(p: Profile, start: Defaults): Profile {
  if (!p.vk) return p;
  const { own, ...rest } = p;
  return { ...rest, vk: false, ...(own ?? { url: start.url, model: start.model, key: '', insecure: false }) };
}

/** What a profile's form fields are called after: nothing for profile 0 (url, key, ...), its index for the others
 *  (url1, key1, ...). */
export const suffix = (k: number) => (k ? String(k) : '');

/** A slot with no profile in it. */
export const unused = (): Profile => ({
  used: false,
  name: '',
  url: '',
  model: '',
  lang: '',
  key: '',
  insecure: false,
  vk: false,
});

/** A new profile, as a device with nothing stored starts: on the VocaKey server, with no name or language. */
export const added = (d: Defaults): Profile => ({
  used: true,
  name: '',
  url: d.url,
  model: d.model,
  lang: '',
  key: '',
  insecure: false,
  vk: true,
});

const text = (v: unknown) => (typeof v == 'string' ? v : '');

/** The profiles as the device has them, `count` of them, each in the mode its endpoint says (moded()). Profile 0's
 *  empty endpoint and model are the defaults they stand for, as they always were; another profile without an
 *  endpoint is not set up. */
export function fromStored(list: StoredProfile[] | undefined, count: number, d: Defaults, start: Defaults): Profile[] {
  return Array.from({ length: count }, (_, k) => {
    const s = (Array.isArray(list) && list[k]) || {};
    const url = text(s.url);
    if (k > 0 && !url) return unused();
    return moded(
      {
        used: true,
        name: text(s.name),
        url: url || d.url,
        model: text(s.model) || d.model,
        lang: text(s.lang),
        key: text(s.key),
        insecure: !!s.insecure,
      },
      d,
      start,
    );
  });
}

/** Whether a save of the profiles as fromStored() made them, with nothing changed on the page, changes what the device
 *  has stored all the same: it drops what the page never keeps beside the VocaKey server (moded()), a key there (the
 *  page says so: "Saving deletes the API key stored for this profile."), another model there, or "Accept any
 *  certificate" at that server's host. */
export function tidies(list: StoredProfile[] | undefined, profiles: Profile[], d: Defaults): boolean {
  return profiles.some((p, k) => {
    const s = (Array.isArray(list) && list[k]) || {};
    const model = text(s.model);
    return (
      p.used &&
      ((p.vk && (!!s.has_key || text(s.key) != '' || (model != '' && model != d.model))) || (!!s.insecure && !p.insecure))
    );
  });
}

/** The profile in use as the device takes it: the one named, if it is set up; else profile 0. */
export function inUse(prof: unknown, profiles: Profile[]): number {
  return typeof prof == 'number' && Number.isInteger(prof) && prof >= 0 && prof < profiles.length && profiles[prof].used
    ? prof
    : 0;
}

/** What a profile is called: its name; else "VocaKey server" on that server, or its endpoint's host on any other;
 *  else its number. As the device's screens call it (sttprof_title() in components/core/sttprof.c). */
export function title(p: Pick<Profile, 'name' | 'url'>, k: number, d: Defaults): string {
  return p.name.trim() || (isVocaKey(p.url, d) ? VOCAKEY_NAME : host(p.url)) || `Profile ${k + 1}`;
}
