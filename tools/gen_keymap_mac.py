#!/usr/bin/env python3
"""Generate a components/core/keymap_*.c table for a macOS host, from an
installed macOS keyboard layout.

The macOS counterpart of tools/gen_keymap.py. macOS ships its own layouts, and
their Option layers differ from the Windows/Linux AltGr layers that a KLC file
describes: on "Swedish - Pro", { [ ] } \\ | and the euro sign all sit on other
keys. So the table for a macOS host comes from macOS itself:
tools/mac_layout_probe.swift types every key, plain and with Shift, Option and
Shift+Option, through the layout's own data (UCKeyTranslate), and reports what
comes out. Nothing in the table is from anyone's memory. Runs on a Mac only.

    python3 tools/gen_keymap_mac.py com.apple.keylayout.Swedish-Pro \\
        --name se-mac --out components/core/keymap_semac.c

Selection is the same as for KLC tables: a direct key beats a dead-key
composition, then fewer modifiers win, then key order.

Two keys are left out: HID 0x35 (left of 1) and 0x64 (right of left Shift).
macOS swaps them for keyboards it has classified as ISO, and which way it
classified this device depends on what the user answered in the Keyboard Setup
Assistant. A character found only on those keys is a visible hole in the table
(KEYMAP_SKIPPED) rather than a coin toss.

Some layouts cannot do without them: Hungarian has 0 on the one and í on the
other. --keyboard-type then makes a table for one of the two classifications,
and the user picks the one their Mac made:

    for t in ansi iso; do
        python3 tools/gen_keymap_mac.py com.apple.keylayout.Hungarian \\
            --name hu-mac-$t --keyboard-type $t --out components/core/keymap_humac$t.c
    done

Such a table strikes the two keys only for what nothing else types, a dead-key
composition included. With the wrong table picked, they type each other's
characters (í comes out as 0). The number pad's 0 would be right on both, but a
terminal in application keypad mode (vim, less, a zsh prompt) takes it for an
escape sequence, so it is not used.
"""

import argparse
import os
import re
import subprocess
import sys

sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))
import gen_keymap  # noqa: E402  (shared selection rules and C emitter)

# USB HID usage -> macOS virtual keycode (HIToolbox Events.h kVK_*), by key
# name, for the main block. 0x32, the ISO key left of Return, is reported to
# macOS as the backslash position.
HID_TO_VK = {
    0x04: 0x00, 0x05: 0x0B, 0x06: 0x08, 0x07: 0x02, 0x08: 0x0E, 0x09: 0x03, 0x0A: 0x05,
    0x0B: 0x04, 0x0C: 0x22, 0x0D: 0x26, 0x0E: 0x28, 0x0F: 0x25, 0x10: 0x2E, 0x11: 0x2D,
    0x12: 0x1F, 0x13: 0x23, 0x14: 0x0C, 0x15: 0x0F, 0x16: 0x01, 0x17: 0x11, 0x18: 0x20,
    0x19: 0x09, 0x1A: 0x0D, 0x1B: 0x07, 0x1C: 0x10, 0x1D: 0x06,
    0x1E: 0x12, 0x1F: 0x13, 0x20: 0x14, 0x21: 0x15, 0x22: 0x17, 0x23: 0x16, 0x24: 0x1A,
    0x25: 0x1C, 0x26: 0x19, 0x27: 0x1D,
    0x2C: 0x31,  # space
    0x2D: 0x1B, 0x2E: 0x18, 0x2F: 0x21, 0x30: 0x1E, 0x31: 0x2A, 0x32: 0x2A,
    0x33: 0x29, 0x34: 0x27, 0x36: 0x2B, 0x37: 0x2F, 0x38: 0x2C,
}
# 0x31 (ANSI backslash) and 0x32 (ISO hash) are the same key to macOS; keep the
# ISO usage, which is what a European keyboard sends.
del HID_TO_VK[0x31]

# The two keys macOS swaps, by how it classified the keyboard, as IOHIDFamily
# does it (IOHIDKeyboard.cpp, handlerID(); Cosmo_USB2ADB.c has the ANSI ones).
SWAPPED = {
    "ansi": {0x35: 0x32, 0x64: 0x0A},
    "iso": {0x35: 0x0A, 0x64: 0x32},
}

# HID modifier (what the firmware sends) -> UCKeyTranslate modifier state.
# Right Alt reaches macOS as Option.
HID_MOD_TO_MAC = {0: 0, gen_keymap.MOD_S: 0x02, gen_keymap.MOD_G: 0x08,
                  gen_keymap.MOD_S | gen_keymap.MOD_G: 0x0A}


def probe(swift, layout_id, sequences):
    """sequences: list of [(hid_mod, usage), ...] -> list of (codepoints, dead)."""
    lines = [" ".join(f"{HID_MOD_TO_MAC[m]:x} {HID_TO_VK[u]:x}" for m, u in seq)
             for seq in sequences]
    res = subprocess.run(["swift", swift, layout_id], input="\n".join(lines) + "\n",
                         capture_output=True, text=True)
    if res.returncode != 0:
        sys.exit(res.stderr.strip())
    header = res.stderr.splitlines()[0].split("\t")
    out = []
    for line in res.stdout.splitlines():
        toks = line.split()
        dead = bool(toks) and toks[-1] == "DEAD"
        units = [int(t, 16) for t in toks if t != "DEAD"]
        out.append((utf16_to_cps(units), dead))
    return header, out


def utf16_to_cps(units):
    return [ord(c) for c in bytes(b for u in units for b in u.to_bytes(2, "little"))
            .decode("utf-16-le", errors="replace")]


def main():
    ap = argparse.ArgumentParser()
    ap.add_argument("layout", help="input source ID, e.g. com.apple.keylayout.Swedish-Pro")
    ap.add_argument("--name", required=True, help='settings token, e.g. "se-mac"')
    ap.add_argument("--symbol", help="C symbol (default keymap_<name without punctuation>)")
    ap.add_argument("--keyboard-type", choices=sorted(SWAPPED),
                    help="use HID 0x35 and 0x64 too, as macOS reads them on a keyboard it classified so")
    ap.add_argument("--out", help="output path (default stdout)")
    args = ap.parse_args()
    swapped = SWAPPED.get(args.keyboard_type, {})
    HID_TO_VK.update(swapped)

    swift = os.path.join(os.path.dirname(os.path.abspath(__file__)), "mac_layout_probe.swift")
    symbol = args.symbol or "keymap_" + re.sub(r"[^a-z0-9]", "", args.name)

    presses = [(m, u) for u in HID_TO_VK for m in gen_keymap.STATE_TO_MOD.values()]
    header, single = probe(swift, args.layout, [[p] for p in presses])

    # UCKeyTranslate can leave its dead-key state non-zero after a sequence
    # has fully resolved (dead ~ then Space types "~" and still reports a
    # pending state; so does a finished composition), so that flag proves
    # nothing. A plain press of the A position typed after each candidate
    # does: it must come out as whatever it types on its own (ф on a Cyrillic
    # layout), or the candidate left something pending that would eat the next
    # character.
    TAIL = (0, 0x04)
    _, (tail_alone,) = probe(swift, args.layout, [[TAIL]])
    if len(tail_alone[0]) != 1 or tail_alone[1]:
        sys.exit("error: the A position does not type one plain character on this layout")
    tail_cp = tail_alone[0][0]
    _, tailed = probe(swift, args.layout, [[p, TAIL] for p in presses])

    direct, dead_pos, order = {}, [], 0
    for (m, u), (cps, dead), (tcps, _) in zip(presses, single, tailed):
        order += 1
        if not cps and dead:
            dead_pos.append((m, u, order))
        elif len(cps) == 1 and tcps == [cps[0], tail_cp]:
            direct.setdefault(cps[0], []).append((m, u, order))

    # Every dead key against every press: what macOS composes.
    combos = [[(dm, du), p, TAIL] for dm, du, _ in dead_pos for p in presses]
    _, composed = probe(swift, args.layout, combos) if combos else (None, [])
    comp = {}
    for i, (seq, (cps, _)) in enumerate(zip(combos, composed)):
        if len(cps) != 2 or cps[1] != tail_cp:
            continue  # unresolved
        (dm, du), (bm, bu), _ = seq
        on_swapped = du in swapped or bu in swapped
        if any(on_swapped or u not in swapped for _, u, _ in direct.get(cps[0], [])):
            continue  # a direct key already types it, and as safely
        seq = [(dm, du), (bm, bu)]
        rank = (on_swapped, gen_keymap.MOD_RANK[dm] + gen_keymap.MOD_RANK[bm], i)
        if cps[0] not in comp or rank < comp[cps[0]][0]:
            comp[cps[0]] = (rank, seq)

    entries = {}
    for cp, cands in direct.items():
        if cp < 0x20 or cp == 0x7F or cp == 0xA0:  # controls; textnorm owns nbsp
            continue
        m, u, _ = gen_keymap.cheapest([c for c in cands if c[1] not in swapped] or cands)
        entries[cp] = ([(m, u)], "")
    for cp, (_, seq) in comp.items():
        if cp < 0x20 or cp == 0x7F:
            continue
        entries[cp] = (seq, "dead key + base")

    caveat = ["For a macOS host with this input source selected. Right Alt reaches",
              "macOS as Option."]
    if swapped:
        kind, other = args.keyboard_type.upper(), "ISO" if args.keyboard_type == "ansi" else "ANSI"
        caveat[1] += " Only for a Mac that has classified this keyboard"
        caveat += [f"as {kind}: on one that says {other}, the two keys macOS swaps (HID 0x35 and",
                   "0x64) type each other's characters. They are used only for what",
                   "nothing else types."]
    else:
        caveat[1] += " The two keys whose meaning macOS swaps on ISO"
        caveat += ["keyboards (HID 0x35 and 0x64) are never used."]

    name, osver = header[0], header[1] if len(header) > 1 else "?"
    system = f"macOS, {args.keyboard_type.upper()}" if swapped else "macOS"
    meta = {"name": f"{name} ({system})", "locale": args.layout.rsplit(".", 1)[-1]}
    code = gen_keymap.emit(
        meta, entries, args.name, symbol,
        generator="tools/gen_keymap_mac.py",
        provenance=[f"Source: the {name} layout ({args.layout}) as installed on",
                    f"{osver}, read through UCKeyTranslate by tools/mac_layout_probe.swift."],
        caveat=caveat)
    print(f"  {args.name}: {len(entries) + 2} entries", file=sys.stderr)
    if args.out:
        open(args.out, "w").write(code)
    else:
        sys.stdout.write(code)


if __name__ == "__main__":
    main()
