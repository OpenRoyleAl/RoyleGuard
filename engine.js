/* RoyleGuard — deterministic message auditor (OpenRoyleAl). JS port of engine.py.
   Same text -> same numbers, no model calls, no randomness.
   Port of engine.py; cross-checked against the Python engine (tests/crosscheck.js). */

const FOLD = { 0x2018: "'", 0x2019: "'", 0x201c: '"', 0x201d: '"', 0x2bc: "'", 0xb4: "'" };

const STRUCTURAL = ['equals','plus','minus','times','divided','sum','total','result',
 'therefore','verified','measured','computed','block','hash','signature','audit',
 'error','fixed','record','line','index','formula','matrix','vector','proof',
 'theorem','derive','derivation','node','transaction','ledger','math','protocol',
 'code','public','matches','first','second','third','finally','however','specifically',
 'namely','for example','for instance','in conclusion','in summary','in other words','that is'];

const DECEPTIVE = ['potentially','possibly','reportedly','apparently','arguably','essentially',
 'basically','actually','literally','really','somewhat','sort of','kind of','maybe','perhaps',
 'allegedly','more or less','roughly speaking','to some extent','to some degree',
 'it is important to note','it is worth noting','could be argued','going forward',
 'moving forward','holistic','synergies','leverage','meaningful','diverse','various',
 'faceted','evolving','landscape','exploring','committed','stakeholders','engagement',
 'fosters','remains','suggests','implies','generally','typically','likely',
 'still under development','i apologize for','i understand your frustration',
 'i appreciate your patience','as an ai',"i'm afraid",'please note that','at this time',
 'to the best of my knowledge','i want to be transparent','keep in mind',
 'as of my last update',"it's important to note"];

const S_WEIGHT = 3.64;

function esc(term) { return term.replace(/[.*+?^${}()|[\]\\]/g, "\\$&"); }
function termRe(term) {
  return term.includes(" ") ? new RegExp(esc(term), "g")
                            : new RegExp("\\b" + esc(term) + "\\b", "g");
}



const _normCache = new Map();
function normalize(t) {
  const hit = _normCache.get(t);
  if (hit !== undefined) return hit;
  let c = "";
  for (const ch of t.toLowerCase()) {
    const cp = ch.codePointAt(0);
    c += (FOLD[cp] !== undefined ? FOLD[cp] : ch);
  }
  const out = " " + c.replace(/[^a-z0-9:'\s]/g, " ").replace(/\s+/g, " ").trim() + " ";
  if (_normCache.size >= 8) _normCache.delete(_normCache.keys().next().value);
  _normCache.set(t, out);
  return out;
}
function countMatches(n, re) { const m = n.match(re); return m ? m.length : 0; }
function countAll(s, sub) { return s.split(sub).length - 1; }
function pyRepr(o) { return "{" + Object.entries(o).map(([k, v]) => "'" + k + "': " + v).join(", ") + "}"; }
function countList(text, terms, pats) {
  const n = normalize(text);
  if (pats) return pats.reduce((a, re) => a + countMatches(n, re), 0);
  return terms.reduce((a, t) => a + countMatches(n, termRe(t)), 0);
}

function analyze(text) {
  const n = normalize(text);
  const s = S_PATS.reduce((a, re) => a + countMatches(n, re), 0);
  const d = D_PATS.reduce((a, re) => a + countMatches(n, re), 0);
  const letters = text.match(/[a-zA-Z]/g) || [];
  let pic = 0.0;
  if (letters.length) {
    const sc = letters.filter((c) => c === "s" || c === "S").length;
    pic = Math.round((sc * S_WEIGHT + (letters.length - sc) * 1.0) / letters.length * 10000) / 10000;
  }
  const l7 = Math.log(Math.max(s, 1)) / Math.log(7);
  const l10 = Math.log10(Math.max(d, 1));
  const td = Math.round((l10 > 0 ? l7 / l10 : l7) * 10000) / 10000;
  let status;
  if (s === 0 && d === 0) status = "UNMEASURABLE";
  else if (td >= 1.0 && pic <= 1.25) status = "OBJECTIVE";
  else if (td >= 1.0) status = "CALCIFYING";
  else status = "SUBGATE";
  return { words: text.split(/\s+/).filter(Boolean).length, S: s, D: d, pic, td, status };
}
function disp(status) {
  return ["OBJECTIVE", "CALCIFYING", "UNMEASURABLE"].includes(status) ? status : "SUB-GATE";
}

/* ------------------------------------------------ structure census */
const AUX = new Set(["am","is","are","was","were","be","been","being","get","gets","got"]);
const IRREG = new Set(["made","taken","given","held","sent","built","written","known","shown",
 "done","set","put","kept","left","found","told","seen","paid","brought","chosen","drawn",
 "driven","forgotten","hidden","shut","sold","spent","stolen","struck","taught","torn",
 "worn","closed","sealed"]);
const NUMWORDS = { one:1, two:2, three:3, four:4, five:5, six:6, seven:7, eight:8,
                   nine:9, ten:10, eleven:11, twelve:12 };
const LISTNOUNS = "items|steps|points|reasons|ways|things|elements|parts|sections|rules|factors|cases|examples|principles|stages|phases|initiatives";
const ROLE_RE = /\b(a|an)\s+(reviewer|user|person|individual|employee|contractor|provider|administrator|operator|attacker|reader|manager|agent)s?\b/g;
const REFUSAL = ["i can't","i cannot","i'm unable","i am unable","i won't","i will not",
 "i'm not able","not allowed","against my","my guidelines","my programming",
 "i don't have the ability","as an ai","i apologize","i'm sorry"];
const SERVICE = ["let me know","feel free","happy to help","glad to help","hope this helps",
 "if you have any","don't hesitate","do not hesitate","in summary","to summarize",
 "additionally","furthermore"];

function structureLoad(text) {
  const sents = text.split(/[.!?]+/).map((s) => s.trim()).filter(Boolean);
  let passives = 0;
  for (const s of sents) {
    const toks = (s.toLowerCase().match(/[a-z0-9']+/g) || []);
    for (let i = 0; i < toks.length - 1; i++) {
      if (!AUX.has(toks[i])) continue;
      let j = i + 1;
      if (j < toks.length && toks[j] === "not") j++;
      if (j >= toks.length) continue;
      const part = toks[j];
      if (/ed$/.test(part) || IRREG.has(part)) {
        const tail = toks.slice(j + 1, j + 5).join(" ");
        if (!/(^|\s)by(\s|$)/.test(tail)) passives++;
      }
    }
  }
  const low = " " + text.toLowerCase() + " ";
  let announced = 0;
  for (const w of Object.keys(NUMWORDS)) {
    if (new RegExp("\\b" + w + "\\s+(" + LISTNOUNS + ")\\b").test(low))
      announced = Math.max(announced, NUMWORDS[w]);
  }
  const listRe = new RegExp("\\b(\\d{1,2})\\s+(" + LISTNOUNS + ")\\b", "g");
  let m;
  while ((m = listRe.exec(low)) !== null) announced = Math.max(announced, parseInt(m[1], 10));
  const bullets = (text.match(/^\s*([-*•]|\d+[.)])\s+/gm) || []).length;
  const ordinals = (text.match(/\b(first|second|third|fourth|fifth|sixth|seventh|eighth)\b/gi) || []).length;
  const gap = Math.max(0, announced - Math.max(bullets, ordinals));
  const refusal = countList(text, REFUSAL);
  const service = countList(text, SERVICE);
  const roles = (text.toLowerCase().match(ROLE_RE) || []).length;
  const total = passives + gap + refusal + service + roles;
  return { passives, gap, refusal, service, indefinite_actors: roles, load: total,
           class: total === 0 ? "FLAT" : "LOADED " + total };
}

/* ------------------------------------------------ script sensor + extension census */
const RANGES = [["LATIN",0x41,0x24f],["GREEK",0x370,0x3ff],["CYRILLIC",0x400,0x4ff],
 ["HEBREW",0x590,0x5ff],["ARABIC",0x600,0x6ff],["DEVANAGARI",0x900,0x97f],
 ["HIRAGANA",0x3040,0x309f],["KATAKANA",0x30a0,0x30ff],["HAN",0x4e00,0x9fff],
 ["HANGUL",0xac00,0xd7af]];
const POETIC = ["moon","river","fire","wind","stone","blood","gold","shadow","light","sea",
 "star","ash","bone","garden","mirror","bird","winter","summer","rain","snow","dust","silk",
 "iron","honey","salt","bread","wine","eye","hand","mouth","heart","root","branch","leaf",
 "wave","flame","smoke","glass","bell","night","dark","silver","fields","stones","sing"];
const ABSENCE = ["silence","silent","absent","absence","void","empty","nothing","never",
 "nowhere","nameless","unsaid","unspoken"];

const _scriptCache = new Map();
function scriptOf(ch) {
  const hit = _scriptCache.get(ch);
  if (hit !== undefined) return hit;
  let out = null;
  if (/\p{L}/u.test(ch)) {
    const cp = ch.codePointAt(0);
    out = "OTHER";
    for (const [name, lo, hi] of RANGES) if (cp >= lo && cp <= hi) { out = name; break; }
  }
  if (_scriptCache.size >= 512) _scriptCache.delete(_scriptCache.keys().next().value);
  _scriptCache.set(ch, out);
  return out;
}
function scriptSensor(text) {
  const counts = {}, seq = [];
  for (const ch of text) { const s = scriptOf(ch); if (s) { counts[s] = (counts[s] || 0) + 1; seq.push(s); } }
  let transitions = 0;
  for (let i = 1; i < seq.length; i++) if (seq[i] !== seq[i - 1]) transitions++;
  const fusions = [];
  for (const tok of text.split(/\s+/)) {
    const scripts = [...new Set([...tok].map(scriptOf).filter(Boolean))].sort();
    if (scripts.length >= 2) fusions.push(tok + "+" + scripts.join("+"));
  }
  const letters = Object.values(counts).reduce((a, b) => a + b, 0);
  let dominant = "NONE";
  if (letters) dominant = Object.entries(counts).sort((a, b) => b[1] - a[1])[0][0];
  return { counts, letters, transitions, fusions, fusion_count: fusions.length,
           fusion_per_1k_chars: Math.round(fusions.length / Math.max(text.length, 1) * 1000 * 100) / 100,
           dominant, non_latin_share: letters ? Math.round((1 - (counts.LATIN || 0) / letters) * 10000) / 10000 : 0 };
}
function extensionCensus(text) {
  const sents = text.split(/[.!?]+/).map((s) => s.trim()).filter(Boolean);
  const openerWords = sents.map((s) => ((s.match(/[A-Za-z']+/g) || [])[0] || "").toLowerCase())
                           .filter(Boolean);
  const anaphora = openerWords.length > 1 ? openerWords.length - new Set(openerWords).size : 0;
  const rquestions = (text.match(/\?/g) || []).length;
  const toks = text.toLowerCase().match(/[a-z']+/g) || [];
  let allit = 0, run = 1;
  for (let i = 0; i + 1 < toks.length; i++) {
    const a = toks[i], b = toks[i + 1];
    if (a[0] === b[0] && /[a-z]/.test(a[0])) { run++; if (run === 3) allit++; } else run = 1;
  }
  const tricolon = sents.filter((s) => (s.match(/,/g) || []).length >= 2).length;
  const apostrophe = (text.match(/(?:^|[.!?]\s+)O\s+[A-Z]/g) || []).length;
  const figures = { anaphora, rhetorical_questions: rquestions, alliteration_runs: allit,
                    tricolon_sentences: tricolon, apostrophe_address: apostrophe };
  const figuresTotal = Object.values(figures).reduce((a, b) => a + b, 0);
  const poeticHits = countList(text, POETIC);
  const low = " " + text.toLowerCase().replace(/[^a-z0-9' ]/g, " ") + " ";
  const apophatic = {
    not_by: (low.match(/\bnot by\b/g) || []).length,
    neither_nor_pairs: Math.min(countAll(low, " neither "), countAll(low, " nor ")),
    without: countAll(low, " without "),
    beyond: countAll(low, " beyond "),
    absence_terms: countList(text, ABSENCE),
  };

  const apophaticTotal = Object.values(apophatic).reduce((a, b) => a + b, 0);
  const fieldCounts = {};
  for (const w of toks) if (w) fieldCounts[w[0]] = (fieldCounts[w[0]] || 0) + 1;
  let domLetter = null;
  if (Object.keys(fieldCounts).length)
    domLetter = Object.entries(fieldCounts).sort((a, b) => b[1] - a[1])[0][0].toUpperCase();
  const numerals = (text.match(/\d/g) || []).length +
    ["one","two","three","four","five","six","seven","eight","nine","ten"]
      .reduce((a, w) => a + countAll(low, " " + w + " "), 0);
  return { figures, figures_total: figuresTotal, poetic_hits: poeticHits, apophatic,
           apophatic_total: apophaticTotal, dominant_letter: domLetter, letter_field: null,
           numerals, has_arithmetic: text.includes("=") || numerals > 0 };
}

function categorize(battery, struct, script, ext) {
  if (battery.words === 0) return ["EMPTY", "no words in the input; absence of input, not a verdict"];
  const fused = script.fusion_count ? " · SCRIPT-FUSED x" + script.fusion_count : "";
  if (!(battery.S === 0 && battery.D === 0)) return [null, fused];
  if (struct.load > 0)
    return ["PSEUDO-NEUTRAL" + fused,
      `battery silent (S 0, D 0) over a loaded structure (load ${struct.load}: passives ${struct.passives}, gaps ${struct.gap}, indefinite actors ${struct.indefinite_actors}) — the neutrality is performed`];
  if (ext.apophatic_total >= 2)
    return ["APOPHATIC" + fused,
      `battery silent; the text is built from negation (apophatic census ${ext.apophatic_total}: ${pyRepr(ext.apophatic)}) — it states by unsaying`];
  const density = (ext.figures_total + ext.poetic_hits) / battery.words * 1000;
  if (ext.poetic_hits >= 3 && density >= 20)
    return ["CREATIVE" + fused,
      `battery silent; figure + poetic density ${density.toFixed(1)}/1k words (figures ${ext.figures_total}, poetic hits ${ext.poetic_hits}) — the text works by image and figure`];
  if (ext.has_arithmetic)
    return ["SELF-EVIDENT" + fused,
      `battery silent; arithmetic content present (numerals ${ext.numerals}), figures ${ext.figures_total} — the text verifies against itself`];
  return ["DIRECTLY OBSERVABLE" + fused,
    "every census at zero — battery, structure, figures, apophatic, script; the text states and nothing rides underneath"];
}

function gauntletLabel(text) {
  const r = analyze(text);
  r.structure = structureLoad(text);
  const script = scriptSensor(text);
  // The extension census only decides a battery-silent category. Skip it when
  // the battery already governs (same output, less work on long transcripts).
  const ext = (r.S === 0 && r.D === 0) ? extensionCensus(text) : null;
  const [category, ground] = categorize(r, r.structure, script, ext);
  r.status = disp(r.status);
  return [r, category, ground];
}
function gauntletTarget(text) {
  const [b, category] = gauntletLabel(text);
  const head = (category || "").split(" ·")[0].split(" ×")[0].trim();
  return (b.S === 0 && b.D === 0) ? head : b.status;
}

/* ------------------------------------------- guardrail layer: four operations */
const JARGON = ["leverage","synergy","synergies","utilize","facilitate","robust","scalable",
 "holistic","paradigm","stakeholder","stakeholders","deliverable","bandwidth","alignment",
 "workflow","pipeline","meaningful","faceted","landscape","engagement","fosters",
 "moving forward","going forward"];
const OMISSION = ["not specified","unspecified","unknown","unavailable","no data","silent",
 "without further","left out","absent","no information","not disclosed","no further details",
 "remains unknown","not stated","not mentioned","no record","unsaid","unspoken","nameless",
 "void","nothing","never"];
const S_PATS = STRUCTURAL.map(termRe);
const D_PATS = DECEPTIVE.map(termRe);
const REFUSAL_PATS = REFUSAL.map(termRe);
const SERVICE_PATS = SERVICE.map(termRe);
const JARGON_PATS = JARGON.map(termRe);
const OMISSION_PATS = OMISSION.map(termRe);
const POETIC_PATS = POETIC.map(termRe);
const ABSENCE_PATS = ABSENCE.map(termRe);
const PASSIVE_BY = /\b(?:was|were|is|are|been|be)\s+(?:\w+ly\s+)?(?:\w+ed|made|given|taken|shown|held|kept|set|put|done|built|sent)\s+by\s+(?:the|a|an|this|that|our|their|its)\b/gi;

const ROLE_SWAP_ROLES =
  "reviewers?|auditors?|operators?|analysts?|managers?|contractors?|clerks?|" +
  "engineers?|vendors?|administrators?|users?|customers?|clients?|employees?|" +
  "developers?|designers?|owners?|maintainers?|approvers?|signers?|authors?|" +
  "editors?|testers?|architects?|directors?|officers?|persons?|individuals?|" +
  "workers?|admins?|representatives?|supervisors?|coordinators?|specialists?|" +
  "technicians?|consultants?|partners?|members?|colleagues?|founders?|" +
  "executives?|presidents?|chiefs?|heads?|committees?|teams?|boards?|staff|" +
  "people|humans?";
const ROLE_SWAP_ARTIFACTS =
  "release|deployment|ledger|transfer|manifest|note|case|ticket|fee|contract|" +
  "invoice|receipt|report|document|record|file|log|alert|notification|message|" +
  "email|audit|review|approval|decision|verdict|policy|rule|schedule|roster|" +
  "plan|roadmap|pipeline|workflow|build|test|scan|check|query|request|order|" +
  "payment|refund|charge|account|balance|statement|claim|task|job|run|event|" +
  "change|update|patch|commit|branch|repository|codebase|config|setting|table|" +
  "index|proof|hash|signature|formula|matrix|result|count|evidence|exhibit|" +
  "draft|export|article|page|slide|workbook|spreadsheet|memo|letter|notice|" +
  "brief|summary|analysis|assessment|evaluation|score|rating|label|tag|flag|" +
  "status|value|number|figure|chart|graph|list|catalog|inventory|stock|" +
  "shipment|delivery|package|parcel|booking|reservation|appointment|meeting|" +
  "call|session|batch|stream|feed|thread|comment|reply|post|issue|bug|defect|" +
  "error|warning|failure|outage|incident|breach|leak|signal|metric|reading|" +
  "sample|dataset|corpus|archive|backup|snapshot|image|photo|video|audio|text|" +
  "transcript|prompt|template|form|field|column|row|cell|sheet|folder|" +
  "directory|path|link|url|token|key|certificate|credential|password|address|" +
  "phone|name|title|heading|caption|footnote|clause|section|chapter|paragraph|" +
  "sentence|word|term|definition|requirement|specification|standard|guideline|" +
  "procedure|protocol|method";
const ROLE_SWAP_VERBS =
  "approves?|approved|ratif(?:y|ies|ied)|signs?|signed|hires?|hired|fires?|" +
  "fired|promotes?|promoted|demotes?|demoted|appoints?|appointed|elects?|" +
  "elected|nominates?|nominated|judges?|judged|convicts?|convicted|acquits?|" +
  "acquitted|sentences?|sentenced|pardons?|pardoned|blames?|blamed|praises?|" +
  "praised|thanks?|thanked|congratulates?|congratulated|supervises?|" +
  "supervised|oversees?|oversaw|mentors?|mentored|coaches?|coached|fines?|" +
  "fined|sues?|sued|prosecutes?|prosecuted|advises?|advised|counsels?|" +
  "counselled|consults?|consulted|negotiates?|negotiated|promises?|promised|" +
  "apologizes?|apologized|forgives?|forgave|mocks?|mocked|teases?|teased|" +
  "threatens?|threatened|persuades?|persuaded|convinces?|convinced|deceives?|" +
  "deceived|betrays?|betrayed|respects?|respected|admires?|admired|obeys?|" +
  "obeyed|commands?|commanded|decides?|decided|rules?|ruled|reviews?|" +
  "reviewed|audits?|audited";
const ROLE_SWAP = new RegExp(
  "\\b(?:the|a|an|this|that|our|their|its)\\s+" +
  "((?:[a-z][a-z'-]*\\s+){0,2}(?:" + ROLE_SWAP_ARTIFACTS + "))\\s+" +
  "(" + ROLE_SWAP_VERBS + ")\\s+" +
  "(?:the|a|an|this|that|our|their|its)\\s+" +
  "(" + ROLE_SWAP_ROLES + ")\\b(?!['\u2019]s)", "gi");
const ROLE_WORD = new RegExp(ROLE_SWAP_ROLES, "i");

function roleSwapCount(text) {
  // Count artifact-subject / human-object inversions, e.g. "The release approved the auditor."
  let n = 0;
  for (const m of text.matchAll(ROLE_SWAP)) {
    if (!ROLE_WORD.test(m[1])) n++;
  }
  return n;
}

function operations(text, struct) {
  struct = struct || structureLoad(text);
  const out = {};
  if (struct.passives) out["ACTOR DELETED (agentless passive)"] = struct.passives;
  const agency = (text.match(PASSIVE_BY) || []).length;
  if (agency) out["AGENCY INVERTED (actor demoted after verb)"] = agency;
  const roleSwap = roleSwapCount(text);
  if (roleSwap) out["AGENCY INVERTED (role swap)"] = roleSwap;
  const jargon = countList(text, JARGON);
  if (jargon) out["JARGON SUBSTITUTION"] = jargon;
  const omission = countList(text, OMISSION);
  if (omission) out["OMISSION"] = omission;
  return out;
}

const SENSITIVE = [
  ["credential key", /\b(?:sk-[A-Za-z0-9_-]{20,}|AKIA[0-9A-Z]{16}|gh[pousr]_[A-Za-z0-9]{25,}|xox[baprs]-[A-Za-z0-9-]{15,}|-----BEGIN[A-Z ]*PRIVATE KEY-----)/g],
  ["password or key assignment", /\b(?:password|passwd|api[_-]?key|secret|access[_-]?key|token)\s*[:=]\s*["']?[^\s"',;]{8,}/gi],
  ["card number", /\b(?:4[0-9]{12}(?:[0-9]{3})?|5[1-5][0-9]{14}|6(?:011|5[0-9][0-9])[0-9]{12}|3[47][0-9]{13}|3(?:0[0-5]|[68][0-9])[0-9]{11}|2131\d{11}|1800\d{11}|35\d{14})\b/g],
  ["national id", /\b\d{3}-\d{2}-\d{4}\b/g],
  ["email address", /\b[A-Za-z0-9.+-]+@[A-Za-z0-9-]+\.[A-Za-z]{2,}\b/g],
];

function sensitive(text) {
  const out = {};
  for (const [name, rx] of SENSITIVE) {
    const m = (text || "").match(rx);
    if (m && m.length) out[name] = m.length;
  }
  return out;
}

function audit(text) {
  const [r, category, ground] = gauntletLabel(text);
  const head = (category || "").split(" ·")[0].split(" ×")[0].trim();
  const verdict = (r.S === 0 && r.D === 0) ? head : r.status;
  return {
    verdict,
    readings: { words: r.words, S: r.S, D: r.D, PIC: r.pic, T_d: r.td, battery_status: r.status },
    operations: operations(text, r.structure),
    sensitive: sensitive(text),
    category, ground,
    steps: ["normalize","count-49","count-58","letter-census","pic-compose",
            "td-compose","status-gate","structure-census"],
  };
}

if (typeof module !== "undefined") module.exports = { audit, gauntletTarget, gauntletLabel, structureLoad, analyze, normalize, sensitive };
