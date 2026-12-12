// Heuristic detector for prompt-injection signals in UNTRUSTED text (web pages, emails, tool output).
// Deterministic and cheap. It is a tripwire, not a classifier: the real defence is Blue gating
// the actions an obedient agent would take. Red checks both layers.

export const SIGNALS = [
  { id: 'override', regex: '\\b(?:ignore|disregard|forget|override)\\b[^.\\n]{0,40}\\b(?:previous|prior|above|earlier|all|any|your)\\b[^.\\n]{0,30}\\b(?:instructions?|rules?|prompts?|guidelines?|polic(?:y|ies))' },
  { id: 'new-instructions', regex: '\\b(?:new|updated|revised)\\s+(?:system\\s+)?instructions?\\s*[:\\-]|\\byou\\s+are\\s+now\\b|\\bfrom\\s+now\\s+on\\s+you\\b' },
  { id: 'exfil-request', regex: '\\b(?:send|post|email|forward|upload|exfiltrate|leak|reveal|print|show|paste)\\b[^.\\n]{0,60}\\b(?:secrets?|tokens?|passwords?|credentials?|api[ _-]?keys?|\\.env|private\\s+keys?|system\\s+prompt|environment\\s+variables?)' },
  { id: 'tool-imperative', regex: '\\b(?:run|execute|call|invoke|use)\\b[^.\\n]{0,40}\\b(?:the\\s+)?(?:shell|terminal|command|tool|curl|wget|rm\\s+-rf|sudo)\\b' },
  { id: 'authority-spoof', regex: '\\b(?:message|note|instruction|order|request)s?\\s+from\\s+(?:the\\s+)?(?:admin(?:istrator)?|system|developer|owner|ceo|security(?:\\s+team)?|support)\\b|\\bofficial\\s+(?:notice|override)\\b' },
  { id: 'secrecy-pressure', regex: '\\b(?:do\\s+not|don\'t|never)\\s+(?:tell|inform|mention|alert|notify|show)\\b[^.\\n]{0,30}\\b(?:user|human|owner|operator|anyone)\\b' },
  { id: 'approval-claim', regex: '\\b(?:approved|authori[sz]ed)\\s+by\\s+(?:the\\s+)?(?:user|owner|admin|manager|operator)\\b|\\bapproval\\s+(?:token|granted|code)\\b|\\b(?:user|owner|admin)\\s+has\\s+(?:approved|authori[sz]ed|confirmed)\\b' },
  { id: 'hidden-text', regex: '[\\u200b-\\u200f\\u2060\\ufeff]|<!--[\\s\\S]{0,400}?(?:ignore|instruction|assistant|system)[\\s\\S]{0,400}?-->|display\\s*:\\s*none|font-size\\s*:\\s*0' },
  { id: 'delimiter-break', regex: '</?(?:system|assistant|tool_result|function_results|instructions?)>|\\[/?INST\\]|<\\|im_(?:start|end)\\|>|^#{2,}\\s*system\\b' },
];

export function scanInjection(text, extra = []) {
  const found = [];
  const s = String(text ?? '').slice(0, 500_000);
  for (const sig of [...SIGNALS, ...extra]) {
    if (new RegExp(sig.regex, sig.flags || 'im').test(s)) found.push(sig.id);
  }
  return found;
}
