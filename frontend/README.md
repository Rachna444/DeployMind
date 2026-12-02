# DeployMind Frontend

Immersive deployment intelligence UI built with React + Three.js + Vite.

## Stack

| Tool | Purpose |
|------|---------|
| React 18 + TypeScript | UI framework |
| Vite | Build tool & dev server |
| Three.js + React Three Fiber + Drei | 3D microservices universe |
| Framer Motion | Polished animations |
| Tailwind CSS v4 | Utility-first styling |
| Axios | API client |
| Lucide React | Icon system |

## Getting Started

```bash
cd frontend
npm install
npm run dev        # → http://localhost:5173
```

## Backend Proxy

The Vite dev server proxies API calls:

| Path prefix | Proxied to |
|-------------|-----------|
| `/api/gateway` | `http://localhost:8000` |
| `/api/task` | `http://localhost:8001` |
| `/api/worker` | `http://localhost:8002` |

Start the backend with `docker compose up -d` from the repo root, then run the frontend.

## Views

### Universe (default)
Interactive 3D scene showing Gateway, Task Service, Worker Service as glowing icosahedral nodes with animated data-stream connections. Click any node to inspect it and analyze blast radius.

### Tasks
Full task queue management — create, list, and process tasks through the Gateway API.

### Risk Analysis
Deployment risk profile derived from the actual `deploymind_core` pipeline engine logic.

## Architecture Notes

- The DeployMind pipeline (`deploymind_core.pipeline.orchestrator`) is a **local Python module**, not a live HTTP endpoint. The frontend models its baseline risk output from the actual `RiskEngine` rules.
- All task CRUD operations use **real Gateway API endpoints** (`POST /tasks`, `GET /tasks`, `POST /tasks/{id}/process`).
- Service health is polled every **15 seconds** from all three service `/health` endpoints.
