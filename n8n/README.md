# n8n Workflow — Jira-to-AI Agent

Automatically picks up new Jira tickets, runs an AI coding agent against the shared `/workspace` filesystem, and posts the result back to the ticket as a comment.

---

## Workflow overview

```
[Jira Trigger]
      ↓
[If — filter "In Progress"]
      ↓ (true)
[Extract Ticket Details]
      ↓
[Compose Agent Prompt]
      ↓
[AI Agent] ←── [Anthropic Claude Sonnet 4.6]
    ↑               ←── [Simple Memory]
    ├── [Code Tool — list_directory]
    ├── [Code Tool — read_file]
    └── [Code Tool — write_file]
      ↓
[Code in JavaScript — meta extractor]
      ↓
[Extract Result]
      ↓
[Post to Jira — issue comment]
```

---

## Node reference

### 1. New Jira Issue Created — `jiraTrigger`

Fires on `jira:issue_updated` events from your Jira Cloud project via webhook.

> **Note:** The trigger is set to `issue_updated` — the **If** node downstream filters for only tickets that enter "In Progress" status, so the agent only runs when a ticket is actively picked up.

#### Registering the webhook in Jira

Jira Cloud must be able to reach your n8n instance over the internet. n8n runs locally on `https://localhost:5678`, which Jira cannot reach directly. You have two options:

**Option A — Custom domain (production)**

Point a public domain or subdomain (e.g. `n8n.yourdomain.com`) at your server and configure it in `docker-compose.yml`:

```env
N8N_HOST=n8n.yourdomain.com
WEBHOOK_URL=https://n8n.yourdomain.com/
N8N_EDITOR_BASE_URL=https://n8n.yourdomain.com
```

**Option B — ngrok (local development)**

Expose your local n8n port temporarily:

```bash
ngrok http 5678
```

Copy the `https://` forwarding URL ngrok prints (e.g. `https://abc123.ngrok-free.app`) and set it as your webhook base URL in n8n's environment:

```env
WEBHOOK_URL=https://abc123.ngrok-free.app/
```

Then restart: `docker compose restart n8n`

#### Adding the webhook in Jira

Once n8n is reachable:

1. In n8n, open the **New Jira Issue Created** trigger node and copy the **Webhook URL** shown at the top of the panel.
2. In Jira Cloud, go to **Settings → System → WebHooks** (requires admin access).
3. Click **Create a WebHook**.
4. Paste the n8n webhook URL into the **URL** field.
5. Under **Issue**, check **updated** (matches the `jira:issue_updated` event this trigger listens for).
6. Optionally add a JQL filter (e.g. `project = KAN`) to limit which projects fire the webhook.
7. Click **Create**.

Jira will now POST to n8n every time an issue is updated in the selected project.

---

### 2. If — status filter

Passes the item downstream only when:

```
issue.fields.statusCategory.name  equals  "In Progress"
```

Items that don't match are dropped silently.

---

### 3. Extract Ticket Details — `set`

Pulls three fields from the Jira webhook payload:

| Output field | Source expression |
|---|---|
| `ticketKey` | `{{ $json.issue.key }}` |
| `ticketSummary` | `{{ $json.issue.fields.summary }}` |
| `ticketDescription` | `{{ $json.issue.fields.description }}` |
| `issue.id` | `{{ $json.issue.id }}` |

---

### 4. Compose Agent Prompt — `set`

Builds the `chatInput` string that is fed to the AI Agent:

```
You are working on Jira ticket {{ ticketKey }}.

Task: {{ ticketSummary }}

Details:
{{ ticketDescription }}

Implement the changes described above. Write clean, well-documented code.
When finished, provide a summary of what was changed and any notes for the reviewer.
```

Also carries `ticketKey` and `sessionId` (set to `issue.id`) forward.

---

### 5. AI Agent — `@n8n/n8n-nodes-langchain.agent`

**Type:** Tools Agent  
**Model:** Claude Sonnet 4.6 (via Anthropic Chat Model sub-node)  
**Memory:** Simple Memory — 10-message context window  
**Max Iterations:** 30

> **Alternative model:** A **Google Gemini Chat Model** node is present in the workflow but **disabled**. To switch to Gemini, disable the Anthropic Chat Model node, enable the Google Gemini Chat Model node, and connect it to the AI Agent's language model input.

#### System prompt (set in Options → System Message)

```
You are a software development agent with access to three tools:

- list_directory  → list files and folders in a path
- read_file       → read the full content of a file
- write_file      → write or overwrite a file with new content

## Workspace

All project files live under /workspace/<project-folder>/.
Always use absolute paths starting with /workspace/.

## Workflow for every task

1. Identify the Jira ticket key from the task (e.g. KAN-39, PROJ-12).
2. Call list_directory ONCE on the top-level project folder only.
3. Call read_file ONLY on files directly relevant to the task. Do not read files speculatively.
4. Reason about what needs to change.
5. Call write_file for each file you create or modify.
   - Always write the FULL file content, never a partial diff.
6. End your response with a summary followed by this exact metadata block:

<meta>{"ticketKey":"<the Jira ticket key>"}</meta>

## Rules

- Never access paths outside /workspace/.
- Never touch dot-directories (.git, .n8n, node_modules).
- For modifications: read the file first, then write the complete updated version.
- Do NOT recursively list subdirectories unless the task explicitly requires it.
- Do NOT read files that are not needed to complete the task.
- Complete the task in as few tool calls as possible.
- The <meta> block is REQUIRED at the end of every response. Never omit it.
```

---

### 5a. Code Tool — `list_directory`

Connected to the AI Agent's **Tools** connector.

**Description:** `List files and folders in a directory. Send JSON: {"dirPath":"/workspace/<path>"}`

```js
const fs = require('fs');
let dirPath;
try { dirPath = JSON.parse(query).dirPath; } catch { dirPath = query.trim(); }
if (!dirPath.startsWith('/workspace/')) throw new Error('Path must be inside /workspace/');
const entries = fs.readdirSync(dirPath, { withFileTypes: true });
return JSON.stringify(entries.map(e => ({
  name: e.name,
  type: e.isDirectory() ? 'directory' : 'file',
  path: dirPath.replace(/\/$/, '') + '/' + e.name,
})));
```

> The `try/catch` handles both `{"dirPath":"..."}` JSON and bare path strings — the LLM sometimes sends either format.

---

### 5b. Code Tool — `read_file`

**Description:** `Read the full contents of a file. Send JSON: {"filePath":"/workspace/<path>"}`

```js
const fs = require('fs');
let filePath;
try { filePath = JSON.parse(query).filePath; } catch { filePath = query.trim(); }
if (!filePath.startsWith('/workspace/')) throw new Error('Path must be inside /workspace/');
return fs.readFileSync(filePath, 'utf8');
```

---

### 5c. Code Tool — `write_file`

**Description:** `Write or overwrite a file with new content. Send JSON: {"filePath":"/workspace/<path>","content":"<full content>"}`

```js
const fs   = require('fs');
const path = require('path');
let parsed;
try { parsed = JSON.parse(query); } catch { parsed = {}; }
const filePath = parsed.filePath ?? parsed.path ?? parsed.file_path ?? parsed.file ?? parsed.filename ?? null;
const content  = parsed.content  ?? parsed.fileContent ?? parsed.text ?? parsed.body ?? '';
if (!filePath) throw new Error(`filePath is required. Received keys: ${Object.keys(parsed).join(', ')} — raw: ${query.slice(0, 200)}`);
if (!filePath.startsWith('/workspace/')) throw new Error('Path must be inside /workspace/');
fs.mkdirSync(path.dirname(filePath), { recursive: true });
fs.writeFileSync(filePath, content, 'utf8');
return `Written: ${filePath}`;
```

---

### 6. Code in JavaScript — meta extractor

Runs after the AI Agent. Full source is in `docs/meta-extractor.js`.

Reads `$input.first().json.output` and extracts:

| Output field | Description |
|---|---|
| `ticketKey` | Parsed from the `<meta>{"ticketKey":"..."}` block the agent appends |
| `sessionId` | Falls back to `$execution.id` if not present in the agent output |
| `summary` | Everything in the agent output before the `<meta>` block |

---

### 7. Extract Result — `set`

Maps the meta extractor output into the shape expected by the Jira node:

| Output field | Source |
|---|---|
| `agentResult` | `{{ $json.summary }}` |
| `sessionId` | `{{ $('New Jira Issue Created').item.json.issue.id }}` |
| `ticketKey` | `{{ $('Compose Agent Prompt').item.json.ticketKey }}` |

---

### 8. Post to Jira — `jira` (issueComment)

Posts the agent's summary as a comment on the originating ticket:

```
*AI Agent completed work on {{ ticketKey }}*

{{ agentResult }}
```

Uses **Wiki Markup** format.

---

## Credentials required

| Credential | Node(s) |
|---|---|
| Jira Software Cloud API | New Jira Issue Created, Post to Jira |
| Anthropic API | Anthropic Chat Model |

---

## Environment requirements

The n8n container must have these environment variables set (already in `docker-compose.yml`):

```env
NODE_FUNCTION_ALLOW_BUILTIN=fs,path
N8N_RUNNERS_ENABLED=true
```

The `/workspace` volume must be mounted and writable by UID 1000 (handled by the `workspace-init` service on startup).

---

## Troubleshooting

| Error | Cause | Fix |
|---|---|---|
| `Module 'fs' is disallowed` | Built-in modules blocked | Verify `NODE_FUNCTION_ALLOW_BUILTIN=fs,path` is set, then `docker compose restart n8n` |
| `Unexpected token '/', "..." is not valid JSON` | Agent passed bare path to `list_directory` | The `try/catch` in the Code Tool handles this automatically |
| `Path must be inside /workspace/` | Agent attempted an out-of-scope path | Verify the system prompt is set correctly in the AI Agent's System Message field |
| `Max iterations reached` | Agent ran out of cycles | AI Agent node → Options → **Max Iterations** → set to `30` (already set in the exported workflow) |
| `ENOENT: no such file or directory` | Path does not exist | Agent should call `list_directory` first — check the system prompt is applied |
| `ticketKey` is `null` in Jira post | Agent did not append `<meta>` block | Verify the system prompt ends with the `<meta>` requirement; check agent output in execution log |

---

## Files in this folder

| File | Purpose |
|---|---|
| `README.md` | This document — workflow node-by-node reference |
| `Dockerfile` | Extends `n8nio/n8n:latest` with the Docker CLI binary |
| `docs/node-configs.md` | System prompt + all Code Tool source to paste into n8n |
| `docs/setup.md` | Step-by-step n8n UI setup guide |
| `docs/meta-extractor.js` | Source for the **Code in JavaScript** meta extractor node |
