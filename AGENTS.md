---
context_version: "1.0"
platform: "Explore"
last_updated: "2026-05-07"
intended_consumers:
  - ai-agents
  - llm-workflows
  - github-copilot
  - gemini
  - claude
scope: "Full-stack agentic software creation platform"
primary_language: "TypeScript"
runtime: "Docker Compose"
---

# AGENTS — Explore Platform

> **Purpose of this document:** Provide every AI agent, LLM, or IDE assistant working with this project enough information to plan and execute tasks correctly — without reading source code. All facts here are derived directly from the current source files.

---

## Quick Reference

Read this block first. It contains the most critical facts for any agent interacting with this platform.

```
PLATFORM NAME       : Explore
INTERNAL API URL    : http://api:8000/api          ← use this inside n8n / Docker
EXTERNAL API URL    : https://localhost:8000/api   ← use this from a browser or host
N8N EDITOR URL      : https://localhost:5678
DATABASE HOST       : postgres:5432
PRIMARY LANGUAGE    : TypeScript (NestJS 11, Node 22)
ORM                 : TypeORM 0.3.x
FRAMEWORK           : NestJS 11
PROXY               : Caddy (TLS termination)
CONTAINER RUNTIME   : Docker Compose 3.8
```

---

## Critical Rules

The following rules apply to every agent or workflow acting on this platform. Violations will cause runtime errors.

### Network rules

- **MUST** use `http://api:8000/api` as the base URL when calling the NestJS API from inside any Docker container (including n8n nodes).
- **MUST NOT** use `http://localhost:8000` from inside a container. Inside Docker, `localhost` resolves to the calling container itself, not the API service.
- **MUST NOT** call `http://n8n:5678` directly from the API service — n8n is a workflow orchestrator, not an API dependency.

### HTTP rules

- **MUST** include the header `Content-Type: application/json` on all `POST` and `PATCH` requests.
- **MUST** use a UUID string as the `:id` path parameter. Project IDs are auto-generated UUID v4 values.
- **MUST NOT** send fields not listed in the DTO for a given endpoint — `ValidationPipe` with `whitelist: true` silently strips unknown fields.

### Data rules

- **MUST** treat `status` as a controlled enum. The only valid values are: `pending`, `in_progress`, `completed`, `failed`. Any other value returns HTTP 400.
- **MUST** include `name` (non-empty string) when creating a project. All other create fields are optional.
- **MUST** store the `id` returned by `POST /projects` and pass it to all subsequent `PATCH` calls for the same project.

---

## 1. System Overview

Explore is a platform for **agentic software creation**. The intended flow is:

1. A user or external system submits a software requirement to an n8n workflow via webhook.
2. n8n orchestrates one or more AI agent nodes (e.g. OpenAI, Claude, Gemini) to generate the requested software artifacts: source files, Dockerfiles, configs.
3. At each workflow step, n8n calls the NestJS REST API to create and update a `Project` record that tracks status, requirements, and generated output.
4. All state is persisted in PostgreSQL so results survive container restarts and can be queried independently.

---

## 2. Network Topology

All services run inside a Docker bridge network named `explore_net`. Services communicate using their Docker Compose service name as the hostname.

| Service    | Docker hostname | Internal port | External URL (via Caddy TLS) | Role |
|------------|----------------|---------------|------------------------------|------|
| `postgres` | `postgres`      | `5432`        | Not exposed externally       | Database |
| `n8n`      | `n8n`           | `5678`        | `https://localhost:5678`     | Workflow orchestrator |
| `api`      | `api`           | `8000`        | `https://localhost:8000`     | NestJS REST API |
| `caddy`    | `caddy`         | —             | Owns host ports 5678 + 8000  | TLS reverse proxy |

Caddy injects the header `X-Forwarded-Proto: https` on all proxied requests. Neither `n8n` nor `api` bind host ports directly — Caddy is the sole entry point.

---

## 3. Services

### 3.1 PostgreSQL

- **Image:** `postgres:16-alpine`
- **Container name:** `explore_postgres`
- **Internal address:** `postgres:5432`
- **Databases:**

  | Database | Created by | Used by |
  |----------|-----------|---------|
  | `n8n`    | `POSTGRES_DB` environment variable at first boot | n8n — workflows, credentials, executions |
  | `api`    | `postgres/init/01-init.sql` at first boot | NestJS API — project records |

- **Health check:** `pg_isready -U postgres` every 10 seconds, up to 5 retries. n8n and api only start after this passes.

### 3.2 n8n

- **Image:** `n8nio/n8n:latest`
- **Container name:** `explore_n8n`
- **Internal address:** `n8n:5678`
- **External URL:** `https://localhost:5678`
- **Database:** connects to the `n8n` PostgreSQL database
- **Persistent storage:** Docker named volume `n8n_data` at `/home/node/.n8n`

Key environment values set on the container:

| Variable               | Value                        |
|------------------------|------------------------------|
| `N8N_PROTOCOL`         | `https`                      |
| `WEBHOOK_URL`          | `https://localhost:5678/`    |
| `N8N_EDITOR_BASE_URL`  | `https://localhost:5678`     |
| `DB_TYPE`              | `postgresdb`                 |
| `DB_POSTGRESDB_HOST`   | `postgres`                   |
| `DB_POSTGRESDB_DATABASE` | `n8n`                      |

### 3.3 NestJS API

- **Image:** custom build from `api/Dockerfile` (development stage in Compose)
- **Container name:** `explore_api`
- **Internal address:** `api:8000`
- **External URL:** `https://localhost:8000`
- **Database:** connects to the `api` PostgreSQL database
- **Global route prefix:** `/api`  — every route starts with `/api`
- **Hot reload:** enabled in development via `nest start --watch`

### 3.4 Caddy

- **Image:** `caddy:alpine`
- **Container name:** `explore_caddy`
- **TLS certificates:** `certs/cert.pem` and `certs/key.pem` (self-signed, valid for `localhost` and `127.0.0.1`)
- **Behaviour:**
  - `auto_https off` — no ACME, no automatic HTTP→HTTPS redirect
  - `flush_interval -1` on the n8n proxy — SSE and push events stream immediately without buffering
  - WebSocket connections to n8n are upgraded transparently
- **Persistent storage:** Docker named volumes `caddy_data` and `caddy_config`

---

## 4. Data Models

### 4.1 Project — TypeScript interface

```typescript
interface Project {
  id:                 string;           // UUID v4, auto-generated, read-only
  name:               string;           // required on create
  description:        string | null;    // optional free-text
  status:             ProjectStatus;    // controlled enum, default: "pending"
  requirements:       object | null;    // JSONB — input spec for the agent
  generatedArtifacts: object | null;    // JSONB — output produced by the agent
  n8nWorkflowId:      string | null;    // cross-reference to an n8n execution
  errorMessage:       string | null;    // populated on failure
  createdAt:          string;           // ISO 8601 datetime, auto-set on insert
  updatedAt:          string;           // ISO 8601 datetime, auto-set on update
}
```

### 4.2 ProjectStatus — enum

```typescript
enum ProjectStatus {
  PENDING     = "pending",      // record created, no workflow started
  IN_PROGRESS = "in_progress",  // workflow is running
  COMPLETED   = "completed",    // artifacts generated successfully
  FAILED      = "failed",       // workflow stopped with an error
}
```

**Valid status transitions:**

```
pending  -->  in_progress  -->  completed
                          -->  failed
```

Any value outside the enum returns `HTTP 400 Bad Request`.

### 4.3 CreateProjectDto — accepted fields on POST

```typescript
interface CreateProjectDto {
  name:          string;  // required, must be non-empty
  description?:  string;  // optional
  requirements?: object;  // optional, any JSON object
}
```

### 4.4 UpdateProjectDto — accepted fields on PATCH

```typescript
interface UpdateProjectDto {
  description?:        string;         // optional
  status?:             ProjectStatus;  // optional, must be a valid enum value
  requirements?:       object;         // optional, any JSON object
  generatedArtifacts?: object;         // optional, any JSON object
  n8nWorkflowId?:      string;         // optional
  errorMessage?:       string;         // optional
}
```

### 4.5 Recommended shape for `requirements`

The `requirements` field accepts any JSON object. The following shape is recommended so agent nodes can read it predictably:

```json
{
  "language":    "typescript",
  "framework":   "nestjs",
  "features":    ["rest-api", "docker", "postgres"],
  "description": "A CRUD microservice for user management"
}
```

### 4.6 Recommended shape for `generatedArtifacts`

```json
{
  "files": [
    { "path": "src/main.ts",        "content": "<file content as string>" },
    { "path": "Dockerfile",         "content": "<file content as string>" },
    { "path": "docker-compose.yml", "content": "<file content as string>" }
  ],
  "summary": "NestJS CRUD API with Docker and PostgreSQL support"
}
```

---

## 5. API Reference

**Internal base URL (use from n8n or any Docker container):** `http://api:8000/api`  
**External base URL (use from browser or host machine):** `https://localhost:8000/api`

All request bodies must use `Content-Type: application/json`.  
All responses return `Content-Type: application/json`.  
The API validates all inputs. Unknown fields in request bodies are silently stripped.

---

### GET /api/health

Check whether the API is running. No body required.

**Request**

```http
GET http://api:8000/api/health
```

**Response — 200 OK**

```json
{
  "status": "ok",
  "timestamp": "2026-05-07T12:00:00.000Z"
}
```

---

### POST /api/projects

Create a new project record. Call this at the start of every software generation workflow. Store the `id` from the response — it is required for all subsequent calls.

**Request**

```http
POST http://api:8000/api/projects
Content-Type: application/json

{
  "name": "user-service",
  "description": "A NestJS CRUD microservice for user management",
  "requirements": {
    "language": "typescript",
    "framework": "nestjs",
    "features": ["rest-api", "docker", "postgres"]
  }
}
```

**Response — 201 Created**

```json
{
  "id":                 "a1b2c3d4-e5f6-7890-abcd-ef1234567890",
  "name":               "user-service",
  "description":        "A NestJS CRUD microservice for user management",
  "status":             "pending",
  "requirements":       { "language": "typescript", "framework": "nestjs", "features": ["rest-api", "docker", "postgres"] },
  "generatedArtifacts": null,
  "n8nWorkflowId":      null,
  "errorMessage":       null,
  "createdAt":          "2026-05-07T12:00:00.000Z",
  "updatedAt":          "2026-05-07T12:00:00.000Z"
}
```

**Error responses**

| Status | Cause |
|--------|-------|
| `400 Bad Request` | `name` is missing or empty |

---

### GET /api/projects

Retrieve all project records, ordered by `createdAt` descending (newest first).

**Request**

```http
GET http://api:8000/api/projects
```

**Response — 200 OK**

```json
[
  {
    "id":                 "a1b2c3d4-e5f6-7890-abcd-ef1234567890",
    "name":               "user-service",
    "description":        "...",
    "status":             "completed",
    "requirements":       { "...": "..." },
    "generatedArtifacts": { "files": [ "..." ] },
    "n8nWorkflowId":      "42",
    "errorMessage":       null,
    "createdAt":          "2026-05-07T12:00:00.000Z",
    "updatedAt":          "2026-05-07T12:05:00.000Z"
  }
]
```

Returns an empty array `[]` when no projects exist.

---

### GET /api/projects/:id

Retrieve a single project by its UUID.

**Request**

```http
GET http://api:8000/api/projects/a1b2c3d4-e5f6-7890-abcd-ef1234567890
```

**Response — 200 OK**

Returns a single Project object (same shape as the array items above).

**Error responses**

| Status | Cause |
|--------|-------|
| `404 Not Found` | No project with the given UUID exists |

**404 body**

```json
{
  "message":    "Project a1b2c3d4-e5f6-7890-abcd-ef1234567890 not found",
  "error":      "Not Found",
  "statusCode": 404
}
```

---

### PATCH /api/projects/:id

Partially update a project. Every field is optional — send only what changed. This is the primary endpoint agents use to advance the workflow state.

**Request — mark as in-progress and attach workflow ID**

```http
PATCH http://api:8000/api/projects/a1b2c3d4-e5f6-7890-abcd-ef1234567890
Content-Type: application/json

{
  "status":        "in_progress",
  "n8nWorkflowId": "42"
}
```

**Request — mark as completed and write artifacts**

```http
PATCH http://api:8000/api/projects/a1b2c3d4-e5f6-7890-abcd-ef1234567890
Content-Type: application/json

{
  "status": "completed",
  "generatedArtifacts": {
    "files": [
      { "path": "src/main.ts",  "content": "..." },
      { "path": "Dockerfile",   "content": "..." }
    ],
    "summary": "NestJS API with Docker support"
  }
}
```

**Request — mark as failed**

```http
PATCH http://api:8000/api/projects/a1b2c3d4-e5f6-7890-abcd-ef1234567890
Content-Type: application/json

{
  "status":       "failed",
  "errorMessage": "AI agent returned no content after 3 retries"
}
```

**Response — 200 OK**

Returns the full updated Project object.

**Error responses**

| Status | Cause |
|--------|-------|
| `400 Bad Request` | `status` value is not one of the valid enum values |
| `404 Not Found`   | No project with the given UUID exists |

---

### DELETE /api/projects/:id

Permanently delete a project record.

**Request**

```http
DELETE http://api:8000/api/projects/a1b2c3d4-e5f6-7890-abcd-ef1234567890
```

**Response — 204 No Content**

Empty body. The record no longer exists in the database.

**Error responses**

| Status | Cause |
|--------|-------|
| `404 Not Found` | No project with the given UUID exists |

---

## 6. n8n Workflow Integration

### 6.1 HTTP Request node settings

When calling the NestJS API from an n8n workflow, configure the **HTTP Request** node as follows:

| Field               | Value |
|---------------------|-------|
| Authentication      | None |
| Method              | `POST`, `PATCH`, `GET`, or `DELETE` as needed |
| URL                 | `http://api:8000/api/projects` or `http://api:8000/api/projects/{{ $json.id }}` |
| Header: Content-Type | `application/json` |
| Body Content Type   | JSON |
| Body                | See request examples in Section 5 |

### 6.2 Accessing the n8n execution ID

Reference the current execution ID inside any n8n expression with:

```
{{ $execution.id }}
```

Store this value as `n8nWorkflowId` on the project record so API records can be cross-referenced with n8n execution logs.

### 6.3 Standard workflow pattern for software generation

The following is the recommended sequence of API calls in a software generation workflow. Each step includes the exact HTTP call.

**Step 1 — Receive requirement via webhook**

Configure a Webhook trigger node. The incoming body should contain the software requirement.

**Step 2 — Create the project record**

```http
POST http://api:8000/api/projects
Content-Type: application/json

{
  "name":         "{{ $json.body.name }}",
  "description":  "{{ $json.body.description }}",
  "requirements": {{ JSON.stringify($json.body.requirements) }}
}
```

Save the returned `id` — referenced as `{{ $json.id }}` in subsequent nodes.

**Step 3 — Mark as in-progress**

```http
PATCH http://api:8000/api/projects/{{ $('Step 2').item.json.id }}
Content-Type: application/json

{
  "status":        "in_progress",
  "n8nWorkflowId": "{{ $execution.id }}"
}
```

**Step 4 — Run AI agent nodes**

Use one or more AI agent nodes (OpenAI, Claude, Gemini) to process the requirements and generate artifacts. Pass the `requirements` field from the project record as the agent's input context.

**Step 5a — On success, mark as completed**

```http
PATCH http://api:8000/api/projects/{{ $('Step 2').item.json.id }}
Content-Type: application/json

{
  "status": "completed",
  "generatedArtifacts": {
    "files": {{ JSON.stringify($json.files) }},
    "summary": "{{ $json.summary }}"
  }
}
```

**Step 5b — On error, mark as failed**

```http
PATCH http://api:8000/api/projects/{{ $('Step 2').item.json.id }}
Content-Type: application/json

{
  "status":       "failed",
  "errorMessage": "{{ $json.error.message }}"
}
```

---

## 7. NestJS API — Code Structure

### 7.1 Module graph

```
AppModule
├── ConfigModule              global=true  Reads .env, exposes process.env everywhere
├── TypeOrmModule             global=true  Single connection pool to the api database
│   └── entities: [Project]
├── ProjectsModule
│   ├── ProjectsController    Handles HTTP routing for /api/projects
│   ├── ProjectsService       TypeORM repository logic (CRUD)
│   └── TypeOrmModule.forFeature([Project])
└── AppController             Handles GET /api/health only
```

### 7.2 TypeORM connection configuration

```typescript
{
  type:           "postgres",
  host:           process.env.DB_HOST     ?? "localhost",
  port:           parseInt(process.env.DB_PORT ?? "5432"),
  username:       process.env.DB_USERNAME ?? "postgres",
  password:       process.env.DB_PASSWORD ?? "postgres",
  database:       process.env.DB_NAME     ?? "api",
  entities:       [Project],
  synchronize:    process.env.NODE_ENV !== "production",  // auto-creates tables in dev
  logging:        process.env.NODE_ENV === "development",
  retryAttempts:  10,
  retryDelay:     3000,  // ms — absorbs the postgres init script window
}
```

### 7.3 Global middleware

Applied at bootstrap in `src/main.ts`:

| Middleware      | Configuration |
|-----------------|---------------|
| `ValidationPipe` | `whitelist: true` (strips unknown fields), `transform: true` (auto-casts types) |
| CORS            | Enabled for all origins |
| Global prefix   | `/api` — prepended to every route |

### 7.4 Dockerfile stages

The `api/Dockerfile` defines three stages:

| Stage         | Base image       | Entry point              | Used when |
|---------------|-----------------|--------------------------|-----------|
| `development` | `node:22-alpine` | `npm run start:dev`      | Docker Compose (hot reload) |
| `builder`     | `node:22-alpine` | `npm run build`          | Intermediate build step |
| `production`  | `node:22-alpine` | `node dist/main`         | Production deployment |

Docker Compose targets the `development` stage. The source directory `./api` is mounted as a volume so file changes trigger hot reload. A separate anonymous volume at `/app/node_modules` prevents the host from overwriting the container's installed packages.

---

## 8. File Structure

```
explore/                              Project root
├── AGENTS.md                         This file — agent context
├── README.md                         Human-oriented setup guide
├── docker-compose.yml                Orchestrates all four services
├── .env                              Runtime secrets — never commit this file
├── Caddyfile                         Reverse proxy configuration
│
├── certs/
│   ├── cert.pem                      TLS certificate (self-signed, localhost + 127.0.0.1)
│   ├── key.pem                       TLS private key
│   └── openssl.cnf                   Config for cert generation and renewal
│
├── postgres/
│   └── init/
│       └── 01-init.sql               Creates the `api` database on first PostgreSQL boot
│
└── api/                              NestJS application root
    ├── Dockerfile                    Multi-stage container definition
    ├── nest-cli.json                 CLI config — sourceRoot: src
    ├── package.json                  Dependencies (NestJS 11, TypeORM 0.3, Node 22)
    ├── tsconfig.json                 target: ES2023, module: nodenext
    ├── tsconfig.build.json           Excludes: node_modules, test, dist
    └── src/
        ├── main.ts                   App bootstrap — CORS, ValidationPipe, /api prefix
        ├── app.module.ts             Root module — wires ConfigModule + TypeORM
        ├── app.controller.ts         GET /api/health endpoint
        └── projects/
            ├── projects.module.ts    Declares controller, service, TypeORM feature
            ├── projects.controller.ts  Route handlers for all /api/projects routes
            ├── projects.service.ts   TypeORM Repository<Project> CRUD operations
            ├── entities/
            │   └── project.entity.ts   Project class + ProjectStatus enum
            └── dto/
                ├── create-project.dto.ts   Validated input for POST
                └── update-project.dto.ts   Validated input for PATCH
```

---

## 9. Environment Variables

All variables are defined in `.env` at the project root. Docker Compose reads this file automatically.

| Variable             | Type   | Default    | Required | Description |
|----------------------|--------|------------|----------|-------------|
| `POSTGRES_USER`      | string | `postgres` | No       | PostgreSQL superuser username |
| `POSTGRES_PASSWORD`  | string | `postgres` | No       | PostgreSQL superuser password |
| `N8N_ENCRYPTION_KEY` | string | —          | **Yes**  | 32-character random key used to encrypt n8n credentials at rest. Generate with: `openssl rand -hex 16` |
| `GENERIC_TIMEZONE`   | string | `UTC`      | No       | IANA timezone for n8n scheduling (e.g. `America/New_York`) |
| `N8N_HOST`           | string | `localhost` | No      | Hostname n8n uses when constructing webhook callback URLs |

---

## 10. Infrastructure Packages

### Docker images

| Image              | Version      | Purpose |
|--------------------|-------------|---------|
| `postgres`         | `16-alpine`  | Relational database |
| `n8nio/n8n`        | `latest`     | Workflow orchestration and AI agent runner |
| `caddy`            | `alpine`     | Reverse proxy with TLS termination |
| `node`             | `22-alpine`  | NestJS API base runtime |

### NestJS production dependencies

| Package                    | Version   | Purpose |
|----------------------------|-----------|---------|
| `@nestjs/common`           | `^11.0.1` | Decorators, pipes, guards, interceptors, exceptions |
| `@nestjs/core`             | `^11.0.1` | Dependency injection container, application kernel |
| `@nestjs/platform-express` | `^11.0.1` | Express.js HTTP adapter |
| `@nestjs/config`           | `^4.0.4`  | `ConfigModule` — loads `.env`, exposes `process.env` globally |
| `@nestjs/typeorm`          | `^11.0.1` | `TypeOrmModule` — integrates TypeORM into the NestJS DI system |
| `typeorm`                  | `^0.3.28` | ORM — `@Entity`, `@Column`, `Repository<T>`, query builder |
| `pg`                       | `^8.20.0` | Native PostgreSQL driver consumed by TypeORM |
| `class-validator`          | `^0.15.1` | DTO decorators: `@IsString()`, `@IsEnum()`, `@IsObject()`, etc. |
| `class-transformer`        | `^0.5.1`  | Plain-object ↔ class-instance conversion used by `ValidationPipe` |
| `reflect-metadata`         | `^0.2.2`  | Metadata reflection polyfill — required by TypeORM and NestJS decorators |
| `rxjs`                     | `^7.8.1`  | Reactive extensions — used internally by NestJS core |

### NestJS development dependencies

| Package                | Version   | Purpose |
|------------------------|-----------|---------|
| `@nestjs/cli`          | `^11.0.0` | `nest build`, `nest start --watch`, module/controller generation |
| `@nestjs/testing`      | `^11.0.1` | `Test.createTestingModule` for unit and integration tests |
| `typescript`           | `^5.7.3`  | Compiler — `target: ES2023`, `module: nodenext`, strict decorator support |
| `ts-node`              | `^10.9.2` | TypeScript execution without pre-compilation (used by `start:dev`) |
| `ts-jest`              | `^29.2.5` | Jest transformer for `.spec.ts` files |
| `jest`                 | `^30.0.0` | Test runner |
| `eslint`               | `^9.18.0` | Linter — flat config format via `eslint.config.mjs` |
| `prettier`             | `^3.4.2`  | Code formatter |

---

## 11. Service Boot Sequence

Docker Compose enforces this startup order:

1. **`postgres`** starts and runs its health check (`pg_isready`) every 10 seconds, up to 5 attempts.
   - On first boot, the `01-init.sql` init script creates the `api` database.
2. **`n8n`** and **`api`** start in parallel, but only after `postgres` passes its health check.
   - `api` uses `retryAttempts: 10` and `retryDelay: 3000ms` to tolerate the brief window between the postgres health check passing and the `api` database being fully initialised.
3. **`caddy`** starts after both `n8n` and `api` are up, then begins accepting HTTPS connections on ports 5678 and 8000.

---

## 12. Glossary

| Term | Definition |
|------|-----------|
| **Agent** | An AI model (e.g. GPT-4, Claude, Gemini) invoked by an n8n node to process a software requirement and generate output |
| **Artifact** | A generated file (TypeScript source, Dockerfile, config) produced by an agent and stored in `generatedArtifacts` |
| **Caddy** | The reverse proxy service that handles HTTPS/TLS. All traffic enters the system through Caddy |
| **Docker bridge network** | The isolated virtual network `explore_net` that all containers share. Services use each other's service names as hostnames |
| **DTO** | Data Transfer Object — a TypeScript class with validation decorators that describes the shape of a request body |
| **explore_net** | The Docker bridge network name. All inter-service communication happens here |
| **JSONB** | PostgreSQL binary JSON column type used for `requirements` and `generatedArtifacts`. Supports nested objects and arrays |
| **n8n execution ID** | A numeric identifier n8n assigns to each workflow run. Accessible via `{{ $execution.id }}` |
| **Project** | The central data record. Tracks a single software creation request from `pending` through to `completed` or `failed` |
| **synchronize** | TypeORM setting that auto-creates or alters database tables to match entity definitions. Enabled in development, disabled in production |
| **TLS termination** | The process of decrypting HTTPS traffic. Caddy terminates TLS and forwards plain HTTP to the internal services |
| **UUID v4** | The ID format used for all project records. Example: `a1b2c3d4-e5f6-7890-abcd-ef1234567890` |
| **ValidationPipe** | A NestJS global pipe that validates request bodies against DTO classes and strips unknown fields |
| **whitelist: true** | `ValidationPipe` option. Any field not declared in the DTO is silently removed before the handler receives the body |
