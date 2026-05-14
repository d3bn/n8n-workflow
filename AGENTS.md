---
context_version: "2.1"
platform: "Explore"
last_updated: "2026-05-13"
intended_consumers:
  - ai-agents
  - llm-workflows
  - github-copilot
  - gemini
  - claude
scope: "Agentic software creation platform — n8n + Workspace edition"
primary_language: "TypeScript"
runtime: "Docker Compose"
---

# AGENTS — Explore Platform

> **Purpose of this document:** Provide every AI agent, LLM, or IDE assistant working with this project enough information to plan and execute tasks correctly — without reading source code. All facts here are derived directly from the current source files.

---

## Quick Reference

```
PLATFORM NAME       : Explore
N8N EDITOR URL      : https://localhost:5678
WORKSPACE ROOT      : /workspace   ← shared volume between host and n8n
DATABASE HOST (Internal) : postgres:5432
DATABASE HOST (External) : localhost:5433
CONTAINER RUNTIME   : Docker Compose
```

---

## Critical Rules

### Filesystem rules

- **MUST** read and write project files directly inside `/workspace/`.
- **MUST NOT** access paths outside `/workspace/`.
- **MUST NOT** touch dot-directories (`.git`, `.n8n`, `node_modules`).

---

## 1. System Overview

Explore is a platform for **agentic software creation**.

1. **Trigger:** A Jira ticket moves to "In Progress" — the n8n workflow fires.
2. **Familiarization:** The AI Agent calls `list_directory` and `read_file` Code Tools to understand the project structure.
3. **Execution:** The agent calls `write_file` Code Tools to create or modify files directly in `/workspace`.
4. **Reporting:** The agent appends a `<meta>` block to its output; a downstream Code node extracts the ticket key and summary and posts them back to Jira as a comment.

---

## 2. Workflow Architecture

```
[Jira Trigger]
      ↓
[If — status = "In Progress"]
      ↓
[Extract Ticket Details]
      ↓
[Compose Agent Prompt]
      ↓
[AI Agent (Claude Sonnet 4.6)] ←── [list_directory] (Code Tool)
                                ←── [read_file     ] (Code Tool)
                                ←── [write_file    ] (Code Tool)
      ↓
[Code — meta extractor]
      ↓
[Post to Jira — issue comment]
```

See `n8n/README.md` for the full node-by-node reference.

---

## 3. AI Agent Tools

The AI Agent has three Code Tool nodes attached to its Tools connector. All paths are validated to start with `/workspace/`.

| Tool | Input | Output |
|---|---|---|
| `list_directory` | `{"dirPath":"/workspace/<path>"}` or bare path string | JSON array of `{name, type, path}` |
| `read_file` | `{"filePath":"/workspace/<path>"}` or bare path string | File contents as UTF-8 string |
| `write_file` | `{"filePath":"/workspace/<path>","content":"..."}` | `"Written: <path>"` |

Full tool source is documented in `n8n/docs/agent-system-prompt.md`.

---

## 4. Glossary

| Term | Definition |
|------|-----------|
| **Familiarization** | The agent calls `list_directory` and `read_file` to understand a project before making changes. |
| **Code Tool** | An n8n `toolCode` node attached to the AI Agent's Tools connector. The agent calls it like a function. |
| **`<meta>` block** | A JSON snippet the agent appends to every response: `<meta>{"ticketKey":"KAN-39"}</meta>`. Used by the downstream Code node to route the result. |
| **workspace** | The `/workspace` directory mounted into the n8n container. All project files live here. |
