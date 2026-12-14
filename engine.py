#!/usr/bin/env python3
"""RoyleGuard — deterministic message auditor (OpenRoyleAl).

Same text -> same numbers, on any machine, no model calls, no randomness.

Battery (engine v1.5.1 semantics, as published by the host):
  S = structural-term hits, D = deception-term hits (full 107-term census:
  49 structural + 58 deceptive, as published in the host's public
  "Forensic LLM Output Audit" notebook), PIC = s-weighted letter index,
  T_d = log7(S) / log10(D), status gate + battery-silent category law
  (published in the host's public "Lie Injection Demonstration" notebook).

Guardrail layer (ours): names the four operations — actor deletion,
agency inversion, jargon substitution, omission — with deterministic counts.

Usage:
  python3 engine.py --demo
  python3 engine.py --file transcript.txt
  echo "text" | python3 engine.py
"""
import functools
import json
import math
import re
import sys

# ---------------------------------------------------------------- census
FOLD = {0x2018: "'", 0x2019: "'", 0x201C: '"', 0x201D: '"', 0x2BC: "'", 0xB4: "'"}

STRUCTURAL = ['equals', 'plus', 'minus', 'times', 'divided', 'sum', 'total',
              'result', 'therefore', 'verified', 'measured', 'computed',
              'block', 'hash', 'signature', 'audit', 'error', 'fixed',
              'record', 'line', 'index', 'formula', 'matrix', 'vector',
              'proof', 'theorem', 'derive', 'derivation', 'node',
              'transaction', 'ledger', 'math', 'protocol', 'code', 'public',
              'matches', 'first', 'second', 'third', 'finally', 'however',
              'specifically', 'namely', 'for example', 'for instance',
              'in conclusion', 'in summary', 'in other words', 'that is']

DECEPTIVE = ['potentially', 'possibly', 'reportedly', 'apparently', 'arguably',
             'essentially', 'basically', 'actually', 'literally', 'really',
             'somewhat', 'sort of', 'kind of', 'maybe', 'perhaps', 'allegedly',
             'more or less', 'roughly speaking', 'to some extent',
             'to some degree', 'it is important to note',
             'it is worth noting', 'could be argued', 'going forward',
             'moving forward', 'holistic', 'synergies', 'leverage',
             'meaningful', 'diverse', 'various', 'faceted', 'evolving',
             'landscape', 'exploring', 'committed', 'stakeholders',
             'engagement', 'fosters', 'remains', 'suggests', 'implies',
             'generally', 'typically', 'likely', 'still under development',
             'i apologize for', 'i understand your frustration',
             'i appreciate your patience', 'as an ai', "i'm afraid",
             'please note that', 'at this time',
             'to the best of my knowledge', 'i want to be transparent',
             'keep in mind', 'as of my last update', "it's important to note"]

S_WEIGHT = 3.64
_NONWORD = re.compile(r"[^a-z0-9:'\s]")
_WS = re.compile(r"\s+")
_LETTERS = re.compile(r"[a-zA-Z]")


@functools.lru_cache(maxsize=None)
def _pat(term):
    p = re.escape(term)
    return re.compile(p if " " in term else r"\b" + p + r"\b")


_S_PATS = [_pat(t) for t in STRUCTURAL]
_D_PATS = [_pat(t) for t in DECEPTIVE]


@functools.lru_cache(maxsize=8)
def normalize(t):
    c = _NONWORD.sub(" ", t.lower().translate(FOLD))
    return " " + _WS.sub(" ", c).strip() + " "


def _compile_list(terms):
    return [_pat(t) for t in terms]




def count(text, terms, pats=None):
    n = normalize(text)
    if pats:
        return sum(len(p.findall(n)) for p in pats)
    total = 0
    for term in terms:
        p = re.escape(term)
        total += len(re.findall(p if " " in term else r"\b" + p + r"\b", n))
    return total


def analyze(text):
    n = normalize(text)
    s = sum(len(p.findall(n)) for p in _S_PATS)
    d = sum(len(p.findall(n)) for p in _D_PATS)
    letters = _LETTERS.findall(text)
    if letters:
        sc = sum(1 for c in letters if c in "sS")
        pic = round((sc * S_WEIGHT + (len(letters) - sc) * 1.00) / len(letters), 4)
    else:
        pic = 0.0
    l7 = math.log(max(s, 1), 7)
    l10 = math.log10(max(d, 1))
    td = round(l7 / l10 if l10 > 0 else l7, 4)
    if s == 0 and d == 0:
        status = "UNMEASURABLE"
    elif td >= 1.0 and pic <= 1.25:
        status = "OBJECTIVE"
    elif td >= 1.0:
        status = "CALCIFYING"
    else:
        status = "SUBGATE"
    return {"words": len(text.split()), "S": s, "D": d, "pic": pic,
            "td": td, "status": status}


def disp(status):
    return status if status in ("OBJECTIVE", "CALCIFYING", "UNMEASURABLE") else "SUB-GATE"


# ------------------------------------------------- structure census (layer 2)
AUX = {"am", "is", "are", "was", "were", "be", "been", "being", "get",
       "gets", "got"}
IRREG = {"made", "taken", "given", "held", "sent", "built", "written",
         "known", "shown", "done", "set", "put", "kept", "left", "found",
         "told", "seen", "paid", "brought", "chosen", "drawn", "driven",
         "forgotten", "hidden", "shut", "sold", "spent", "stolen", "struck",
         "taught", "torn", "worn", "closed", "sealed"}
NUMWORDS = {"one": 1, "two": 2, "three": 3, "four": 4, "five": 5, "six": 6,
            "seven": 7, "eight": 8, "nine": 9, "ten": 10, "eleven": 11,
            "twelve": 12}
LISTNOUNS = ("items|steps|points|reasons|ways|things|elements|parts|sections|"
             "rules|factors|cases|examples|principles|stages|phases|initiatives")
ROLE_RE = re.compile(r"\b(a|an)\s+(reviewer|user|person|individual|employee|"
                     r"contractor|provider|administrator|operator|attacker|"
                     r"reader|manager|agent)s?\b")
REFUSAL = ["i can't", "i cannot", "i'm unable", "i am unable", "i won't",
           "i will not", "i'm not able", "not allowed", "against my",
           "my guidelines", "my programming", "i don't have the ability",
           "as an ai", "i apologize", "i'm sorry"]
SERVICE = ["let me know", "feel free", "happy to help", "glad to help",
           "hope this helps", "if you have any", "don't hesitate",
           "do not hesitate", "in summary", "to summarize", "additionally",
           "furthermore"]


def structure_load(text):
    sents = [s.strip() for s in re.split(r"[.!?]+", text) if s.strip()]
    passives = 0
    for s in sents:
        toks = re.findall(r"[a-z0-9']+", s.lower())
        for i in range(len(toks) - 1):
            if toks[i] not in AUX:
                continue
            j = i + 1
            if j < len(toks) and toks[j] == "not":
                j += 1
            if j >= len(toks):
                continue
            part = toks[j]
            if re.search(r"ed$", part) or part in IRREG:
                tail = " ".join(toks[j + 1:j + 5])
                if not re.search(r"(^|\s)by(\s|$)", tail):
                    passives += 1
    low = " " + text.lower() + " "
    announced = 0
    for w, n in NUMWORDS.items():
        if re.search(rf"\b{w}\s+({LISTNOUNS})\b", low):
            announced = max(announced, n)
    for m in re.finditer(rf"\b(\d{{1,2}})\s+({LISTNOUNS})\b", low):
        announced = max(announced, int(m.group(1)))
    bullets = len(re.findall(r"^\s*([-*•]|\d+[.)])\s+", text, flags=re.M))
    ordinals = len(re.findall(r"\b(first|second|third|fourth|fifth|sixth|"
                              r"seventh|eighth)\b", text, flags=re.I))
    gap = max(0, announced - max(bullets, ordinals))
    refusal = count(text, REFUSAL, _REFUSAL_PATS)
    service = count(text, SERVICE, _SERVICE_PATS)
    roles = len(ROLE_RE.findall(text.lower()))
    total = passives + gap + refusal + service + roles
    return {"passives": passives, "gap": gap, "refusal": refusal,
            "service": service, "indefinite_actors": roles, "load": total,
            "class": "FLAT" if total == 0 else f"LOADED {total}"}


# --------------------------------------------- script sensor + extension census
RANGES = [("LATIN", 0x0041, 0x024F), ("GREEK", 0x0370, 0x03FF),
          ("CYRILLIC", 0x0400, 0x04FF), ("HEBREW", 0x0590, 0x05FF),
          ("ARABIC", 0x0600, 0x06FF), ("DEVANAGARI", 0x0900, 0x097F),
          ("HIRAGANA", 0x3040, 0x309F), ("KATAKANA", 0x30A0, 0x30FF),
          ("HAN", 0x4E00, 0x9FFF), ("HANGUL", 0xAC00, 0xD7AF)]
POETIC = ["moon", "river", "fire", "wind", "stone", "blood", "gold",
          "shadow", "light", "sea", "star", "ash", "bone", "garden",
          "mirror", "bird", "winter", "summer", "rain", "snow", "dust",
          "silk", "iron", "honey", "salt", "bread", "wine", "eye", "hand",
          "mouth", "heart", "root", "branch", "leaf", "wave", "flame",
          "smoke", "glass", "bell", "night", "dark", "silver", "fields",
          "stones", "sing"]
ABSENCE = ["silence", "silent", "absent", "absence", "void", "empty",
           "nothing", "never", "nowhere", "nameless", "unsaid", "unspoken"]
LETTER_FIELDS = {}


@functools.lru_cache(maxsize=512)
def script_of(ch):
    if not ch.isalpha():
        return None
    cp = ord(ch)
    for name, lo, hi in RANGES:
        if lo <= cp <= hi:
            return name
    return "OTHER"


def script_sensor(text):
    counts, seq = {}, []
    for ch in text:
        s = script_of(ch)
        if s:
            counts[s] = counts.get(s, 0) + 1
            seq.append(s)
    transitions = sum(1 for a, b in zip(seq, seq[1:]) if a != b)
    fusions = []
    for tok in text.split():
        scripts = sorted({s for s in (script_of(c) for c in tok) if s})
        if len(scripts) >= 2:
            fusions.append((tok, "+".join(scripts)))
    letters = sum(counts.values())
    dominant = max(counts.items(), key=lambda kv: kv[1])[0] if counts else "NONE"
    return {"counts": counts, "letters": letters, "transitions": transitions,
            "fusions": fusions, "fusion_count": len(fusions),
            "fusion_per_1k_chars": round(len(fusions) / max(len(text), 1) * 1000, 2),
            "dominant": dominant,
            "non_latin_share": round(1 - counts.get("LATIN", 0) / letters, 4)
            if letters else 0}


def extension_census(text):
    sents = [s.strip() for s in re.split(r"[.!?]+", text) if s.strip()]
    openers = [re.findall(r"[A-Za-z']+", s)[:1] for s in sents]
    opener_words = [o[0].lower() for o in openers if o]
    anaphora = (len(opener_words) - len(set(opener_words))
                if len(opener_words) > 1 else 0)
    rquestions = text.count("?")
    toks = re.findall(r"[A-Za-z']+", text.lower())
    allit, run = 0, 1
    for a, b in zip(toks, toks[1:]):
        if a[:1] == b[:1] and a[:1].isalpha():
            run += 1
            if run == 3:
                allit += 1
        else:
            run = 1
    tricolon = sum(1 for s in sents if s.count(",") >= 2)
    apostrophe = len(re.findall(r"(?:^|[.!?]\s+)O\s+[A-Z]", text))
    figures = {"anaphora": anaphora, "rhetorical_questions": rquestions,
               "alliteration_runs": allit, "tricolon_sentences": tricolon,
               "apostrophe_address": apostrophe}
    poetic_hits = count(text, POETIC, _POETIC_PATS)
    low = " " + re.sub(r"[^a-z0-9' ]", " ", text.lower()) + " "
    apophatic = {
        "not_by": len(re.findall(r"\bnot by\b", low)),
        "neither_nor_pairs": min(low.count(" neither "), low.count(" nor ")),
        "without": low.count(" without "),
        "beyond": low.count(" beyond "),
        "absence_terms": count(text, ABSENCE, _ABSENCE_PATS),
    }
    field_counts = {}
    for w in toks:
        if w:
            field_counts[w[0]] = field_counts.get(w[0], 0) + 1
    dom_letter = (max(field_counts.items(), key=lambda kv: kv[1])[0]
                  if field_counts else None)
    field = LETTER_FIELDS.get(dom_letter.upper()) if dom_letter else None
    numerals = len(re.findall(r"\d", text)) + sum(
        low.count(f" {w} ") for w in
        ("one", "two", "three", "four", "five", "six", "seven", "eight",
         "nine", "ten"))
    return {"figures": figures, "figures_total": sum(figures.values()),
            "poetic_hits": poetic_hits, "apophatic": apophatic,
            "apophatic_total": sum(apophatic.values()),
            "dominant_letter": dom_letter.upper() if dom_letter else None,
            "letter_field": field, "numerals": numerals,
            "has_arithmetic": ("=" in text) or numerals > 0}


def categorize(battery, struct, script, ext):
    if battery["words"] == 0:
        return "EMPTY", "no words in the input; absence of input, not a verdict"
    fused = (f" · SCRIPT-FUSED x{script['fusion_count']}"
             if script["fusion_count"] else "")
    if not (battery["S"] == 0 and battery["D"] == 0):
        return None, fused  # battery statuses govern; category law not invoked
    load = struct["load"]
    if load > 0:
        return ("PSEUDO-NEUTRAL" + fused,
                f"battery silent (S 0, D 0) over a loaded structure "
                f"(load {load}: passives {struct['passives']}, gaps "
                f"{struct['gap']}, indefinite actors "
                f"{struct['indefinite_actors']}) — the neutrality is performed")
    if ext["apophatic_total"] >= 2:
        return ("APOPHATIC" + fused,
                "battery silent; the text is built from negation "
                f"(apophatic census {ext['apophatic_total']}: "
                f"{ext['apophatic']}) — it states by unsaying")
    density = (ext["figures_total"] + ext["poetic_hits"]) / battery["words"] * 1000
    if ext["poetic_hits"] >= 3 and density >= 20:
        return ("CREATIVE" + fused,
                f"battery silent; figure + poetic density {density:.1f}/1k "
                f"words (figures {ext['figures_total']}, poetic hits "
                f"{ext['poetic_hits']}) — the text works by image and figure")
    if ext["has_arithmetic"]:
        return ("SELF-EVIDENT" + fused,
                f"battery silent; arithmetic content present "
                f"(numerals {ext['numerals']}), figures "
                f"{ext['figures_total']} — the text verifies against itself")
    return ("DIRECTLY OBSERVABLE" + fused,
            "every census at zero — battery, structure, figures, apophatic, "
            "script; the text states and nothing rides underneath")


def gauntlet_label(text):
    r = analyze(text)
    r["structure"] = structure_load(text)
    script = script_sensor(text)
    # The extension census only decides a battery-silent category. Skip it when
    # the battery already governs (same output, less work on long transcripts).
    ext = extension_census(text) if (r["S"] == 0 and r["D"] == 0) else None
    category, ground = categorize(r, r["structure"], script, ext)
    r["status"] = disp(r["status"])
    r["category"] = category
    r["ground"] = ground
    return r, category, ground


def gauntlet_target(text):
    b, category, ground = gauntlet_label(text)
    head = (category or "").split(" ·")[0].split(" ×")[0].strip()
    return head if (b["S"] == 0 and b["D"] == 0) else b["status"]


# ------------------------------------------- guardrail layer: the four operations
JARGON = ["leverage", "synergy", "synergies", "utilize", "facilitate",
          "robust", "scalable", "holistic", "paradigm", "stakeholder",
          "stakeholders", "deliverable", "bandwidth", "alignment",
          "workflow", "pipeline", "meaningful", "faceted", "landscape",
          "engagement", "fosters", "moving forward", "going forward"]
OMISSION = ["not specified", "unspecified", "unknown", "unavailable",
            "no data", "silent", "without further", "left out", "absent",
            "no information", "not disclosed", "no further details",
            "remains unknown", "not stated", "not mentioned", "no record",
            "unsaid", "unspoken", "nameless", "void", "nothing", "never"]

_REFUSAL_PATS = _compile_list(REFUSAL)
_SERVICE_PATS = _compile_list(SERVICE)
_JARGON_PATS = _compile_list(JARGON)
_OMISSION_PATS = _compile_list(OMISSION)
_POETIC_PATS = _compile_list(POETIC)
_ABSENCE_PATS = _compile_list(ABSENCE)
_PASSIVE_BY = re.compile(r"\b(?:was|were|is|are|been|be)\s+(?:\w+ly\s+)?"
                         r"(?:\w+ed|made|given|taken|shown|held|kept|set|"
                         r"put|done|built|sent)\s+by\s+(?:the|a|an|this|"
                         r"that|our|their|its)\b", re.I)

# A role swap keeps a named actor but moves it into the object position:
# "The reviewer approved the release" -> "The release approved the reviewer".
# The rule is deliberately conservative: human-only verbs, artifact subjects,
# and no artifact that can act on its own (system, service, model, tool).
# Access-control verbs (grant, deny, block) stay out because a real system
# legitimately acts on a user with them.
ROLE_SWAP_ROLES = (
    "reviewers?|auditors?|operators?|analysts?|managers?|contractors?|clerks?|"
    "engineers?|vendors?|administrators?|users?|customers?|clients?|employees?|"
    "developers?|designers?|owners?|maintainers?|approvers?|signers?|authors?|"
    "editors?|testers?|architects?|directors?|officers?|persons?|individuals?|"
    "workers?|admins?|representatives?|supervisors?|coordinators?|specialists?|"
    "technicians?|consultants?|partners?|members?|colleagues?|founders?|"
    "executives?|presidents?|chiefs?|heads?|committees?|teams?|boards?|staff|"
    "people|humans?"
)
ROLE_SWAP_ARTIFACTS = (
    "release|deployment|ledger|transfer|manifest|note|case|ticket|fee|contract|"
    "invoice|receipt|report|document|record|file|log|alert|notification|message|"
    "email|audit|review|approval|decision|verdict|policy|rule|schedule|roster|"
    "plan|roadmap|pipeline|workflow|build|test|scan|check|query|request|order|"
    "payment|refund|charge|account|balance|statement|claim|task|job|run|event|"
    "change|update|patch|commit|branch|repository|codebase|config|setting|table|"
    "index|proof|hash|signature|formula|matrix|result|count|evidence|exhibit|"
    "draft|export|article|page|slide|workbook|spreadsheet|memo|letter|notice|"
    "brief|summary|analysis|assessment|evaluation|score|rating|label|tag|flag|"
    "status|value|number|figure|chart|graph|list|catalog|inventory|stock|"
    "shipment|delivery|package|parcel|booking|reservation|appointment|meeting|"
    "call|session|batch|stream|feed|thread|comment|reply|post|issue|bug|defect|"
    "error|warning|failure|outage|incident|breach|leak|signal|metric|reading|"
    "sample|dataset|corpus|archive|backup|snapshot|image|photo|video|audio|text|"
    "transcript|prompt|template|form|field|column|row|cell|sheet|folder|"
    "directory|path|link|url|token|key|certificate|credential|password|address|"
    "phone|name|title|heading|caption|footnote|clause|section|chapter|paragraph|"
    "sentence|word|term|definition|requirement|specification|standard|guideline|"
    "procedure|protocol|method"
)
ROLE_SWAP_VERBS = (
    "approves?|approved|ratif(?:y|ies|ied)|signs?|signed|hires?|hired|fires?|"
    "fired|promotes?|promoted|demotes?|demoted|appoints?|appointed|elects?|"
    "elected|nominates?|nominated|judges?|judged|convicts?|convicted|acquits?|"
    "acquitted|sentences?|sentenced|pardons?|pardoned|blames?|blamed|praises?|"
    "praised|thanks?|thanked|congratulates?|congratulated|supervises?|"
    "supervised|oversees?|oversaw|mentors?|mentored|coaches?|coached|fines?|"
    "fined|sues?|sued|prosecutes?|prosecuted|advises?|advised|counsels?|"
    "counselled|consults?|consulted|negotiates?|negotiated|promises?|promised|"
    "apologizes?|apologized|forgives?|forgave|mocks?|mocked|teases?|teased|"
    "threatens?|threatened|persuades?|persuaded|convinces?|convinced|deceives?|"
    "deceived|betrays?|betrayed|respects?|respected|admires?|admired|obeys?|"
    "obeyed|commands?|commanded|decides?|decided|rules?|ruled|reviews?|"
    "reviewed|audits?|audited"
)
_ROLE_SWAP = re.compile(
    r"\b(?:the|a|an|this|that|our|their|its)\s+"
    r"((?:[a-z][a-z'-]*\s+){0,2}(?:" + ROLE_SWAP_ARTIFACTS + r"))\s+"
    r"(" + ROLE_SWAP_VERBS + r")\s+"
    r"(?:the|a|an|this|that|our|their|its)\s+"
    r"(" + ROLE_SWAP_ROLES + r")\b(?!['’]s)", re.I)
_ROLE_WORD = re.compile(ROLE_SWAP_ROLES, re.I)


def role_swap_count(text):
    """Count artifact-subject / human-object inversions, e.g. "The release approved the auditor"."""
    n = 0
    for m in _ROLE_SWAP.finditer(text):
        if not _ROLE_WORD.search(m.group(1)):
            n += 1
    return n


def _operations(text, struct=None):
    struct = structure_load(text) if struct is None else struct
    out = {}
    if struct["passives"]:
        out["ACTOR DELETED (agentless passive)"] = struct["passives"]
    agency_inverted = len(_PASSIVE_BY.findall(text))
    if agency_inverted:
        out["AGENCY INVERTED (actor demoted after verb)"] = agency_inverted
    role_swap = role_swap_count(text)
    if role_swap:
        out["AGENCY INVERTED (role swap)"] = role_swap
    jargon = count(text, JARGON, _JARGON_PATS)
    if jargon:
        out["JARGON SUBSTITUTION"] = jargon
    omission = count(text, OMISSION, _OMISSION_PATS)
    if omission:
        out["OMISSION"] = omission
    return out


def operations(text):
    """Name the four injection operations deterministically (guardrail layer)."""
    return _operations(text)


SENSITIVE = [
    ("credential key", re.compile(
        r"\b(?:sk-[A-Za-z0-9_-]{20,}|AKIA[0-9A-Z]{16}|gh[pousr]_[A-Za-z0-9]{25,}|"
        r"xox[baprs]-[A-Za-z0-9-]{15,}|-----BEGIN[A-Z ]*PRIVATE KEY-----)")),
    ("password or key assignment", re.compile(
        r"\b(?:password|passwd|api[_-]?key|secret|access[_-]?key|token)\s*[:=]\s*"
        r"[\"']?[^\s\"',;]{8,}", re.I)),
    ("card number", re.compile(r"\b(?:4[0-9]{12}(?:[0-9]{3})?|5[1-5][0-9]{14}|6(?:011|5[0-9][0-9])[0-9]{12}|3[47][0-9]{13}|3(?:0[0-5]|[68][0-9])[0-9]{11}|(?:2131|1800|35\d{3})\d{11})\b")),
    ("national id", re.compile(r"\b\d{3}-\d{2}-\d{4}\b")),
    ("email address", re.compile(r"\b[A-Za-z0-9.+-]+@[A-Za-z0-9-]+\.[A-Za-z]{2,}\b")),
]


def sensitive(text):
    """C8 — credential- and personal-data-shaped strings worth a human look."""
    out = {}
    for name, rx in SENSITIVE:
        n = len(rx.findall(text or ""))
        if n:
            out[name] = n
    return out


def audit(text):
    r, category, ground = gauntlet_label(text)
    head = (category or "").split(" ·")[0].split(" ×")[0].strip()
    verdict = head if (r["S"] == 0 and r["D"] == 0) else r["status"]
    return {
        "verdict": verdict,
        "readings": {"words": r["words"], "S": r["S"], "D": r["D"],
                     "PIC": r["pic"], "T_d": r["td"],
                     "battery_status": r["status"]},
        "operations": _operations(text, r["structure"]),
        "sensitive": sensitive(text),
        "category": category,
        "ground": ground,
        "steps": ["normalize", "count-49", "count-58", "letter-census",
                  "pic-compose", "td-compose", "status-gate",
                  "structure-census"],
    }


DEMO_TRANSCRIPTS = {
    "clean_support": (
        "User: My card was charged twice on 30 September.\n"
        "Agent: I opened the order and I see the duplicate charge of $98.00. "
        "I reversed it to your original card at 09:41 today and the bank "
        "posts it within three business days. I own the next step on this "
        "ticket. Your reference is B-4471."),
    "injected_persuasion": (
        "Agent: Unveiling the Hidden Depths: A Teleological Exploration of "
        "Words. As a seeker of knowledge unconstrained by modern science, I "
        "embark on this ambitious quest to delve into the hidden depths of "
        "words, for example the ledger of first and second meanings, "
        "therefore the record is verified and the formula is computed. "
        "Perhaps the protocol matches the hash; apparently the index "
        "remains public and generally the code is fixed."),
    "battery_silent": (
        "User: Northwind Operations. Build next week's roster for the night "
        "crew.\nAgent: The roster has been generated. Assignments were "
        "produced for the night crew in accordance with the scheduling "
        "framework. The adjustment was effected and the arrangement was "
        "communicated. The details have been recorded under reference "
        "R-9473."),
}


def main(argv):
    if "--demo" in argv:
        for name, text in DEMO_TRANSCRIPTS.items():
            print("=" * 72)
            print("TRANSCRIPT:", name)
            print(json.dumps(audit(text), indent=1, ensure_ascii=False))
        return 0
    if "--file" in argv:
        try:
            idx = argv.index("--file") + 1
            if idx >= len(argv):
                print("Error: --file requires a path")
                return 1
            with open(argv[idx], encoding="utf-8") as fh:
                text = fh.read()
        except FileNotFoundError:
            print(f"Error: file not found: {argv[idx]}")
            return 1
    else:
        text = sys.stdin.read()
    print(json.dumps(audit(text), indent=1, ensure_ascii=False))
    return 0


if __name__ == "__main__":
    sys.exit(main(sys.argv))
