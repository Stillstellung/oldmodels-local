"""The workers check the same preset definitions as JS, before loading any model."""
import json
import math
from pathlib import Path

_file = Path(__file__).with_name("media-presets.json")
if not _file.is_file():
    _file = Path("/opt/media-presets.json")  # packaged private worker
PROFILES = json.loads(_file.read_text())["models"]


def validate(request, medium, expected=None):
    if not isinstance(request, dict) or type(request.get("model")) is not str:
        raise ValueError("Invalid media request")
    model = request["model"]
    profile = PROFILES.get(model)
    if not profile or profile["medium"] != medium or (expected and model != expected):
        raise ValueError("Wrong model")
    fields = profile["fields"]
    if set(request) != {"model", "text", "seed"} | fields.keys():
        raise ValueError("Unexpected parameters")
    text = request["text"]
    if not isinstance(text, str) or not text.strip() or len(text) > profile["textLimit"] or any(
        (ord(c) < 32 and c not in "\n\r\t") or 0xd800 <= ord(c) <= 0xdfff for c in text
    ):
        raise ValueError("Invalid text")
    if profile.get("chinese"):
        if not any("\u3400" <= c <= "\u9fff" for c in text) or any(ord(c) < 32 for c in text):
            raise ValueError("Original CogVideo requires a single line of Chinese text")
        request = dict(request, text=text.strip())
    if type(request["seed"]) is not int or not 0 <= request["seed"] <= 4294967295:
        raise ValueError("Invalid seed")
    for key, rule in fields.items():
        number = request[key]
        if type(number) not in (float, int):
            raise ValueError("Invalid " + key)
        if "values" in rule:
            if type(number) is not int or number not in rule["values"]:
                raise ValueError("Invalid " + key)
        elif not rule["min"] <= number <= rule["max"] or not math.isfinite(number):
            raise ValueError("Invalid " + key)
    return dict(request)
