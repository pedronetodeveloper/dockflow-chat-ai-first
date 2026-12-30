# DocFlow

DocFlow is an auditable recruitment platform for talent discovery, explainable matching, operational hiring workflows and AI-assisted recruitment.

The target runtime is Next.js and TypeScript. MongoDB is the authoritative persistence layer, Redis supports caching and locks, OpenSearch provides RAG retrieval, and the Vercel AI SDK connects the application to generative AI providers.

## Current Product Surface

- Artemis chat with persisted sessions, turns and tool traces
- CSV talent import with preview and human confirmation
- Explainable ATS matching with factors, scores and evidence
- Operational pipeline, tasks, notes and SLA views
- Contextual constellation of talents, jobs and matches
- Human confirmation, audit logs and PII redaction
- REST integration foundation
- HR Console and trace views

## Architecture

```mermaid
flowchart LR
    Browser[Browser / HR Console] --> Next[Next.js UI and Route Handlers]
    Next --> Auth[Authentication and Tenant Authorization]
    Next --> Tools[Internal TypeScript Tools]

    Tools --> Mongo[(MongoDB Replica Set)]
    Tools --> Redis[(Redis)]
    Tools --> OpenSearch[(OpenSearch RAG)]

    Next --> AISDK[Vercel AI SDK]
    AISDK --> Google[Google Generative AI]

    Next --> Audit[Append-only Audit and Observability]
    Audit --> Mongo

    subgraph Infrastructure[Podman Compose]
        Mongo
        Redis
        OpenSearch
    end
```

### Server Boundaries

- Server-side code validates authentication, tenant authorization and confirmations.
- Zod validates untrusted API and tool boundaries.
- AI output and tool arguments are treated as untrusted.
- Protected attributes are excluded from matching and hiring decisions.
- Audit and observability records are subject to PII redaction.
- Credentials and secrets are loaded through environment variables, never embedded in browser code.

## Repository Layout

```text
.
├── docflow-next/       Next.js application, APIs, domain logic and tests
├── openspec/           Approved specifications and change records
├── docker-compose.yml  Local infrastructure
├── .env.example        Safe environment template
├── ESPECIFICACAO_ECOSSISTEMA_INTELIGENTE.md
├── ROADMAP_ECOSSISTEMA_INTELIGENTE.md
└── ESTADO_ATUAL_E_ROADMAP.md
```

## Local Setup

### Prerequisites

- Node.js 22+
- Podman with Compose support
- Google Generative AI credentials for real LLM execution

### 1. Configure environment

Copy the safe template:

```bash
cp .env.example .env
```

Generate secrets for local use:

```bash
export DOCFLOW_AUTH_SECRET="$(openssl rand -base64 48)"
export DOCFLOW_CREDENTIALS_KEY="$(openssl rand -base64 32)"
```

For Next.js local development, the frontend also reads `docflow-next/.env.local`. Keep real keys only in ignored local environment files.

### 2. Start infrastructure

```bash
podman machine start podman-machine-default
podman compose up -d mongo redis opensearch
```

### 3. Start the frontend

```bash
cd docflow-next
npm install
npm run dev
```

Open `http://localhost:5173`.

## Docker Compose

To start all services:

```bash
export DOCFLOW_AUTH_SECRET="$(openssl rand -base64 48)"
export DOCFLOW_CREDENTIALS_KEY="$(openssl rand -base64 32)"
podman compose up -d
```

MongoDB runs as replica set `rs0` to support transactions and migrations. Persistent data is stored in Podman volumes.

## Validation

```bash
cd docflow-next
npm run typecheck
npm test
npm run build
npm run test:e2e
```

## Documentation

- [Ecosystem specification](ESPECIFICACAO_ECOSSISTEMA_INTELIGENTE.md)
- [Roadmap](ROADMAP_ECOSSISTEMA_INTELIGENTE.md)
- [Current state and gaps](ESTADO_ATUAL_E_ROADMAP.md)
- [OpenSpec changes](openspec/changes)

## Repository Publication

Before the first GitHub push:

1. Ensure no `.env`, `.env.local`, credentials or API keys are staged.
2. Review ignored local artifacts with `git status --ignored`.
3. Confirm generated directories such as `.next`, `node_modules` and `test-results` are excluded.
4. Do not commit videos, screenshots or recordings containing PII.
