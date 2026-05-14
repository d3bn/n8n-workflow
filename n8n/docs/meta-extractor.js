// =============================================================================
// n8n Code Node — Agent Meta Extractor
// Mode: Run Once for All Items
//
// Runs after the AI Agent node. Extracts ticketKey, sessionId, and summary
// from the agent's final output so the next node can post to Jira.
//
// Expression reference: https://docs.n8n.io/data/expression-reference/
//
// Built-in variables used in this node:
//
//   $input.first()  → First item entering this node (AI Agent output)
//   $json           → Shorthand for $input.first().json
//   $execution.id   → Current execution ID (fallback sessionId)
// =============================================================================

const content   = $input.first().json.output;
const sessionId = $input.first().json.sessionId ?? $execution.id;

function tryParseJSON(str) {
  try { return JSON.parse(str); }
  catch { return null; }
}

// ticketKey — extracted from the required <meta> block the agent appends:
//   <meta>{"ticketKey":"KAN-39"}</meta>
const metaMatch = content.match(/<meta>([\s\S]*?)<\/meta>/);
const ticketKey = metaMatch ? (tryParseJSON(metaMatch[1])?.ticketKey ?? null) : null;

// summary — everything before the <meta> block (strip trailing whitespace).
const metaIndex = metaMatch ? content.lastIndexOf('<meta>') : content.length;
const summary   = content.slice(0, metaIndex).trim();

return [{ json: { ticketKey, sessionId, summary } }];
