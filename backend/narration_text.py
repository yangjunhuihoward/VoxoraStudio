"""Deterministic technical reading and layout. Never change display literals."""
import re
import textwrap

DIGITS = "zero one two three four five six seven eight nine".split()
TOKEN = re.compile(r"(?<!\w)(?:\d{1,3}(?:\.\d{1,3}){3}|[A-Z]{2,}v\d+|[A-Z]{2,}\d+|"
                   r"[A-Za-z]+[ \t]+\d+(?:/\d+)+|\d+(?:\.\d+)?(?:GHz|MHz|ms|km|kg|GB|MB)|[A-Z]{2,})(?!\w)")
UNITS = dict(GHz="gigahertz", MHz="megahertz", ms="milliseconds", km="kilometers",
             kg="kilograms", GB="gigabytes", MB="megabytes")

def digits(value):
    return " ".join(DIGITS[int(c)] for c in value)

def technical(m):
    word = m[0]
    if "/" in word:
        name, port = word.split()
        return re.sub(r"(?<=[a-z])(?=[A-Z])", " ", name) + " " + " slash ".join(map(digits, port.split("/")))
    if word[0].isdigit():
        unit = re.fullmatch(r"([\d.]+)([A-Za-z]+)", word)
        if unit:
            return unit[1] + " " + UNITS[unit[2]]
        if all(int(v) < 256 for v in word.split(".")):
            return " dot ".join(map(digits, word.split(".")))
        return word
    parts = re.fullmatch(r"([A-Z]+)(v?)(\d+)", word)
    if parts:
        return " ".join(parts[1]) + (" version " if parts[2] else " ") + digits(parts[3])
    # Pronounceable short forms are ambiguous. Prefer explicit contextual readings.
    return " ".join(word) if len(word) <= 2 or not re.search("[AEIOU]", word) else word

def filter_hints(text, language, hints):
    """Accept reversible readings only. An optional reading can never veto display prose."""
    accepted, ignored = [], []
    english = language.lower() in ("english","en","en-us","en-gb")
    def compact(s):
        from unicodedata import normalize
        return re.sub(r"\s+", "", normalize("NFC",s)).casefold()
    for i,item in enumerate(hints):
        key, value = item["display"], item["spoken"].strip()
        match = TOKEN.fullmatch(key)
        allowed = {compact(key)}
        if key.isalpha() and "-".join(key).casefold()==value.casefold():
            allowed.add(compact(value))
        if match and english:
            allowed.add(compact(technical(match)))
        if (i >= 64 or ("-" in key + value and any(c.isdigit() for c in key)) or not key or len(value)>256 or not value or key not in text
                or any(c in value for c in "\r\n\0") or compact(value) not in allowed
                or not any(c.isalnum() for c in key)):
            ignored.append(dict(index=i, reason="invalid_pronunciation_hint", display=key[:96] if key in text else ""))
        else:
            accepted.append(dict(display=key, spoken=value))
    return accepted, ignored


def identifier_suffixes(text, language):
    # Read an explicitly identified numeric suffix digit by digit. Leave
    # quantities, complete addresses, units and unrelated numbers alone.
    if language.lower() not in ("english", "en", "en-us", "en-gb"):
        return text
    return re.sub(r"(?i)\b((?:address|identifier|account|serial number|phone number|card)"
                  r"[, ]+ending (?:in|with) +)([0-9]{2,})(?![\w/]|[.,][0-9])",
                  lambda m: m[1] + digits(m[2]), text)


def spoken(text, language, terms=(), hints=()):
    english = language.lower() in ("english","en","en-us","en-gb")
    readings = {}
    for item in filter_hints(text, language, hints)[0]:
        readings[item["display"]] = item["spoken"]
    for term in terms:
        if term.get("target","").lower() not in (language.lower(), "english" if english else language.lower()):
            continue
        for key in (term.get("original"), term.get("preferred")):
            value = term.get("pronunciation","").strip()
            if key and value and not re.search(r"\d", key + value):
                readings[key] = value
    def normalize(part):
        return TOKEN.sub(technical, part) if english else part
    if not readings:
        return normalize(text)
    pattern = r"(?<!\w)(" + "|".join(map(re.escape, sorted(readings, key=len, reverse=True))) + r")(?!\w)"
    return "".join(readings[s] if i % 2 else normalize(s) for i,s in enumerate(re.split(pattern, text)))

def reading_cues(cues):
    """Proportional phrase timings inside measured speech. Never invent word alignments."""
    for start, end, text in cues:
        parts = textwrap.wrap(text, width=76, break_long_words=False, break_on_hyphens=False)
        if len(parts) < 2 or end-start < len(parts)*900:
            yield start, end, text
            continue
        size = sum(map(len, parts))
        pos, used = start, 0
        for i, part in enumerate(parts):
            used += len(part)
            boundary = start + (i+1)*900 + round((end-start-900*len(parts))*used/size)
            yield pos, boundary, part
            pos = boundary


def synthesis_groups(text, limit=320):
    """Pack sentences without splitting decimals or breaking up a technical token."""
    parts = []
    for phrase in re.split(r"(?<=[.!?])\s+|(?<=[。！？])", text.strip()):
        if not phrase:
            continue
        for piece in textwrap.wrap(phrase, width=limit, break_long_words=False, break_on_hyphens=False):
            if parts and len(parts[-1]) + len(piece) + 1 <= limit:
                parts[-1] += " " + piece
            else:
                parts.append(piece)
    return parts or [text]
