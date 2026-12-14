<script lang="ts">
  // Transcription: the profiles (lib/profiles.ts), each a service the device can send recordings to, one of them in
  // use. A tab for each slot, in the colour and with the number the device's screens give it; under the tabs, the
  // fields of the one chosen. Every profile's fields stay in the form, the hidden ones too, so that a save carries
  // them all; a slot with no profile sends only its empty endpoint (url1=, ...), which deletes a stored one.
  //
  // The profile in use is the device's to say as much as the page's: it switches profiles from its own Settings. So
  // the page sends `prof` only once it was changed here (Use this profile), as it does "without asking": a page
  // opened before a switch on the device does not switch it back with a save about something else.
  //
  // Until the device's profiles have arrived the empty slots send nothing, and cannot be filled: a save after a
  // failed or garbled load would otherwise delete the stored ones. A form without a slot's endpoint keeps that slot.
  //
  // At the top of each profile, where its recordings go: "Use VocaKey server" (the free service at vocakey.dev, the
  // firmware's default, and what a new profile starts on) or "Use my server". On the VocaKey server only the name and
  // the language show. The endpoint and the model go as hidden fields, in the places their fields have, and the key
  // as one to delete (clearkey, with every save): no key of the profile's is ever kept for that server, or sent to
  // it. Nothing more is stored for the choice: the profile's endpoint says it (lib/profiles.ts).
  import { flushSync } from 'svelte';
  import { DEVICE } from '../lib/device';
  import { tlsHost } from '../lib/endpoint';
  import {
    added,
    atVocaKey,
    suffix,
    title,
    toOwn,
    toVocaKey,
    unused,
    VOCAKEY_LANGUAGES,
    type Profile,
  } from '../lib/profiles';

  let {
    profiles = $bindable(),
    tab = $bindable(),
    prof = $bindable(),
    profChanged = $bindable(),
    loaded,
    hasKey,
  }: {
    profiles: Profile[];
    /** the profile shown */
    tab: number;
    /** the profile in use, as a save will leave it */
    prof: number;
    /** whether it was changed here: only then is it sent */
    profChanged: boolean;
    /** the device's profiles have arrived */
    loaded: boolean;
    /** which stored profiles have a key: emptying one then asks the device to delete it */
    hasKey: boolean[];
  } = $props();

  const COLORS = DEVICE.profileColors;
  // "en, fr, ... vi or ar": the codes the VocaKey server takes
  const LANGUAGES = `${VOCAKEY_LANGUAGES.slice(0, -1).join(', ')} or ${VOCAKEY_LANGUAGES[VOCAKEY_LANGUAGES.length - 1]}`;
  const many = $derived(profiles.filter((p) => p.used).length > 1);

  let showKey = $state(Array.from({ length: DEVICE.profiles }, () => false));
  // Added here (Add profile), after a Remove or into an empty slot: any key stored for it goes with the save
  // (clearkey), so the field has none to delete
  let fresh = $state(Array.from({ length: DEVICE.profiles }, () => false));
  let tabs: HTMLButtonElement[] = $state([]);
  // Each profile's two server buttons: [Use VocaKey server, Use my server]
  let servers: HTMLButtonElement[][] = $state(Array.from({ length: DEVICE.profiles }, () => []));
  let adds: HTMLButtonElement[] = $state([]);

  // The certificate switch vouches for one server: each profile's https:// host, as last seen. An endpoint on another
  // host, or no longer https://, turns that profile's switch off, so that a new service typed in never inherits it.
  // And it never vouches for the VocaKey server's host, which has no switch (App.svelte): an endpoint there turns it
  // off however it got there.
  let certHosts: string[] = Array.from({ length: DEVICE.profiles }, (_, k) => (k ? '' : tlsHost(DEVICE.url)));

  /** The form was filled from elsewhere (the device, a file): its endpoints are the ones the switches vouch for. */
  export function synced() {
    certHosts = profiles.map((p) => tlsHost(p.url));
    fresh = fresh.map(() => false);
  }

  /** Profile k was added on this page (Add profile) since the form was filled: it has no key yet. */
  export function isNew(k: number) {
    return fresh[k];
  }

  function endpointEdited(k: number) {
    const h = tlsHost(profiles[k].url);
    if (h != certHosts[k] || atVocaKey(profiles[k].url, DEVICE)) profiles[k].insecure = false;
    certHosts[k] = h;
  }

  // A reset puts back what "Use my server" starts from (DEVICE.mine). It is an edit like any other and takes Save to
  // keep. The button then hides, so if it had the focus, the focus goes to its field rather than off the page. That
  // service is checked like any other, so the endpoint's reset turns the certificate switch off too.
  function reset(e: MouseEvent, k: number, field: 'url' | 'model') {
    const input = document.getElementById(field + suffix(k)) as HTMLInputElement;
    if (document.activeElement == e.currentTarget) input.focus();
    if (field == 'url') {
      profiles[k].url = DEVICE.mine.url;
      profiles[k].insecure = false;
      endpointEdited(k);
    } else profiles[k].model = DEVICE.mine.model;
  }

  // "Use VocaKey server" or "Use my server" for profile k. Going back and forth loses nothing typed: what "Use my
  // server" held is kept while the VocaKey server is chosen (lib/profiles.ts), the certificate switch included. A
  // profile the device has on the VocaKey server with a key stored beside it gets that key back in its field, at the
  // service "Use my server" starts from: to keep with a save, or to clear.
  function server(k: number, vk: boolean) {
    if (profiles[k].vk == vk) return;
    profiles[k] = vk ? toVocaKey(profiles[k], DEVICE) : toOwn(profiles[k], DEVICE.mine);
    certHosts[k] = tlsHost(profiles[k].url);
    showKey[k] = false;
  }

  // The two buttons are radio buttons: an arrow key moves to the other and chooses it, and Tab stops at the chosen
  // one only.
  function serverKey(e: KeyboardEvent, k: number) {
    if (!['ArrowRight', 'ArrowDown', 'ArrowLeft', 'ArrowUp'].includes(e.key)) return;
    e.preventDefault();
    const vk = !profiles[k].vk;
    flushSync(() => server(k, vk));
    servers[k][vk ? 0 : 1].focus();
  }

  // The tabs, as tabs go: the arrows, Home and End move along them, and the one chosen is the one Tab stops at.
  function tabKey(e: KeyboardEvent, k: number) {
    const n = profiles.length;
    const to =
      e.key == 'ArrowRight' ? (k + 1) % n : e.key == 'ArrowLeft' ? (k + n - 1) % n : e.key == 'Home' ? 0 : e.key == 'End' ? n - 1 : -1;
    if (to < 0) return;
    e.preventDefault();
    flushSync(() => (tab = to));
    tabs[to].focus();
  }

  // A new profile starts on the VocaKey server, as a new device does. The focus goes to that choice, the first thing
  // in it.
  function add(k: number) {
    flushSync(() => {
      profiles[k] = added(DEVICE);
      certHosts[k] = tlsHost(DEVICE.url);
      fresh[k] = true;
    });
    servers[k][0].focus();
  }

  // Taken out of the form, so a save deletes it on the device (its key with it). The one in use cannot be: another
  // must be put in use first.
  function remove(k: number) {
    flushSync(() => {
      profiles[k] = unused();
      showKey[k] = false;
    });
    adds[k].focus();
  }

  function use(k: number) {
    flushSync(() => {
      prof = k;
      profChanged = true;
    });
    tabs[k].focus();
  }
</script>

<h2>
  <i class="d" aria-hidden="true" style="background:#34D399"
    ><svg viewBox="0 0 24 24"
      ><rect x="9" y="3" width="6" height="11" rx="3" /><path d="M5.5 11a6.5 6.5 0 0 0 13 0M12 17.5V21" /></svg
    ></i
  >Transcription
</h2>
<p class="h">Up to four services. Switch between them here, or on the device in Settings, then Transcription.</p>
<div class="pt" role="tablist" aria-label="Profiles">
  {#each profiles as p, k}
    <button
      type="button"
      role="tab"
      id="pt{k}"
      class={tab == k ? 'on' : ''}
      style:--c={COLORS[k]}
      aria-selected={tab == k}
      aria-controls="pp{k}"
      tabindex={tab == k ? 0 : -1}
      bind:this={tabs[k]}
      onclick={() => (tab = k)}
      onkeydown={(e) => tabKey(e, k)}
      ><i class={p.used ? 'pd' : 'pd e'} aria-hidden="true">{k + 1}</i><span class="pl"
        ><span class="sr">Profile {k + 1}: </span>{p.used ? title(p, k, DEVICE) : 'Add'}</span
      ><span class="pu">{many && prof == k ? 'In use' : ''}</span></button
    >
  {/each}
</div>
<!-- The chosen profile's fields, in a frame that its tab joins (app.css, .pf) -->
<div class="pf{tab == 0 ? ' l' : ''}{tab == profiles.length - 1 ? ' r' : ''}">
  {#each profiles as p, k}
    {@const s = suffix(k)}
    <div id="pp{k}" role="tabpanel" aria-labelledby="pt{k}" data-k={k} hidden={tab != k}>
      {#if p.used}
        <!-- Where its recordings go: two buttons side by side, one of them chosen, as radio buttons are. -->
        <div class="sg" id="sg{s}" role="radiogroup" aria-label="Server for profile {k + 1}">
          <button
            type="button"
            role="radio"
            id="vk{s}"
            class={p.vk ? 'on' : ''}
            aria-checked={p.vk}
            tabindex={p.vk ? 0 : -1}
            bind:this={servers[k][0]}
            onclick={() => server(k, true)}
            onkeydown={(e) => serverKey(e, k)}>Use VocaKey server</button
          >
          <button
            type="button"
            role="radio"
            id="my{s}"
            class={p.vk ? '' : 'on'}
            aria-checked={!p.vk}
            tabindex={p.vk ? -1 : 0}
            bind:this={servers[k][1]}
            onclick={() => server(k, false)}
            onkeydown={(e) => serverKey(e, k)}>Use my server</button
          >
        </div>
        {#if p.vk}
          <p class="h" id="vh{s}">
            A free service, offered as is: it may be slow or unavailable at times. Recordings and transcripts are not
            kept. For dependable use, switch to your own account (Use my server).
          </p>
          <!-- The stored key is not sent to the VocaKey server, and not kept for it: the save deletes it. -->
          {#if hasKey[k] && !fresh[k]}
            <p class="h" id="vd{s}">Saving deletes the API key stored for this profile.</p>
          {/if}
        {/if}
        <!-- The name, the endpoint, the model, the language and the key, one under the other; on the VocaKey server
             the name and the language, the others hidden fields in their places. The endpoint's pattern is the
             device's own rule: printable ASCII, no '@'. -->
        <div class="f">
          <input
            id="pname{s}"
            name="pname{s}"
            maxlength={DEVICE.max.name}
            placeholder="Profile {k + 1}"
            autocomplete="off"
            spellcheck="false"
            bind:value={profiles[k].name}
          />
          <label for="pname{s}">Name</label>
        </div>
        <p class="h">Optional: what this page and the device call it.</p>
        {#if p.vk}
          <input type="hidden" name="url{s}" value={DEVICE.url} />
          <input type="hidden" name="model{s}" value={DEVICE.model} />
        {:else}
          <div class={p.url == DEVICE.mine.url ? 'f' : 'f ch'}>
            <input
              id="url{s}"
              name="url{s}"
              type="url"
              maxlength={DEVICE.max.url}
              required
              placeholder=" "
              pattern="https?://[!-?A-~]+"
              title="An http:// or https:// address"
              autocapitalize="off"
              autocorrect="off"
              spellcheck="false"
              bind:value={profiles[k].url}
              oninput={() => endpointEdited(k)}
            />
            <label for="url{s}">OpenAI-compatible transcription endpoint</label>
            <button
              type="button"
              class="rb"
              id="ru{s}"
              aria-label="Reset the endpoint to the default"
              title="Reset to {DEVICE.mine.url}"
              onclick={(e) => reset(e, k, 'url')}
              ><svg viewBox="0 0 24 24"><path d="M4.5 12a7.5 7.5 0 1 0 2.2-5.3L4.5 9M4.5 4.5V9H9" /></svg></button
            >
          </div>
          <p class="h">A <code>/v1/audio/transcriptions</code> URL.</p>
          <div class={p.model == DEVICE.mine.model ? 'f' : 'f ch'}>
            <input
              id="model{s}"
              name="model{s}"
              maxlength={DEVICE.max.model}
              required
              placeholder=" "
              autocapitalize="off"
              autocorrect="off"
              spellcheck="false"
              bind:value={profiles[k].model}
            />
            <label for="model{s}">Model</label>
            <button
              type="button"
              class="rb"
              id="rm{s}"
              aria-label="Reset the model to the default"
              title="Reset to {DEVICE.mine.model}"
              onclick={(e) => reset(e, k, 'model')}
              ><svg viewBox="0 0 24 24"><path d="M4.5 12a7.5 7.5 0 1 0 2.2-5.3L4.5 9M4.5 4.5V9H9" /></svg></button
            >
          </div>
        {/if}
        <div class="f">
          <input
            id="lang{s}"
            name="lang{s}"
            maxlength={DEVICE.max.lang}
            placeholder="Detected from speech"
            autocapitalize="off"
            autocorrect="off"
            spellcheck="false"
            bind:value={profiles[k].lang}
          />
          <label for="lang{s}">Language</label>
        </div>
        <p class="h" id="lh{s}">
          {p.vk
            ? `Optional: ${LANGUAGES}. With another, or none, the language is detected from speech.`
            : 'Optional: a code such as en or pt.'}
        </p>
        <!-- The device sends the stored key with the other settings, and it is filled in: Show shows it. Saved as it
             is, it stays; changed, it is replaced; emptied, a save asks the device to delete it (clearkey), and the
             note under the field says which of these Save will do. On the VocaKey server there is none, and every
             save says so. -->
        {#if p.vk}
          <input type="hidden" name="clearkey{s}" value="1" />
          <input type="hidden" name="key{s}" value="" />
        {:else}
          <div class="f w">
            <input
              id="key{s}"
              name="key{s}"
              type={showKey[k] ? 'text' : 'password'}
              maxlength={DEVICE.max.key}
              placeholder="sk-…"
              autocomplete="off"
              autocapitalize="off"
              autocorrect="off"
              spellcheck="false"
              bind:value={profiles[k].key}
            />
            <label for="key{s}">API key</label>
            <button
              type="button"
              class="t"
              id="tk{s}"
              aria-label="Show API key"
              aria-pressed={showKey[k]}
              onclick={() => (showKey[k] = !showKey[k])}>{showKey[k] ? 'Hide' : 'Show'}</button
            >
          </div>
          <p class="h" id="kh{s}">
            {hasKey[k] && !fresh[k]
              ? p.key.trim()
                ? 'Clear the field to delete the stored key.'
                : 'Saving deletes the stored key.'
              : 'Not needed by most local servers.'}
          </p>
        {/if}
        <!-- Which one the device uses: said only once there is a choice. -->
        {#if prof == k}
          {#if many}<p class="h pq" id="pq{k}">
              {profChanged ? 'In use from the next save.' : 'In use on the device.'}{k
                ? ' To remove it, put another profile in use first.'
                : ''}
            </p>{/if}
        {:else}
            <div class="pb">
              <button type="button" class="b q" id="puse{k}" onclick={() => use(k)}>Use this profile</button>
              {#if k}<button type="button" class="b q" id="prm{k}" onclick={() => remove(k)}>Remove profile</button>{/if}
            </div>
        {/if}
      {:else}
        <input type="hidden" name="url{s}" value="" disabled={!loaded} />
        <p class="h">
          Profile {k + 1} is not set up. Add another service, or the same one with another model, language or key.
        </p>
        <button type="button" class="b q" id="padd{k}" disabled={!loaded} bind:this={adds[k]} onclick={() => add(k)}
          >Add profile</button
        >
      {/if}
    </div>
  {/each}
</div>
<input type="hidden" name="prof" value={prof} disabled={!profChanged} />
