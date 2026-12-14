"""The VocaKey server's key: the firmware and the server must carry the same one.

The firmware sends VKSERVER_KEY_B64 (components/core/include/core/vkserver.h) to the VocaKey server, which accepts
VOCAKEY_KEY_B64 (web/src/lib/server/stt/key.ts) unless VOCAKEY_KEYS says otherwise. Were they to differ, every
VocaKey device would be answered 401 "Update the firmware". Both are compared as written, in base64: the key is
never decoded here, so it is never printed either.
"""
import re
import sys
from pathlib import Path

ROOT = Path(__file__).resolve().parents[2]
FIRMWARE = ROOT / "components/core/include/core/vkserver.h"
SERVER = ROOT / "web/src/lib/server/stt/key.ts"


def find(path: Path, pattern: str) -> str | None:
    match = re.search(pattern, path.read_text(encoding="utf-8"), re.MULTILINE)
    return match.group(1) if match else None


def main() -> int:
    firmware = find(FIRMWARE, r'^#define VKSERVER_KEY_B64 "([A-Za-z0-9+/=]+)"')
    server = find(SERVER, r"^export const VOCAKEY_KEY_B64 = '([A-Za-z0-9+/=]+)';")
    if firmware is None or server is None:
        missing = [str(p.relative_to(ROOT)) for p, v in ((FIRMWARE, firmware), (SERVER, server)) if v is None]
        print(f"vkkey: the key's definition was not found in {', '.join(missing)}")
        return 1
    if firmware != server:
        print(f"vkkey: the firmware's key ({FIRMWARE.relative_to(ROOT)}) is not the server's ({SERVER.relative_to(ROOT)})")
        return 1
    print("vkkey: the firmware and the server carry the same VocaKey server key")
    return 0


if __name__ == "__main__":
    sys.exit(main())
