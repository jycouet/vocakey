# /// script
# requires-python = ">=3.11"
# dependencies = [
#     "transformers[torch,audio]>=5.27",
# ]
# ///
"""Cohere's own code on Cohere's own weights: what the site's speech engine is checked against.

The engine (web/src/lib/server/stt/) runs a community 4-bit ONNX export of Cohere Transcribe 2.0 Nano with a
front end written again in TypeScript. This runs the official checkpoint with transformers, as the model card's
quick start does (AutoProcessor, AutoModelForSpeechSeq2Seq, apply_transcription_request, generate, decode with
audio_chunk_index), on the CPU, so that the two can be compared clip by clip (web/scripts/stt-compare.ts).

    uv run web/scripts/stt-reference/reference.py transcribe --out ref.json [--language en] [--mode clean] a.wav b.wav
    uv run web/scripts/stt-reference/reference.py fixtures web/tests/stt/fixtures

`transcribe` writes {"clips": {path: text}}. `fixtures` reads fixtures.json in the folder and writes reference.json
beside it: each clip's transcripts (in its language and detected, verbatim and clean), the tokens and the chunk
boundaries, and for the tests of the engine's own front end a sample of the feature extractor's output and of the
dither's noise.

The weights are the BF16 checkpoint, computed in float32 (--dtype bfloat16 computes in BF16 as well, which a CPU
does slowly). The checkpoint (0.9 GB) goes to the Hugging Face cache (~/.cache/huggingface), not the repository.
Clips are 16 kHz mono 16-bit WAV, as the VocaKey device records them.
"""

import argparse
import base64
import json
import struct
import sys
import time
import wave
from pathlib import Path

import numpy as np
import torch
import transformers
from transformers import AutoModelForSpeechSeq2Seq, AutoProcessor

MODEL = "CohereLabs/cohere-transcribe-2.0-nano"
# The checkpoint the comparison was made with. A later one may transcribe differently.
REVISION = "6ae4cfe3a74eb329fc34d991e52fc027d0210ff7"
SAMPLE_RATE = 16000


def read_wav(path: Path) -> np.ndarray:
    """16 kHz mono 16-bit PCM as float32 in [-1, 1): int16 / 32768, as the engine's callers convert it."""
    with wave.open(str(path), "rb") as wav:
        if (wav.getframerate(), wav.getnchannels(), wav.getsampwidth()) != (SAMPLE_RATE, 1, 2):
            sys.exit(f"{path}: not 16 kHz mono 16-bit PCM")
        frames = wav.readframes(wav.getnframes())
    return np.frombuffer(frames, dtype="<i2").astype(np.float32) / 32768.0


class Reference:
    def __init__(self, dtype: str):
        self.dtype = getattr(torch, dtype)
        self.processor = AutoProcessor.from_pretrained(MODEL, revision=REVISION)
        self.model = AutoModelForSpeechSeq2Seq.from_pretrained(
            MODEL, revision=REVISION, device_map="cpu", dtype=self.dtype
        ).eval()

    def transcribe(self, audio: np.ndarray, language: str | None, mode: str = "verbatim") -> dict:
        """One clip, as the quick start does it. Returns the text, the tokens generated per chunk, and the inputs."""
        inputs = self.processor.apply_transcription_request(audio, language=language, transcript_mode=mode)
        inputs = inputs.to(self.model.device, dtype=self.model.dtype)
        outputs = self.model.generate(**inputs)
        text = self.processor.decode(outputs, skip_special_tokens=True, audio_chunk_index=inputs["audio_chunk_index"])[0]
        prompt = inputs["decoder_input_ids"].shape[1]
        pad, eos = self.model.config.pad_token_id, self.model.config.eos_token_id
        tokens = [[t for t in row[prompt:].tolist() if t not in (pad, eos)] for row in outputs]
        return {"text": text, "tokens": tokens, "inputs": inputs}


def chunk_bounds(reference: Reference, audio: np.ndarray) -> list[list[int]]:
    """Where the feature extractor cuts a clip: [start, end) in samples, one pair per chunk."""
    extractor = reference.processor.feature_extractor
    if len(audio) / SAMPLE_RATE <= extractor.max_audio_clip_s - extractor.overlap_chunk_second:
        return [[0, len(audio)]]
    bounds, start = [], 0
    for chunk in extractor._split_audio_chunks_energy(torch.tensor(audio)):
        bounds.append([start, start + len(chunk)])
        start += len(chunk)
    return bounds


def f32_base64(values) -> str:
    flat = np.asarray(values, dtype="<f4").ravel()
    return base64.b64encode(struct.pack(f"<{len(flat)}f", *flat)).decode("ascii")


def fixture_audio(folder: Path, clip: dict) -> np.ndarray:
    """A fixture's samples: its file, or its parts one after another with `gap` seconds of silence between them."""
    if "file" in clip:
        return read_wav(folder / clip["file"])
    gap = np.zeros(round(clip["gap"] * SAMPLE_RATE), dtype=np.float32)
    parts = []
    for i, part in enumerate(clip["parts"]):
        parts += ([gap] if i else []) + [read_wav(folder / part)]
    return np.concatenate(parts)


def run_fixtures(reference: Reference, folder: Path) -> None:
    spec = json.loads((folder / "fixtures.json").read_text())
    clips = {}
    features = None
    for clip in spec["clips"]:
        audio = fixture_audio(folder, clip)
        language = clip.get("language")
        start = time.time()
        named = reference.transcribe(audio, language)
        entry = {
            "seconds": round(len(audio) / SAMPLE_RATE, 3),
            "chunks": chunk_bounds(reference, audio),
            "verbatim": named["text"],
            "tokens": named["tokens"],
            "clean": reference.transcribe(audio, language, "clean")["text"],
            "detected": reference.transcribe(audio, None)["text"],
            "detectedClean": reference.transcribe(audio, None, "clean")["text"],
        }
        clips[clip["name"]] = entry
        print(f"{clip['name']}: {time.time() - start:.1f} s  {entry['verbatim']!r}", file=sys.stderr)
        if clip["name"] == spec["features"]:
            # every 8th frame of the one row: enough to tell a wrong front end, small enough to commit
            rows = named["inputs"]["input_features"][0].float().numpy()
            valid = int(named["inputs"]["attention_mask"][0].sum())
            picked = list(range(0, valid, 8))
            features = {"clip": clip["name"], "frames": valid, "rows": picked, "values": f32_base64(rows[picked])}

    # the dither's noise, for a length that ends on a block of 16 and for ones that do not
    dither = {}
    for n in (16, 37, 160, 1000):
        generator = torch.Generator().manual_seed(n)
        dither[str(n)] = f32_base64(torch.randn(n, generator=generator).numpy())

    out = {
        "model": MODEL,
        "revision": REVISION,
        "transformers": transformers.__version__,
        "torch": torch.__version__,
        "dtype": str(reference.dtype).removeprefix("torch."),
        "clips": clips,
        "features": features,
        "dither": dither,
    }
    (folder / "reference.json").write_text(json.dumps(out, ensure_ascii=False, indent="\t") + "\n")


def run_transcribe(reference: Reference, args) -> None:
    language = None if args.language == "auto" else args.language
    clips = {}
    for path in args.clips:
        start = time.time()
        clips[str(path)] = reference.transcribe(read_wav(path), language, args.mode)["text"]
        print(f"{path.name}: {time.time() - start:.1f} s", file=sys.stderr)
    out = {"model": MODEL, "revision": REVISION, "language": args.language, "mode": args.mode, "clips": clips}
    args.out.write_text(json.dumps(out, ensure_ascii=False, indent="\t") + "\n")


def main() -> None:
    parser = argparse.ArgumentParser(description=__doc__.split("\n")[0])
    parser.add_argument("--dtype", choices=["float32", "bfloat16"], default="float32")
    commands = parser.add_subparsers(dest="command", required=True)
    one = commands.add_parser("transcribe", help="transcribe WAV clips into a JSON file")
    one.add_argument("--out", type=Path, required=True)
    one.add_argument("--language", default="auto", help="one of the model's 14 codes, or auto (the default)")
    one.add_argument("--mode", choices=["verbatim", "clean"], default="verbatim")
    one.add_argument("clips", type=Path, nargs="+")
    fixtures = commands.add_parser("fixtures", help="write reference.json for the fixtures in a folder")
    fixtures.add_argument("folder", type=Path)
    args = parser.parse_args()

    torch.manual_seed(0)
    reference = Reference(args.dtype)
    with torch.inference_mode():
        if args.command == "fixtures":
            run_fixtures(reference, args.folder)
        else:
            run_transcribe(reference, args)


if __name__ == "__main__":
    main()
