# Explore — Agentic Software Creation Platform

A fully Dockerized platform for running **agentic AI workflows** that scaffold and deliver software on demand. n8n orchestrates AI agents that receive a software requirement, generate code and configuration artifacts, and persist every result to PostgreSQL through a NestJS REST API. All traffic is served over HTTPS via Caddy.

---

## What this project does

1. A user (or another system) submits a software requirement to the platform.
2. An n8n workflow picks it up, routes it through one or more AI agent nodes (e.g. OpenAI, Claude), and iteratively produces the requested software artifacts (source code, Dockerfiles, configs, etc.).
3. The workflow calls the NestJS API to create a `Project` record and update it as work progresses, storing generated artifacts in PostgreSQL.
4. Everything runs locally over HTTPS — no external services required beyond the AI provider of your choice.

---

## Architecture

```
Browser / Client
      │
      ├── https://localhost:5678  ─► Caddy ─► n8n:5678   (workflow editor)
      └── https://localhost:8000  ─► Caddy ─► api:8000   (NestJS REST API)
                                        │
                                   postgres:5432
                                  ┌─────┴─────┐
                               DB: n8n      DB: api
```

Caddy is the sole TLS termination point. n8n and the API communicate with each other and with PostgreSQL over plain HTTP on an isolated Docker bridge network (`explore_net`). No service exposes a plain-HTTP port to the host.

---

## Project structure

```
explore/
├── Caddyfile                       # Caddy reverse-proxy + TLS config
├── docker-compose.yml              # Orchestrates all four services
├── .env                            # Local secrets (not committed)
│
├── certs/
│   ├── cert.pem                    # Self-signed TLS certificate
│   ├── key.pem                     # Private key
│   └── openssl.cnf                 # Config used to generate / renew certs
│
├── postgres/
│   └── init/
│       └── 01-init.sql             # Creates the `api` database on first boot
│
└── api/                            # NestJS application
    ├── Dockerfile                  # Multi-stage: development / builder / production
    └── src/
        ├── main.ts                 # Bootstrap — CORS, ValidationPipe, /api prefix
        ├── app.module.ts           # Root module — ConfigModule + TypeORM wiring
        ├── app.controller.ts       # GET /api/health
        └── projects/
            ├── projects.module.ts
            ├── projects.controller.ts  # CRUD — /api/projects
            ├── projects.service.ts
            ├── entities/
            │   └── project.entity.ts   # Project table with JSONB artifact storage
            └── dto/
                ├── create-project.dto.ts
                └── update-project.dto.ts
```

---

## Services

| Service | Image | Internal port | Host (HTTPS) | Purpose |
|---|---|---|---|---|
| `postgres` | `postgres:16-alpine` | 5432 | — | Persistent storage for n8n and the API |
| `n8n` | `n8nio/n8n:latest` | 5678 | `https://localhost:5678` | Workflow editor and AI agent orchestrator |
| `api` | Custom (NestJS) | 8000 | `https://localhost:8000` | REST API — tracks projects and artifacts |
| `caddy` | `caddy:alpine` | — | 5678 / 8000 | TLS termination + reverse proxy |

---

## API endpoints

Base URL: `https://localhost:8000/api`

| Method | Path | Description |
|---|---|---|
| `GET` | `/health` | Health check |
| `POST` | `/projects` | Create a new project |
| `GET` | `/projects` | List all projects |
| `GET` | `/projects/:id` | Get a single project |
| `PATCH` | `/projects/:id` | Update status, artifacts, or metadata |
| `DELETE` | `/projects/:id` | Delete a project |

### Project status lifecycle

`pending` → `in_progress` → `completed` / `failed`

n8n workflows update the project status via `PATCH /api/projects/:id` as agents work through a requirement.

---

## Getting started

### Prerequisites

- [Docker Desktop](https://www.docker.com/products/docker-desktop/) (includes Docker Compose)
- OpenSSL (pre-installed on macOS and most Linux distros)

### 1. Generate an encryption key for n8n

```bash
openssl rand -hex 16
```

Open `.env` and replace the placeholder:

```env
N8N_ENCRYPTION_KEY=<paste output here>
```

### 2. Start the stack

```bash
docker compose up --build
```

On first run Docker will:
- Pull `postgres:16-alpine`, `n8nio/n8n:latest`, and `caddy:alpine`
- Build the NestJS API image
- Create both databases (`n8n` and `api`)
- Apply the TypeORM schema to the `api` database automatically

### 3. Open the services

| Service | URL |
|---|---|
| n8n workflow editor | https://localhost:5678 |
| NestJS API | https://localhost:8000/api/health |

> **Browser certificate warning** — the cert is self-signed. To silence it permanently on macOS, run:
> ```bash
> sudo security add-trusted-cert -d -r trustRoot \
>   -k /Library/Keychains/System.keychain \
>   certs/cert.pem
> ```

---

## Environment variables

All variables live in `.env` at the project root.

| Variable | Default | Description |
|---|---|---|
| `POSTGRES_USER` | `postgres` | PostgreSQL superuser name |
| `POSTGRES_PASSWORD` | `postgres` | PostgreSQL superuser password |
| `N8N_ENCRYPTION_KEY` | *(required)* | 32-char random key used to encrypt n8n credentials |
| `GENERIC_TIMEZONE` | `UTC` | Timezone for n8n workflow scheduling |
| `N8N_HOST` | `localhost` | Hostname n8n uses when generating webhook URLs |

---

## Connecting n8n to the API

Inside the Docker network the API is reachable at `http://api:8000/api`. Use an **HTTP Request** node in any n8n workflow to call the API — for example, to record a new project:

```
POST http://api:8000/api/projects
Content-Type: application/json

{
  "name": "my-service",
  "description": "A NestJS microservice with Docker",
  "requirements": { "language": "typescript", "framework": "nestjs" }
}
```

The response includes the project `id`, which subsequent nodes use to `PATCH` status and artifacts as the agents complete their work.

---

## Renewing the TLS certificate

The self-signed certificate expires after 365 days. To renew:

```bash
openssl req -x509 -nodes -days 365 -newkey rsa:2048 \
  -keyout certs/key.pem -out certs/cert.pem \
  -config certs/openssl.cnf

docker compose restart caddy
```

---

## Software & packages

### Infrastructure

| Software | Version | Role |
|---|---|---|
| Docker Compose | 3.8 | Service orchestration |
| PostgreSQL | 16 (Alpine) | Primary database |
| n8n | latest | Workflow automation and AI agent orchestration |
| Caddy | Alpine | Reverse proxy and TLS termination |
| Node.js | 22 (Alpine) | API runtime |

### NestJS API — production dependencies

| Package | Version | Role |
|---|---|---|
| `@nestjs/common` | ^11.0.1 | Core decorators and utilities |
| `@nestjs/core` | ^11.0.1 | NestJS application kernel |
| `@nestjs/platform-express` | ^11.0.1 | Express HTTP adapter |
| `@nestjs/config` | ^4.0.4 | Environment variable management |
| `@nestjs/typeorm` | ^11.0.1 | TypeORM integration module |
| `typeorm` | ^0.3.28 | ORM for PostgreSQL |
| `pg` | ^8.20.0 | PostgreSQL client driver |
| `class-validator` | ^0.15.1 | DTO validation decorators |
| `class-transformer` | ^0.5.1 | Object serialization / transformation |
| `reflect-metadata` | ^0.2.2 | Decorator metadata (required by TypeORM) |
| `rxjs` | ^7.8.1 | Reactive extensions (NestJS internals) |

### NestJS API — development dependencies

| Package | Version | Role |
|---|---|---|
| `@nestjs/cli` | ^11.0.0 | Build toolchain and code generation |
| `@nestjs/testing` | ^11.0.1 | Unit and integration test utilities |
| `typescript` | ^5.7.3 | TypeScript compiler |
| `ts-node` | ^10.9.2 | TypeScript execution for development |
| `ts-jest` | ^29.2.5 | Jest transformer for TypeScript |
| `jest` | ^30.0.0 | Test runner |
| `eslint` | ^9.18.0 | Linting |
| `prettier` | ^3.4.2 | Code formatting |
