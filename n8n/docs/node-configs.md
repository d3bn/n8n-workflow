# AI Agent Node Configurations

All content in this file is meant to be **pasted directly into n8n**.
Refer to `setup.md` for the step-by-step UI instructions.

---

## Workflow overview

```
[Jira Trigger] → [If] → [Extract Details] → [Compose Prompt]
                                                    ↓
                                             [AI Agent] ←── list_directory (Code Tool)
                                                 ↑      ←── read_file      (Code Tool)
                                           Simple Memory ←── write_file     (Code Tool)
                                                    ↓
                                          [Code — meta extractor]
                                                    ↓
                                           [Extract Result]
                                                    ↓
                                          [Post to Jira]
```

---

## 1. AI Agent — System Message

Paste this into the **System Message** field (AI Agent node → Options → System Message):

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

## 2. Code Tool — `list_directory`

Connect to the AI Agent's **Tools** connector.

| Field | Value |
|---|---|
| Name | `list_directory` |
| Description | `List files and folders in a directory. Send JSON: {"dirPath":"/workspace/<path>"}` |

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

---

## 3. Code Tool — `read_file`

Connect to the AI Agent's **Tools** connector.

| Field | Value |
|---|---|
| Name | `read_file` |
| Description | `Read the full contents of a file. Send JSON: {"filePath":"/workspace/<path>"}` |

```js
const fs = require('fs');
let filePath;
try { filePath = JSON.parse(query).filePath; } catch { filePath = query.trim(); }
if (!filePath.startsWith('/workspace/')) throw new Error('Path must be inside /workspace/');
return fs.readFileSync(filePath, 'utf8');
```

---

## 4. Code Tool — `write_file`

Connect to the AI Agent's **Tools** connector.

| Field | Value |
|---|---|
| Name | `write_file` |
| Description | `Write or overwrite a file with new content. Send JSON: {"filePath":"/workspace/<path>","content":"<full content>"}` |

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

## 5. Code node — meta extractor

Paste the full contents of `meta-extractor.js` (same folder) into a **Code** node placed after the AI Agent.

Set **Mode** to `Run Once for All Items`.

Output shape:

| Property | Type | Description |
|---|---|---|
| `ticketKey` | string \| null | Jira ticket key extracted from `<meta>` block |
| `sessionId` | string | Agent session ID (falls back to `$execution.id`) |
| `summary` | string | Agent's markdown summary (everything before `<meta>`) |

> **Note:** Code Tool nodes use `query` as the input variable. The `fs` and `path`
> modules are available because `NODE_FUNCTION_ALLOW_BUILTIN=fs,path` is set in
> the n8n container environment.
