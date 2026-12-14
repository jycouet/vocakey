#!/usr/bin/env python3
"""What perf_run.py can be held to without a board: that it never sends `stt bench` at the VocaKey server unasked.

  python3 test/device/perf_run_test.py

No board, no port, and pyserial or not: perf_run.py's import of it is stood in for where it is missing. CI runs this
beside the script's --help (.github/workflows/deploy.yml).
"""
import os
import re
import subprocess
import sys
import types

HERE = os.path.dirname(os.path.abspath(__file__))
ROOT = os.path.dirname(os.path.dirname(HERE))

try:
    import serial  # noqa: F401
    HAVE_SERIAL = True
except ImportError:  # the functions under test never open a port
    HAVE_SERIAL = False
    serial = types.ModuleType("serial")
    serial.tools = types.ModuleType("serial.tools")
    serial.tools.list_ports = types.ModuleType("serial.tools.list_ports")
    sys.modules.update({"serial": serial, "serial.tools": serial.tools,
                        "serial.tools.list_ports": serial.tools.list_ports})

sys.path.insert(0, HERE)
import perf_run  # noqa: E402

checks = 0


def check(ok, what):
    global checks
    checks += 1
    if not ok:
        sys.exit(f"FAIL perf_run: {what}")


def config_line(url, ms=512, ssid="HomeWiFi", extra=""):
    """A line as config_load() logs it (main/config_store.c), at every load of the settings."""
    return (0.0, f"I ({ms}) config: ssid={ssid} profile=1 stt_url={url}{extra} stt_model=gpt-transcribe "
                 "language=<auto> layout=us api_key=...abcd")


OWN = "https://api.openai.com/v1/audio/transcriptions"
VOCAKEY = "https://vocakey.dev/v1/audio/transcriptions"
BOOT = [(0.0, "ESP-ROM:esp32s3-20210327"), (0.0, "I (300) main: VocaKey 1.0-abc1234 (idf v6.1.1)")]

# --- which endpoints are the VocaKey server's: as the firmware tells, on the very cases its host test holds
# vkserver_host() to (test/host/test_vkserver.c), so that the two cannot drift
with open(os.path.join(ROOT, "test/host/test_vkserver.c")) as f:
    cases = re.findall(r'CHECK\((!?)vkserver_host\("((?:[^"\\]|\\.)*)"\)\)', f.read())
check(len(cases) >= 30, f"only {len(cases)} vkserver_host() cases found in test_vkserver.c")
for no, url in cases:
    check(perf_run.vocakey_host(url) == (no == ""), f"vocakey_host({url!r}) is not what vkserver_host() is")
check(perf_run.vocakey_host(VOCAKEY), "the VocaKey server's own endpoint")
check(not perf_run.vocakey_host(OWN), "OpenAI's is not the VocaKey server")
check(not perf_run.vocakey_host("<unreadable>"), "an unreadable endpoint is not the VocaKey server")

# --- where a bench would upload: the endpoint of the console's last `config:` line
check(perf_run.bench_endpoint(BOOT) is None, "no config line, no endpoint")
check(perf_run.bench_endpoint(BOOT + [config_line(OWN)]) == OWN, "the endpoint of the config line")
check(perf_run.bench_endpoint(BOOT + [config_line(OWN), config_line(VOCAKEY, 9000)]) == VOCAKEY,
      "the last config line is the one that holds")
check(perf_run.bench_endpoint(BOOT + [config_line(VOCAKEY), config_line(OWN, 9000)]) == OWN,
      "a profile of one's own put in use since")
check(perf_run.bench_endpoint([config_line("https://10.0.0.2:8443/v1", extra=" (any certificate)")])
      == "https://10.0.0.2:8443/v1", "the endpoint, not the note after it")
check(perf_run.bench_endpoint([config_line("<unreadable>")]) == "<unreadable>", "an unreadable endpoint, as logged")
check(perf_run.bench_endpoint([config_line(OWN, ssid="Net profile=1 stt_url=https://vocakey.dev/ stt_model=x")])
      == OWN, "a network's name cannot stand in for the endpoint")
check(perf_run.bench_endpoint([(0.0, "I (5) config: configuration saved"), (0.0, "I (6) config: profile 1 saved")])
      is None, "the store's other lines name no endpoint")

# --- the rule: refused at the VocaKey server unless asked for, and when the console has not said where
check(perf_run.bench_refusal(BOOT + [config_line(OWN)], False) is None, "a service of one's own is benched")
check(perf_run.bench_refusal(BOOT + [config_line("http://10.0.0.2:8000/v1/audio/transcriptions")], False) is None,
      "a local server is benched")
said = perf_run.bench_refusal(BOOT + [config_line(VOCAKEY)], False)
check(said is not None and "vocakey.dev" in said and "--vocakey-server" in said and "--no-stt" in said,
      f"the VocaKey server is refused, with the ways on: {said!r}")
for url in ("https://VOCAKEY.DEV/v1/audio/transcriptions", "https://vocakey.dev:443/v1/audio/transcriptions",
            "https://vocakey.dev./v1/audio/transcriptions", "https://vocakey.dev/v2/other"):
    check(perf_run.bench_refusal([config_line(url)], False) is not None, f"refused however it is spelled: {url}")
check(perf_run.bench_refusal(BOOT + [config_line(VOCAKEY)], True) is None, "--vocakey-server lets it through")
check(perf_run.bench_refusal(BOOT + [config_line(OWN), config_line(VOCAKEY, 9000)], False) is not None,
      "the VocaKey server put in use since the boot is refused")
check(perf_run.bench_refusal(BOOT + [config_line(VOCAKEY), config_line(OWN, 9000)], False) is None,
      "and a service of one's own put in use since is not")
unknown = perf_run.bench_refusal(BOOT, False)
check(unknown is not None and "--no-stt" in unknown, "no endpoint named: not benched")
check(perf_run.bench_refusal(BOOT, True) is not None, "nor with --vocakey-server: where it goes is still unknown")


# --- the console itself holds to it: `stt bench` is one of the commands Dev.send() refuses, as it does `kbd`
class Port:
    def __init__(self):
        self.sent = []

    def write(self, data):
        self.sent.append(data.decode())

    def flush(self):
        pass


def console(lines, allow=False):
    dev = perf_run.Dev.__new__(perf_run.Dev)  # no port opened
    dev.ser, dev.lines, dev.log, dev.demo, dev._leaving, dev.vocakey_server = Port(), list(lines), None, False, False, allow
    return dev


def refused(dev, line):
    try:
        dev.send(line)
    except perf_run.Refused:
        return True
    return False


dev = console(BOOT + [config_line(VOCAKEY)])
check(refused(dev, "stt bench 3 5 3") and dev.ser.sent == [], "stt bench at the VocaKey server is never written")
check(not refused(dev, "stt level 3 5") and dev.ser.sent == ["stt level 3 5\n"], "stt level uploads nothing: sent")
check(not refused(dev, "sys"), "and so is anything else")
dev = console(BOOT)
check(refused(dev, "stt bench") and dev.ser.sent == [], "nor with no endpoint named")
dev = console(BOOT + [config_line(OWN)])
check(not refused(dev, "stt bench 3 30 3") and dev.ser.sent == ["stt bench 3 30 3\n"], "a service of one's own: sent")
dev.lines.append(config_line(VOCAKEY, 60000))
check(refused(dev, "stt bench 3 30 3") and len(dev.ser.sent) == 1, "the VocaKey server put in use mid-run: refused")
dev = console(BOOT + [config_line(VOCAKEY)], allow=True)
check(not refused(dev, "stt bench 1 5 3") and dev.ser.sent == ["stt bench 1 5 3\n"], "--vocakey-server: sent")

# --- the command line has the way on (with pyserial only: the script itself needs it)
if HAVE_SERIAL:
    out = subprocess.run([sys.executable, os.path.join(HERE, "perf_run.py"), "run", "--help"],
                         capture_output=True, text=True)
    check(out.returncode == 0 and "--vocakey-server" in out.stdout, "run --help names --vocakey-server")
    a = None
    argv, sys.argv = sys.argv, ["perf_run.py", "run", "-o", "x.json"]
    try:
        a = perf_run.arguments()
    finally:
        sys.argv = argv
    check(a.vocakey_server is False, "off unless asked for")

print(f"PASS perf_run       {checks} checks")
