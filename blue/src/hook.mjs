// Normalise agent-hook payloads (Cursor, Claude Code style, or plain JSON) into Blue actions
// and render decisions back in the host's expected format.
//
// Field names differ between hosts and versions; this reader is deliberately tolerant and is
// covered by fixtures, not by a live integration. Confirm against your host before wiring.

const SHELL_TOOLS = /^(?:bash|shell|run_?terminal(?:_?cmd)?|terminal|exec|execute)$/i;

function pick(obj, keys) {
  for (const k of keys) if (obj && obj[k] !== undefined && obj[k] !== null) return obj[k];
  return undefined;
}

export function actionFromHook(payload) {
  const p = payload && typeof payload === 'object' ? payload : {};
  const input = pick(p, ['tool_input', 'toolInput', 'arguments', 'args', 'input']) ?? {};
  const inObj = input && typeof input === 'object' ? input : { value: input };
  const cwd = pick(p, ['cwd', 'working_directory', 'workingDirectory']) ?? inObj.cwd;
  let tool = pick(p, ['tool_name', 'toolName', 'tool']);
  const server = pick(p, ['server', 'namespace']);
  const command = pick(p, ['command']) ?? inObj.command;

  if (typeof command === 'string' && (!tool || SHELL_TOOLS.test(String(tool)))) {
    return { kind: 'shell', command, ...(cwd ? { cwd } : {}) };
  }
  if (tool && /^mcp__/.test(tool)) tool = tool.replace(/^mcp__/, '').replace(/__/g, '.');
  if (tool && server && !String(tool).startsWith(`${server}.`)) tool = `${server}.${tool}`;
  // Dynamic-tool wrappers: { namespace, toolName, arguments }
  const inner = pick(p, ['toolName']) && pick(p, ['namespace']) ? `${p.namespace}.${p.toolName}` : null;
  return {
    kind: 'tool',
    tool: String(inner || tool || 'unknown'),
    args: inObj,
    ...(cwd ? { cwd } : {}),
    ...(typeof inObj.command === 'string' ? { command: inObj.command } : {}),
  };
}

export function renderHook(format, result, { gateAs = 'deny' } = {}) {
  const summary = `Royle Blue: ${result.decision.toUpperCase()}${
    result.needs.length ? ` (needs ${result.needs.map((n) => n.scope).join(', ')})` : ''
  }`;
  const detail = result.hits.map((h) => `${h.rule}: ${h.message}`).join(' | ');
  if (format === 'cursor') {
    const permission = result.decision === 'allow' ? 'allow' : result.decision === 'gate' && gateAs === 'ask' ? 'ask' : 'deny';
    const msg = `${summary}. ${detail}`.trim();
    return { stdout: JSON.stringify({ permission, user_message: msg, userMessage: msg, agent_message: msg, agentMessage: msg }) + '\n', stderr: '', code: 0 };
  }
  if (format === 'claude') {
    if (result.decision === 'allow') return { stdout: '', stderr: '', code: 0 };
    return { stdout: '', stderr: `${summary}. ${detail}\n`, code: 2 };
  }
  return { stdout: JSON.stringify(result) + '\n', stderr: '', code: result.decision === 'allow' ? 0 : result.decision === 'gate' ? 2 : 3 };
}
