import os
import time
from typing import Any, Dict

from fastapi import Body, FastAPI, Response
from fastapi.middleware.cors import CORSMiddleware
from starlette.requests import Request

try:
    from prometheus_client import CONTENT_TYPE_LATEST, Counter, Histogram, generate_latest
    HAS_PROMETHEUS = True
except ImportError:
    HAS_PROMETHEUS = False

app = FastAPI(title="Worker Service", description="FastAPI Worker Service")

raw_origins = os.getenv(
    "CORS_ORIGINS",
    "http://localhost:5173,http://127.0.0.1:5173,http://localhost:4173,http://127.0.0.1:4173",
)
cors_origins = [o.strip() for o in raw_origins.split(",") if o.strip()]
app.add_middleware(
    CORSMiddleware,
    allow_origins=cors_origins,
    allow_credentials="*" not in cors_origins,
    allow_methods=["*"],
    allow_headers=["*"],
)

if HAS_PROMETHEUS:
    REQUEST_COUNT = Counter(
        "http_requests_total",
        "Total HTTP requests",
        ["method", "endpoint", "status"],
    )

    REQUEST_LATENCY = Histogram(
        "http_request_duration_seconds",
        "HTTP request duration in seconds",
        ["method", "endpoint"],
    )

    @app.middleware("http")
    async def metrics_middleware(request: Request, call_next):
        if request.url.path.rstrip("/") == "/metrics":
            return await call_next(request)

        start_time = time.perf_counter()
        response = await call_next(request)

        endpoint = request.scope.get("route")
        endpoint = endpoint.path if endpoint else request.url.path

        REQUEST_COUNT.labels(
            request.method, endpoint, str(response.status_code)
        ).inc()

        REQUEST_LATENCY.labels(
            request.method, endpoint
        ).observe(time.perf_counter() - start_time)

        return response

    @app.get("/metrics", include_in_schema=False)
    def prometheus_metrics():
        return Response(content=generate_latest(), media_type=CONTENT_TYPE_LATEST)


@app.get("/")
def read_root():
    return {"message": "Worker Service is running"}


@app.get("/health")
def health_check():
    return {"status": "healthy"}


@app.post("/process")
def process_task(task: Dict[str, Any] = Body(default_factory=dict)):
    task["status"] = "completed"
    return task
