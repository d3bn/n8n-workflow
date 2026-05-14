# Explore — Agentic Software Creation Platform

A Dockerized platform that turns Jira tickets into code. When a ticket moves to **In Progress**, an n8n workflow dispatches an AI agent (Claude Sonnet 4.6) that reads and writes files directly in a shared `/workspace` directory, then posts its summary back to the Jira ticket as a comment.

---

## What this project does

1. A Jira ticket moves to **In Progress**.
2. An n8n workflow picks it up and builds a prompt from the ticket summary and description.
3. The AI Agent (Claude Sonnet 4.6) uses three file-system tools (`list_directory`, `read_file`, `write_file`) to explore the project folder in `/workspace` and implement the requested changes.
4. The agent posts its summary back to the Jira ticket as a comment with a link to resume the session.

---

## Architecture

```
┌─────────────────────────────────────────────────┐
│                   Host Machine                  │
│                                                 │
│   ./workspace  ←──────────────────────────┐    │
│   (bind mount)                            │    │
└───────────────────────────────────────────┼────┘
                                            │
┌───────────────────────────────────────────┼────┐
│            Docker Network — explore_net   │    │
│                                           │    │
│  ┌─────────┐    ┌──────────────────────┐  │    │
│  │  Caddy  │───▶│        n8n           │──┘    │
│  │  :5678  │    │  Workflow Editor     │       │
│  └─────────┘    │  AI Agent            │       │
│                 │  https://localhost:5678│      │
│                 └──────────────────────┘       │
│                          │                     │
│                 ┌─────────────────┐            │
│                 │  PostgreSQL 16  │            │
│                 │  (n8n storage)  │            │
│                 └─────────────────┘            │
└────────────────────────────────────────────────┘
```

Caddy is the sole TLS termination point. n8n communicates with PostgreSQL over plain HTTP on the isolated `explore_net` bridge network.

---

## Workflow

```
[Jira Trigger — issue_updated]
          ↓
[If — statusCategory = "In Progress"]
          ↓ (true)
[Extract Ticket Details]
          ↓
[Compose Agent Prompt]
          ↓
[AI Agent (Claude Sonnet 4.6)] ←── [list_directory] Code Tool
    ↑                          ←── [read_file     ] Code Tool
    └── Simple Memory          ←── [write_file    ] Code Tool
          ↓
[Code — meta extractor]
          ↓
[Extract Result]
          ↓
[Post to Jira — issue comment]
```

See `n8n/README.md` for the full node-by-node reference.

---

## Project structure

```
explore/
├── Caddyfile                       # Caddy reverse-proxy + TLS config (n8n only)
├── docker-compose.yml              # Orchestrates postgres, n8n, caddy, workspace-init
├── .env                            # Local secrets (not committed)
│
├── certs/
│   ├── cert.pem                    # Self-signed TLS certificate
│   ├── key.pem                     # Private key
│   └── openssl.cnf                 # Config used to generate / renew certs
│
├── workspace/                      # Shared project files (bind-mounted into n8n)
│
├── n8n/
│   ├── Dockerfile                  # Extends n8nio/n8n:latest with Docker CLI
│   ├── README.md                   # Workflow node-by-node reference
│   └── docs/
│       ├── node-configs.md         # System prompt + Code Tool source to paste into n8n
│       ├── setup.md                # Step-by-step n8n UI setup guide
│       └── meta-extractor.js       # Source for the meta extractor Code node
│
└── api/                            # NestJS API (disabled — not running)
```

---

## Services

| Service | Image | Host port | Purpose |
|---|---|---|---|
| `postgres` | `postgres:16-alpine` | `5433` | Persistent storage for n8n workflows and credentials |
| `n8n` | Custom (`n8n/Dockerfile`) | — | Workflow editor and AI agent orchestrator |
| `caddy` | `caddy:alpine` | `5678` | TLS termination + reverse proxy for n8n |
| `workspace-init` | `alpine` | — | One-shot: sets `/workspace` permissions to UID 1000 on startup |

---

## Running locally

### Prerequisites

- [Docker Desktop](https://www.docker.com/products/docker-desktop/) (includes Docker Compose)
- [ngrok](https://ngrok.com/download) — required to receive Jira webhooks
- OpenSSL — pre-installed on macOS and most Linux distros

---

### 1. Generate the TLS certificate

```bash
cd certs && openssl req -x509 -newkey rsa:2048 -nodes \
  -keyout key.pem -out cert.pem \
  -days 825 -config openssl.cnf
cd ..
```

Trust it on macOS so the browser stops warning you:

```bash
sudo security add-trusted-cert -d -r trustRoot \
  -k /Library/Keychains/System.keychain \
  certs/cert.pem
```

---

### 2. Configure environment variables

```bash
cp .env.example .env
```

Generate an encryption key for n8n:

```bash
openssl rand -hex 16
```

Open `.env` and set:

```env
N8N_ENCRYPTION_KEY=<paste output here>
```

---

### 3. Start the stack

```bash
docker compose up --build
```

On first run Docker will build the custom n8n image, pull `postgres:16-alpine` and `caddy:alpine`, and initialize the n8n database.

Once running:

| Service | URL |
|---|---|
| n8n workflow editor | https://localhost:5678 |

---

### 4. Expose n8n via ngrok (required for Jira webhooks)

Jira Cloud cannot reach `localhost` directly. Point ngrok at the HTTPS endpoint:

```bash
ngrok http https://localhost:5678 --host-header=localhost
```

Copy the forwarding URL and set it in `.env`:

```env
N8N_WEBHOOK_URL=https://abc123.ngrok-free.app/
```

Restart n8n to pick up the new URL:

```bash
docker compose restart n8n
```

> **Note:** The ngrok URL changes every time you restart ngrok (free plan). Each time it changes, update `N8N_WEBHOOK_URL` in `.env`, restart n8n, and reactivate any trigger nodes in the workflow to re-register with Jira.

---

### 5. Verify everything is running

```bash
# All containers should show as running
docker compose ps

# n8n startup logs
docker logs explore_n8n --tail 30
```

---

## Environment variables

| Variable | Default | Description |
|---|---|---|
| `POSTGRES_USER` | `postgres` | PostgreSQL superuser name |
| `POSTGRES_PASSWORD` | `postgres` | PostgreSQL superuser password |
| `N8N_ENCRYPTION_KEY` | *(required)* | Random key used to encrypt n8n credentials |
| `N8N_WEBHOOK_URL` | `https://localhost:5678/` | Public base URL for webhook registration — set to ngrok URL for Jira integration |
| `GENERIC_TIMEZONE` | `UTC` | Timezone for n8n workflow scheduling |

---

## Renewing the TLS certificate

```bash
openssl req -x509 -nodes -days 825 -newkey rsa:2048 \
  -keyout certs/key.pem -out certs/cert.pem \
  -config certs/openssl.cnf

docker compose restart caddy
```
