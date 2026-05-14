# Setting Up the AI Agent Workflow in n8n

Step-by-step guide to configure the full Jira-to-AI-Agent workflow in n8n.

> All code and content to paste into nodes is in `node-configs.md` (same folder).

---

## Prerequisites

- n8n is running via Docker Compose (`docker compose up -d`)
- The n8n editor is accessible at `https://localhost:5678`
- Jira Cloud and Anthropic API credentials are already added in n8n

---

## Step 1 — Jira Trigger node

1. Add a **Jira Trigger** node to the canvas.
2. Select your Jira Cloud credential.
3. Set **Events** to `issue_updated`.
4. Register the webhook URL in Jira — see `n8n/README.md` → **Registering the webhook in Jira**.

---

## Step 2 — If node (status filter)

1. Add an **If** node after the Jira Trigger.
2. Add one condition:

| Field | Value |
|---|---|
| **Value 1** | `={{ $json.issue.fields.statusCategory.name }}` |
| **Operation** | `equals` |
| **Value 2** | `In Progress` |

- **True branch** → continues to the agent
- **False branch** → drops silently (no connection needed)

---

## Step 3 — Extract Ticket Details node

1. Add a **Set** node on the true branch of the If node.
2. Add four fields:

| Name | Value |
|---|---|
| `ticketKey` | `={{ $json.issue.key }}` |
| `ticketSummary` | `={{ $json.issue.fields.summary }}` |
| `ticketDescription` | `={{ $json.issue.fields.description }}` |
| `issue.id` | `={{ $json.issue.id }}` |

---

## Step 4 — Compose Agent Prompt node

1. Add a **Set** node after Extract Ticket Details.
2. Add three fields:

| Name | Value |
|---|---|
| `chatInput` | *(see prompt template below)* |
| `ticketKey` | `={{ $json.ticketKey }}` |
| `sessionId` | `={{ $json.issue.id }}` |

**Prompt template** for `chatInput`:

```
=You are working on Jira ticket {{ $json.ticketKey }}.

Task: {{ $json.ticketSummary }}

Details:
{{ $json.ticketDescription }}

Implement the changes described above. Write clean, well-documented code. When finished, provide a summary of what was changed and any notes for the reviewer.
```

---

## Step 5 — AI Agent node

1. Add an **AI Agent** node after Compose Agent Prompt.
2. Set **Agent** to `Tools Agent`.
3. Under **Options**, set **Max Iterations** to `30`.
4. Paste the system prompt from `node-configs.md` → **Section 1** into the **System Message** field.

### Sub-nodes to connect

**Anthropic Chat Model** (language model input):

| Field | Value |
|---|---|
| Model | `claude-sonnet-4-6` |

> **Alternative:** A **Google Gemini Chat Model** node can be swapped in instead. Disable the Anthropic node, enable the Gemini node, and connect it to the AI Agent's language model input.

**Simple Memory** (memory input):

| Field | Value |
|---|---|
| Context Window Length | `10` |

---

## Step 6 — Three Code Tool nodes

For each tool, click **+** on the AI Agent's **Tools** connector, add a **Code Tool**, and fill in the fields from `node-configs.md` → Sections 2, 3, and 4:

| Node name | Tool name | Section in node-configs.md |
|---|---|---|
| Code Tool - Listing | `list_directory` | Section 2 |
| Code Tool - Read | `read_file` | Section 3 |
| Code Tool - Write | `write_file` | Section 4 |

---

## Step 7 — Code node (meta extractor)

1. Add a **Code** node after the AI Agent.
2. Set **Mode** to `Run Once for All Items`.
3. Paste the full contents of `meta-extractor.js` (same folder) into the code editor.

Output:

| Property | Description |
|---|---|
| `ticketKey` | Jira ticket key from the `<meta>` block |
| `sessionId` | Falls back to `$execution.id` if not in agent output |
| `summary` | Agent's full markdown summary |

---

## Step 8 — Extract Result node

1. Add a **Set** node after the Code node.
2. Add three fields:

| Name | Value |
|---|---|
| `agentResult` | `={{ $json.summary }}` |
| `sessionId` | `={{ $('New Jira Issue Created').item.json.issue.id }}` |
| `ticketKey` | `={{ $('Compose Agent Prompt').item.json.ticketKey }}` |

---

## Step 9 — Post to Jira node

1. Add a **Jira** node after Extract Result.
2. Configure it:

| Field | Value |
|---|---|
| **Resource** | `Issue Comment` |
| **Operation** | `Create` |
| **Issue Key** | `={{ $json.ticketKey }}` |
| **Options → Wiki Markup** | enabled |

**Comment body:**

```
*AI Agent completed work on {{ $json.ticketKey }}*

{{ $json.agentResult }}
```

---

## Final workflow

```
[Jira Trigger — issue_updated]
          ↓
[If — statusCategory = "In Progress"]
          ↓ (true)
[Extract Ticket Details]
          ↓
[Compose Agent Prompt]
          ↓
[AI Agent (Claude Sonnet 4.6)] ←── [Code Tool - Listing]
    ↑                          ←── [Code Tool - Read   ]
    └── Simple Memory          ←── [Code Tool - Write  ]
          ↓
[Code — meta extractor]
          ↓
[Extract Result]
          ↓
[Post to Jira — issue comment]
```

---

## Troubleshooting

| Error | Cause | Fix |
|---|---|---|
| `Module 'fs' is disallowed` | Built-in modules blocked | Ensure `NODE_FUNCTION_ALLOW_BUILTIN=fs,path` is set in the n8n container environment, then `docker compose restart n8n` |
| `Unexpected token '/', "..." is not valid JSON` | Agent sent a bare path string | Both `list_directory` and `read_file` handle this with a `try/catch` fallback — ensure you are using the latest code from `node-configs.md` |
| `filePath is required. Received keys: ...` | Agent used an unexpected key name | The error shows the actual keys received — check the agent output and update the alias list in `write_file` if needed |
| `Path must be inside /workspace/` | Agent tried to access an out-of-scope path | Verify the system prompt is correctly pasted into the AI Agent's System Message field |
| `ENOENT: no such file or directory` | Path does not exist | Ensure the agent calls `list_directory` first — check the system prompt is applied |
| `Max iterations reached` | Agent ran out of cycles | AI Agent node → **Options** → **Max Iterations** → `30` |
