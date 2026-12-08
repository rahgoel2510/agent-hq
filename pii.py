"""Personal-data detection with Microsoft Presidio, fully offline.

Presidio's analyzer combines a spaCy NER model (names, places, nationalities) with
pattern + checksum recognizers (emails, phones, cards, IBANs, SSNs, Aadhaar, PAN ...).
The anonymizer replaces each hit with a [TYPE] tag. Nothing here calls the network:
the spaCy model ships in the image and tldextract uses its bundled suffix list.

If Presidio or the model is missing (e.g. a dev checkout without the extras),
available() is False and callers fall back to the regex rules in privacy.py.
"""
import logging
import os
import re
import threading
import time
from functools import lru_cache

MODEL = os.getenv("HQ_SPACY_MODEL", "en_core_web_sm")

# Entities an agent masks when it does not pick its own list. DATE_TIME and URL are
# left out on purpose: they are rarely personal and masking them breaks most tasks.
DEFAULT_ENTITIES = [
    "PERSON", "EMAIL_ADDRESS", "PHONE_NUMBER", "CREDIT_CARD", "IBAN_CODE", "IP_ADDRESS", "LOCATION",
    "NRP", "MEDICAL_LICENSE", "CRYPTO", "US_SSN", "US_ITIN", "US_PASSPORT", "US_DRIVER_LICENSE",
    "US_BANK_NUMBER", "UK_NHS", "UK_NINO", "UK_PASSPORT", "UK_DRIVING_LICENCE", "IN_PAN", "IN_AADHAAR",
    "IN_PASSPORT", "IN_VOTER", "IN_VEHICLE_REGISTRATION", "AU_TFN", "AU_MEDICARE", "SG_NRIC_FIN", "ES_NIF",
    "ES_NIE", "IT_FISCAL_CODE", "PL_PESEL", "FI_PERSONAL_IDENTITY_CODE", "KR_RRN",
]

DESCRIPTIONS = {
    "PERSON": "People's names", "EMAIL_ADDRESS": "Email addresses", "PHONE_NUMBER": "Phone numbers",
    "CREDIT_CARD": "Card numbers (checksum verified)", "IBAN_CODE": "IBAN bank accounts", "IP_ADDRESS": "IP addresses",
    "LOCATION": "Places and addresses", "NRP": "Nationality, religion, politics", "DATE_TIME": "Dates and times",
    "URL": "Web addresses", "MEDICAL_LICENSE": "Medical licence numbers", "CRYPTO": "Crypto wallet addresses",
    "US_SSN": "US social security numbers", "US_ITIN": "US taxpayer IDs", "US_PASSPORT": "US passports",
    "US_DRIVER_LICENSE": "US driver licences", "US_BANK_NUMBER": "US bank accounts", "UK_NHS": "UK NHS numbers",
    "IN_PAN": "India PAN", "IN_AADHAAR": "India Aadhaar", "IN_PASSPORT": "India passports", "IN_VOTER": "India voter IDs",
    "IN_VEHICLE_REGISTRATION": "India vehicle registrations", "IN_GSTIN": "India GST numbers",
    "UK_NINO": "UK national insurance numbers", "UK_PASSPORT": "UK passports", "UK_DRIVING_LICENCE": "UK driving licences",
    "AU_TFN": "Australia tax file numbers", "AU_MEDICARE": "Australia Medicare", "SG_NRIC_FIN": "Singapore NRIC/FIN",
    "ES_NIF": "Spain NIF", "ES_NIE": "Spain NIE", "IT_FISCAL_CODE": "Italy fiscal code", "PL_PESEL": "Poland PESEL",
    "FI_PERSONAL_IDENTITY_CODE": "Finland identity code", "KR_RRN": "Korea resident registration",
    "ORGANIZATION": "Organisation names", "AGE": "Ages", "ID": "Generic ID numbers", "MAC_ADDRESS": "MAC addresses",
    "UUID": "UUIDs", "EMAIL": "Email addresses (alt)",
}

_lock = threading.Lock()
_state = {"analyzer": None, "anonymizer": None, "error": None, "loading": False, "load_ms": None}
log = logging.getLogger("hq.pii")


def _load():
    import tldextract
    # Presidio validates email/URL hosts with tldextract, which would otherwise fetch the
    # public suffix list from the internet and cache it on a (read-only) disk.
    offline = tldextract.TLDExtract(suffix_list_urls=(), cache_dir=None)
    tldextract.extract = offline
    import presidio_analyzer.predefined_recognizers as pr  # noqa: F401  (import before patching modules that copied it)
    for mod in ("presidio_analyzer.predefined_recognizers.email_recognizer",
                "presidio_analyzer.predefined_recognizers.url_recognizer",
                "presidio_analyzer.predefined_recognizers.generic.email_recognizer",
                "presidio_analyzer.predefined_recognizers.generic.url_recognizer"):
        try:
            m = __import__(mod, fromlist=["tldextract"])
            if hasattr(m, "tldextract"):
                m.tldextract.extract = offline
        except Exception:
            pass
    from presidio_analyzer import AnalyzerEngine, RecognizerRegistry
    from presidio_analyzer.nlp_engine import NlpEngineProvider
    from presidio_anonymizer import AnonymizerEngine

    nlp = NlpEngineProvider(nlp_configuration={
        "nlp_engine_name": "spacy", "models": [{"lang_code": "en", "model_name": MODEL}],
    }).create_engine()
    registry = RecognizerRegistry(supported_languages=["en"])
    registry.load_predefined_recognizers(languages=["en"], nlp_engine=nlp)
    _extend(registry, pr)
    return AnalyzerEngine(nlp_engine=nlp, registry=registry, supported_languages=["en"]), AnonymizerEngine()


# Country ID recognizers Presidio ships but leaves off by default. They are pattern +
# checksum based, so turning them on costs little and catches national ID numbers.
EXTRA_RECOGNIZERS = [
    "InPanRecognizer", "InAadhaarRecognizer", "InPassportRecognizer", "InVoterRecognizer",
    "InVehicleRegistrationRecognizer", "InGstinRecognizer", "UkNinoRecognizer", "UkPassportRecognizer",
    "UkDrivingLicenceRecognizer", "AuTfnRecognizer", "AuMedicareRecognizer", "SgFinRecognizer",
    "EsNifRecognizer", "EsNieRecognizer", "ItFiscalCodeRecognizer", "PlPeselRecognizer",
    "FiPersonalIdentityCodeRecognizer", "KrRrnRecognizer",
]
# A phone number that the phonenumbers library parses as valid gets 0.4 by default and
# is only raised by nearby words like "phone". Validity is strong evidence on its own.
PHONE_SCORE = 0.7


def _extend(registry, pr):
    have = {r.name for r in registry.recognizers}
    for name in EXTRA_RECOGNIZERS:
        cls = getattr(pr, name, None)
        if cls is None or name in have:
            continue
        try:
            registry.add_recognizer(cls(supported_language="en"))
        except Exception as exc:
            log.warning("presidio: could not enable %s: %s", name, exc)
    for r in registry.recognizers:
        if r.name == "PhoneRecognizer":
            r.SCORE = max(getattr(r, "SCORE", 0.4), PHONE_SCORE)


def warm():
    """Load the engines once. Safe to call from several threads; later calls return at once."""
    if _state["analyzer"] or _state["error"]:
        return
    with _lock:
        if _state["analyzer"] or _state["error"]:
            return
        _state["loading"] = True
        t0 = time.time()
        try:
            _state["analyzer"], _state["anonymizer"] = _load()
            _state["load_ms"] = round((time.time() - t0) * 1000)
            log.info("presidio ready with %s in %sms", MODEL, _state["load_ms"])
        except Exception as exc:  # missing package or model: fall back to regex
            _state["error"] = f"{type(exc).__name__}: {exc}"
            log.warning("presidio unavailable, using regex redaction: %s", _state["error"])
        finally:
            _state["loading"] = False


def available():
    warm()
    return _state["analyzer"] is not None


def status():
    a = _state["analyzer"]
    return {
        "engine": "presidio", "available": a is not None, "loading": _state["loading"], "model": MODEL,
        "error": _state["error"], "load_ms": _state["load_ms"],
        "entities": sorted(a.get_supported_entities(language="en")) if a else [],
        "default_entities": DEFAULT_ENTITIES, "descriptions": DESCRIPTIONS,
    }


def _opts(entities, threshold):
    known = set(_state["analyzer"].get_supported_entities(language="en"))
    ents = tuple(sorted(e for e in (entities or DEFAULT_ENTITIES) if e in known))
    return ents, max(0.0, min(1.0, float(threshold)))


_TAG = re.compile(r"\[[A-Z][A-Z0-9_]{1,40}\]")
_TYPE_NAME = re.compile(r"[A-Z][A-Z0-9]*(?:_[A-Z0-9]+)+")


@lru_cache(maxsize=2048)
def _analyze(text, ents, threshold):
    res = _state["analyzer"].analyze(text=text, language="en", entities=list(ents), score_threshold=threshold)
    return tuple(res)


def analyze(text, entities=None, threshold=0.5, allow=()):
    """Findings as [{type, start, end, score}], longest/highest first wins on overlap.
    allow: terms that are never personal data here (organisation, product or office names)."""
    if not text or not available():
        return []
    ents, thr = _opts(entities, threshold)
    res = sorted(_analyze(text, ents, thr), key=lambda r: (r.start, -(r.end - r.start), -r.score))
    # Text that was masked earlier in a run is scanned again by later steps and logs:
    # never treat a [TAG] placeholder, or a bare type name like PHONE_NUMBER, as data.
    tags = [(m.start(), m.end()) for m in _TAG.finditer(text)]
    allowed = {a.strip().lower() for a in allow if a and a.strip()}
    out, end = [], -1
    for r in res:
        if r.start < end:  # drop hits nested inside one already kept
            continue
        if any(r.start < b and a < r.end for a, b in tags) or _TYPE_NAME.fullmatch(text[r.start:r.end].strip("[] ")):
            continue
        if allowed and text[r.start:r.end].strip().lower() in allowed:
            continue
        out.append({"type": r.entity_type, "start": r.start, "end": r.end, "score": round(r.score, 2)})
        end = r.end
    return out


def anonymize(text, counts=None, entities=None, threshold=0.5, vault=None, allow=()):
    """Replace every finding with [TYPE], or with a numbered [TYPE_n] from vault so the same
    value gets the same placeholder across a whole run. counts (type -> n) is updated."""
    if not text or not available():
        return text
    found = analyze(text, entities, threshold, allow)
    if not found:
        return text
    if counts is not None:
        for f in found:
            k = f["type"].lower()
            counts[k] = counts.get(k, 0) + 1
    # number placeholders in reading order, then replace from the end so offsets stay valid
    tags = [vault.tag(f["type"], text[f["start"]:f["end"]]) if vault is not None else f"[{f['type']}]" for f in found]
    out = text
    for f, tag in zip(reversed(found), reversed(tags)):
        out = out[:f["start"]] + tag + out[f["end"]:]
    return out
