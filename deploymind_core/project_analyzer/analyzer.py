"""
Static multi-language project analyzer for arbitrary user repositories and uploaded archives.

Builds on DeployMind's existing ChangeAnalyzer / DependencyAnalyzer / BlastRadiusAnalyzer /
RiskEngine concepts while generalizing to arbitrary Python, Node.js/TypeScript, Go, Rust,
Java, and Docker Compose applications — strictly using static file inspection (NO execution).
"""

from __future__ import annotations

import ast
import json
import posixpath
import re
from dataclasses import dataclass, field
from pathlib import Path
from typing import Any, Dict, List, Optional, Set, Tuple

try:
    import tomllib  # Python 3.11+
except ImportError:  # pragma: no cover
    tomllib = None

import yaml


MANIFEST_FILENAMES = {
    "package.json",
    "requirements.txt",
    "pyproject.toml",
    "pipfile",
    "go.mod",
    "cargo.toml",
    "pom.xml",
    "build.gradle",
    "build.gradle.kts",
}

LANGUAGE_EXTENSIONS = {
    ".py": "Python",
    ".js": "JavaScript",
    ".mjs": "JavaScript",
    ".cjs": "JavaScript",
    ".jsx": "React JSX",
    ".ts": "TypeScript",
    ".tsx": "React TSX",
    ".go": "Go",
    ".rs": "Rust",
    ".java": "Java",
    ".kt": "Kotlin",
    ".rb": "Ruby",
    ".php": "PHP",
    ".cs": "C#",
    ".sql": "SQL",
    ".sh": "Shell",
}

CRITICAL_CONFIG_PATTERNS = (
    "dockerfile",
    "docker-compose.yml",
    "docker-compose.yaml",
    ".github/workflows/",
    "requirements.txt",
    "pyproject.toml",
    "package.json",
    "package-lock.json",
    "pnpm-lock.yaml",
    "yarn.lock",
    "go.mod",
    "cargo.toml",
    ".env",
    "k8s/",
    "kubernetes/",
    "helm/",
    "terraform",
    "alembic",
    "migrations/",
)

SECRET_REGEXES: List[Tuple[str, re.Pattern[str], str]] = [
    ("AWS Access Key", re.compile(r"\bAKIA[0-9A-Z]{16}\b"), "critical"),
    ("Private Key Material", re.compile(r"-----BEGIN (?:RSA|EC|OPENSSH|DSA|PRIVATE) KEY-----"), "critical"),
    ("GitHub Token Literal", re.compile(r"\b(?:ghp|gho|ghu|ghs|github_pat)_[A-Za-z0-9_]{16,}\b"), "critical"),
    (
        "Hardcoded Secret Assignment",
        re.compile(
            r"""(?i)\b(?:api_key|secret_key|client_secret|db_password|jwt_secret|private_key|password)\b\s*[:=]\s*["'][^"'\s]{8,}["']"""
        ),
        "high",
    ),
]

CODE_PATTERN_REGEXES: List[Tuple[str, re.Pattern[str], str, str, Tuple[str, ...]]] = [
    (
        "Dynamic eval/exec call",
        re.compile(r"\b(?:eval|exec)\s*\("),
        "high",
        "Dynamic code execution sink (eval/exec) increases injection risk in production.",
        (".py", ".js", ".jsx", ".ts", ".tsx", ".mjs", ".cjs"),
    ),
    (
        "Shell command execution",
        re.compile(r"subprocess\.(?:run|Popen|call|check_output)\([^\)]*shell\s*=\s*True|os\.system\(|child_process\.exec\("),
        "high",
        "Shell-enabled subprocess invocation (`shell=True` / `os.system` / `child_process.exec`) poses command injection risk.",
        (".py", ".js", ".jsx", ".ts", ".tsx", ".mjs", ".cjs"),
    ),
    (
        "Unsafe deserialization or YAML load",
        re.compile(r"pickle\.loads?\(|yaml\.load\((?![^)]*(?:SafeLoader|CSafeLoader))[^)]*\)"),
        "high",
        "Unsafe deserialization (`pickle.load` / non-SafeLoader `yaml.load`) can execute untrusted payloads.",
        (".py",),
    ),
    (
        "Wildcard CORS configuration",
        re.compile(r"""allow_origins\s*=\s*\[\s*["']\*["']\s*\]|cors\(\s*\)"""),
        "medium",
        "Permissive wildcard CORS policy exposes API endpoints to arbitrary origins.",
        (".py", ".js", ".ts"),
    ),
    (
        "SQL string interpolation",
        re.compile(r"""(?i)(?:f["']\s*(?:SELECT|INSERT|UPDATE|DELETE)\b[^"']*\{|(?:SELECT|INSERT|UPDATE|DELETE)\b[^"']*["']\s*\+)"""),
        "high",
        "Raw SQL string formatting/concatenation should use parameterized queries.",
        (".py", ".js", ".ts", ".go", ".java"),
    ),
    (
        "Debug mode enabled in source",
        re.compile(r"""(?i)\bdebug\s*=\s*True\b|FLASK_DEBUG\s*=\s*["']?(?:1|true)["']?"""),
        "medium",
        "Debug flag enabled in application configuration/code; disable before production rollout.",
        (".py", ".env", ".yml", ".yaml"),
    ),
]


@dataclass
class ProjectAnalysisSummary:
    languages: List[Dict[str, Any]] = field(default_factory=list)
    frameworks: List[str] = field(default_factory=list)
    services: List[Dict[str, Any]] = field(default_factory=list)
    manifests: List[Dict[str, Any]] = field(default_factory=list)
    dockerfiles: List[Dict[str, Any]] = field(default_factory=list)
    compose_config: Optional[Dict[str, Any]] = None
    important_configs: List[str] = field(default_factory=list)
    dependency_graph: Dict[str, Any] = field(default_factory=dict)
    risky_patterns: List[Dict[str, Any]] = field(default_factory=list)
    critical_services: List[str] = field(default_factory=list)
    infrastructure_dependencies: List[str] = field(default_factory=list)
    service_path_map: Dict[str, str] = field(default_factory=dict)
    directory_summary: Dict[str, int] = field(default_factory=dict)

    def to_dict(self) -> Dict[str, Any]:
        return {
            "languages": self.languages,
            "frameworks": self.frameworks,
            "services": self.services,
            "manifests": self.manifests,
            "dockerfiles": self.dockerfiles,
            "compose_config": self.compose_config,
            "important_configs": self.important_configs,
            "dependency_graph": self.dependency_graph,
            "risky_patterns": self.risky_patterns,
            "critical_services": self.critical_services,
            "infrastructure_dependencies": self.infrastructure_dependencies,
            "service_path_map": self.service_path_map,
            "directory_summary": self.directory_summary,
        }


class ProjectStaticAnalyzer:
    """Performs purely static, non-executing inspection across an extracted workspace."""

    def __init__(self, root_dir: Path, rel_files: List[str]):
        self.root_dir = Path(root_dir).resolve()
        self.rel_files = sorted(rel_files)

    def _read_text(self, rel_path: str, max_bytes: int = 512 * 1024) -> Optional[str]:
        target = self.root_dir / Path(*rel_path.split("/"))
        if not target.is_file():
            return None
        try:
            raw = target.read_bytes()
        except OSError:
            return None
        if len(raw) > max_bytes or b"\x00" in raw[:4096]:
            return None
        return raw.decode("utf-8", errors="replace")

    @staticmethod
    def _service_name_for_dir(dir_rel: str, root_fallback: str) -> str:
        parts = [p for p in dir_rel.split("/") if p and p != "."]
        if not parts:
            return root_fallback
        if parts[0] in ("app", "apps", "services", "packages", "microservices", "src") and len(parts) > 1:
            return parts[1]
        return parts[0]

    def _detect_languages(self) -> Tuple[List[Dict[str, Any]], Dict[str, int]]:
        lang_counts: Dict[str, int] = {}
        dir_counts: Dict[str, int] = {}
        for rel in self.rel_files:
            parts = rel.split("/")
            top = "(root)" if len(parts) == 1 else parts[0]
            dir_counts[top] = dir_counts.get(top, 0) + 1
            _, ext = posixpath.splitext(rel.lower())
            lang = LANGUAGE_EXTENSIONS.get(ext)
            if lang:
                lang_counts[lang] = lang_counts.get(lang, 0) + 1
            elif posixpath.basename(rel).lower().startswith("dockerfile"):
                lang_counts["Docker"] = lang_counts.get("Docker", 0) + 1
            elif ext in (".yml", ".yaml"):
                lang_counts["YAML"] = lang_counts.get("YAML", 0) + 1
        langs = [
            {"name": k, "file_count": v}
            for k, v in sorted(lang_counts.items(), key=lambda item: (-item[1], item[0]))
        ]
        top_dirs = dict(sorted(dir_counts.items(), key=lambda item: (-item[1], item[0]))[:15])
        return langs, top_dirs

    def _parse_manifests(self) -> Tuple[List[Dict[str, Any]], Set[str], Set[str]]:
        manifests: List[Dict[str, Any]] = []
        frameworks: Set[str] = set()
        infra_deps: Set[str] = set()

        fw_markers = {
            "fastapi": "FastAPI",
            "flask": "Flask",
            "django": "Django",
            "uvicorn": "Uvicorn",
            "express": "Express.js",
            "fastify": "Fastify",
            "@nestjs/core": "NestJS",
            "next": "Next.js",
            "react": "React",
            "vite": "Vite",
            "vue": "Vue",
            "svelte": "Svelte",
            "github.com/gin-gonic/gin": "Gin (Go)",
            "github.com/labstack/echo": "Echo (Go)",
            "github.com/gofiber/fiber": "Fiber (Go)",
            "actix-web": "Actix Web",
            "axum": "Axum",
            "spring-boot": "Spring Boot",
        }
        infra_markers = {
            "psycopg": "PostgreSQL",
            "psycopg2": "PostgreSQL",
            "asyncpg": "PostgreSQL",
            "pg": "PostgreSQL",
            "sqlalchemy": "SQL / ORM",
            "prisma": "Prisma ORM",
            "mongoose": "MongoDB",
            "pymongo": "MongoDB",
            "redis": "Redis",
            "ioredis": "Redis",
            "kafka": "Kafka",
            "kafkajs": "Kafka",
            "pika": "RabbitMQ",
            "amqplib": "RabbitMQ",
            "celery": "Celery Queue",
            "boto3": "AWS SDK",
            "@aws-sdk/client": "AWS SDK",
        }

        for rel in self.rel_files:
            base = posixpath.basename(rel).lower()
            if base not in MANIFEST_FILENAMES:
                continue
            text = self._read_text(rel)
            if text is None:
                continue

            deps: List[str] = []
            unpinned: List[str] = []
            eco = "unknown"

            if base == "package.json":
                eco = "npm"
                try:
                    pkg = json.loads(text)
                    raw_deps = {}
                    raw_deps.update(pkg.get("dependencies") or {})
                    raw_deps.update(pkg.get("devDependencies") or {})
                    for name, ver in raw_deps.items():
                        deps.append(f"{name}@{ver}")
                        low = name.lower()
                        for marker, fw in fw_markers.items():
                            if low == marker or marker in low:
                                frameworks.add(fw)
                        for marker, infra in infra_markers.items():
                            if marker in low:
                                infra_deps.add(infra)
                        if str(ver).strip() in ("*", "latest", ""):
                            unpinned.append(name)
                except json.JSONDecodeError:
                    unpinned.append("<invalid-package-json>")

            elif base == "requirements.txt":
                eco = "pip"
                for line in text.splitlines():
                    clean = line.strip()
                    if not clean or clean.startswith("#") or clean.startswith("-"):
                        continue
                    pkg_name = re.split(r"[<>=!~;\s\[]", clean, maxsplit=1)[0].strip()
                    if not pkg_name:
                        continue
                    deps.append(clean)
                    if not any(op in clean for op in ("==", ">=", "~=", "<=", "!=")):
                        unpinned.append(pkg_name)
                    low = pkg_name.lower()
                    for marker, fw in fw_markers.items():
                        if marker in low:
                            frameworks.add(fw)
                    for marker, infra in infra_markers.items():
                        if marker in low:
                            infra_deps.add(infra)

            elif base == "pyproject.toml" and tomllib is not None:
                eco = "python-toml"
                try:
                    data = tomllib.loads(text)
                    proj_deps = data.get("project", {}).get("dependencies", []) or []
                    poetry_deps = data.get("tool", {}).get("poetry", {}).get("dependencies", {}) or {}
                    for item in proj_deps:
                        deps.append(str(item))
                        low = str(item).lower()
                        for m, fw in fw_markers.items():
                            if m in low:
                                frameworks.add(fw)
                        for m, infra in infra_markers.items():
                            if m in low:
                                infra_deps.add(infra)
                    for k, v in poetry_deps.items():
                        if k.lower() == "python":
                            continue
                        deps.append(f"{k} {v}")
                        low = k.lower()
                        for m, fw in fw_markers.items():
                            if m in low:
                                frameworks.add(fw)
                except Exception:
                    unpinned.append("<invalid-pyproject-toml>")

            elif base == "go.mod":
                eco = "go"
                for line in text.splitlines():
                    s = line.strip()
                    if s.startswith("require ") or (" v" in s and not s.startswith("//") and not s.startswith("module ")):
                        deps.append(s)
                        for m, fw in fw_markers.items():
                            if m in s:
                                frameworks.add(fw)

            elif base == "cargo.toml":
                eco = "rust"
                low_text = text.lower()
                for m, fw in fw_markers.items():
                    if m in low_text:
                        frameworks.add(fw)
                deps = [l.strip() for l in text.splitlines() if "=" in l and not l.strip().startswith("#")][:30]

            else:
                eco = "manifest"
                deps = [l.strip() for l in text.splitlines() if l.strip() and not l.strip().startswith("#")][:25]

            manifests.append(
                {
                    "path": rel,
                    "ecosystem": eco,
                    "dependency_count": len(deps),
                    "sample_dependencies": deps[:15],
                    "unpinned_dependencies": unpinned[:15],
                }
            )

        return manifests, frameworks, infra_deps

    def _parse_dockerfiles(self) -> Tuple[List[Dict[str, Any]], List[Dict[str, Any]]]:
        dockerfiles: List[Dict[str, Any]] = []
        findings: List[Dict[str, Any]] = []

        for rel in self.rel_files:
            base = posixpath.basename(rel).lower()
            if base != "dockerfile" and not base.startswith("dockerfile."):
                continue
            text = self._read_text(rel)
            if text is None:
                continue

            base_images: List[str] = []
            exposed_ports: List[int] = []
            has_user = False
            has_healthcheck = False
            cmds: List[str] = []

            for lineno, raw in enumerate(text.splitlines(), start=1):
                line = raw.strip()
                if not line or line.startswith("#"):
                    continue
                upper = line.upper()
                if upper.startswith("FROM "):
                    img = line.split()[1]
                    base_images.append(img)
                    if img.endswith(":latest") or (":" not in img and "@" not in img and "AS" not in upper):
                        findings.append(
                            {
                                "severity": "medium",
                                "category": "container_hygiene",
                                "file": rel,
                                "line": lineno,
                                "title": f"Unpinned base image '{img}'",
                                "description": "Using `:latest` or an unpinned tag compromises reproducible builds.",
                            }
                        )
                elif upper.startswith("EXPOSE "):
                    for tok in line.split()[1:]:
                        port_part = tok.split("/")[0]
                        if port_part.isdigit():
                            exposed_ports.append(int(port_part))
                elif upper.startswith("USER "):
                    user_val = line.split()[1].lower()
                    if user_val not in ("root", "0"):
                        has_user = True
                elif upper.startswith("HEALTHCHECK "):
                    has_healthcheck = True
                elif upper.startswith("CMD ") or upper.startswith("ENTRYPOINT "):
                    cmds.append(line)

                if re.search(r"curl\s+.*\|\s*(?:sh|bash)|wget\s+.*\|\s*(?:sh|bash)", line, re.I):
                    findings.append(
                        {
                            "severity": "high",
                            "category": "supply_chain",
                            "file": rel,
                            "line": lineno,
                            "title": "Piped remote script execution in Dockerfile",
                            "description": "Piping remote scripts directly into a shell creates supply-chain risk.",
                        }
                    )
                if "chmod 777" in line:
                    findings.append(
                        {
                            "severity": "medium",
                            "category": "container_hygiene",
                            "file": rel,
                            "line": lineno,
                            "title": "Overly permissive file mode (chmod 777)",
                            "description": "World-writable filesystem permissions weaken container isolation.",
                        }
                    )

            if not has_user and base_images:
                findings.append(
                    {
                        "severity": "low",
                        "category": "container_hygiene",
                        "file": rel,
                        "line": 1,
                        "title": "Container defaults to root user",
                        "description": f"`{rel}` does not specify a non-root `USER` instruction.",
                    }
                )

            dockerfiles.append(
                {
                    "path": rel,
                    "base_images": base_images,
                    "exposed_ports": exposed_ports,
                    "has_non_root_user": has_user,
                    "has_healthcheck": has_healthcheck,
                    "entrypoint_hint": cmds[0] if cmds else None,
                }
            )

        return dockerfiles, findings

    def _parse_compose(self) -> Tuple[Optional[Dict[str, Any]], List[Dict[str, Any]], List[Dict[str, Any]], List[Tuple[str, str, str, str]]]:
        """Parse docker-compose.yml safely with yaml.safe_load."""
        compose_path = None
        for name in ("docker-compose.yml", "docker-compose.yaml", "compose.yml", "compose.yaml"):
            if name in self.rel_files:
                compose_path = name
                break
        if not compose_path:
            return None, [], [], []

        text = self._read_text(compose_path)
        if text is None:
            return None, [], [], []

        findings: List[Dict[str, Any]] = []
        compose_services: List[Dict[str, Any]] = []
        edges: List[Tuple[str, str, str, str]] = []  # (caller, target, type, source)

        try:
            data = yaml.safe_load(text) or {}
        except Exception as exc:
            findings.append(
                {
                    "severity": "high",
                    "category": "config_error",
                    "file": compose_path,
                    "line": 1,
                    "title": "Invalid YAML syntax in Docker Compose",
                    "description": f"Could not parse `{compose_path}` safely: {exc}",
                }
            )
            return {"path": compose_path, "parse_error": str(exc)}, [], findings, []

        raw_svcs = data.get("services") or {}
        if not isinstance(raw_svcs, dict):
            return {"path": compose_path, "services": []}, [], findings, []

        all_svc_names = {str(k) for k in raw_svcs.keys() if not str(k).endswith("_canary")}

        for svc_name, spec in raw_svcs.items():
            svc = str(svc_name)
            if svc.endswith("_canary") or not isinstance(spec, dict):
                continue

            if spec.get("privileged") is True:
                findings.append(
                    {
                        "severity": "high",
                        "category": "container_security",
                        "file": compose_path,
                        "line": 1,
                        "title": f"Privileged container configured for '{svc}'",
                        "description": "`privileged: true` grants container near-host kernel access.",
                    }
                )

            build_ctx = spec.get("build")
            if isinstance(build_ctx, dict):
                build_dir = str(build_ctx.get("context", "."))
            elif isinstance(build_ctx, str):
                build_dir = build_ctx
            else:
                build_dir = None

            if build_dir:
                build_dir = build_dir.replace("\\", "/").strip("./") or "."

            ports: List[str] = [str(p) for p in (spec.get("ports") or [])]

            # depends_on can be a list or dict
            dep_on = spec.get("depends_on") or []
            dep_list: List[str] = []
            if isinstance(dep_on, dict):
                dep_list = [str(k) for k in dep_on.keys()]
            elif isinstance(dep_on, list):
                dep_list = [str(x) for x in dep_on]

            for target in dep_list:
                if not target.endswith("_canary"):
                    edges.append((svc, target, "docker_depends_on", compose_path))

            # Env variable references to other compose services (e.g. AUTH_URL=http://auth_service:8001)
            env_spec = spec.get("environment") or []
            env_entries: List[str] = []
            if isinstance(env_spec, dict):
                env_entries = [f"{k}={v}" for k, v in env_spec.items()]
            elif isinstance(env_spec, list):
                env_entries = [str(x) for x in env_spec]

            for entry in env_entries:
                for candidate in all_svc_names:
                    if candidate == svc:
                        continue
                    if re.search(rf"(?i)\b{re.escape(candidate)}\b", entry):
                        edges.append((svc, candidate, "env_service_link", compose_path))

            compose_services.append(
                {
                    "name": svc,
                    "path": build_dir or "(image)",
                    "image": spec.get("image"),
                    "ports": ports,
                    "depends_on": dep_list,
                    "source": "docker-compose",
                }
            )

        return {"path": compose_path, "service_count": len(compose_services)}, compose_services, findings, edges

    def _scan_code_patterns(self) -> List[Dict[str, Any]]:
        findings: List[Dict[str, Any]] = []
        seen_keys: Set[Tuple[str, int, str]] = set()

        for rel in self.rel_files:
            _, ext = posixpath.splitext(rel.lower())
            base = posixpath.basename(rel).lower()
            is_env = base.startswith(".env")
            if ext not in (".py", ".js", ".jsx", ".ts", ".tsx", ".mjs", ".cjs", ".go", ".java", ".yml", ".yaml", ".sh") and not is_env:
                continue

            # Ignore test files for secret literal false positives only lightly; still scan source
            text = self._read_text(rel)
            if text is None:
                continue

            lines = text.splitlines()
            for lineno, line in enumerate(lines, start=1):
                for title, regex, sev in SECRET_REGEXES:
                    if regex.search(line):
                        key = (rel, lineno, title)
                        if key not in seen_keys:
                            seen_keys.add(key)
                            findings.append(
                                {
                                    "severity": sev,
                                    "category": "secret_exposure",
                                    "file": rel,
                                    "line": lineno,
                                    "title": title,
                                    "description": f"Potential hardcoded secret detected in `{rel}` line {lineno}; use secrets manager or env vars.",
                                }
                            )

                for title, regex, sev, desc, exts in CODE_PATTERN_REGEXES:
                    if ext in exts or (is_env and ".env" in exts):
                        if regex.search(line):
                            key = (rel, lineno, title)
                            if key not in seen_keys:
                                seen_keys.add(key)
                                findings.append(
                                    {
                                        "severity": sev,
                                        "category": "code_risk",
                                        "file": rel,
                                        "line": lineno,
                                        "title": title,
                                        "description": desc,
                                    }
                                )

            # Python AST syntax check (never executes uploaded code — purely ast.parse)
            if ext == ".py":
                try:
                    ast.parse(text, filename=rel)
                except SyntaxError as exc:
                    findings.append(
                        {
                            "severity": "high",
                            "category": "syntax_error",
                            "file": rel,
                            "line": exc.lineno or 1,
                            "title": "Python syntax error detected",
                            "description": f"Static AST parse failed at line {exc.lineno}: {exc.msg}",
                        }
                    )

        return findings[:40]

    def _discover_code_and_service_topology(
        self,
        compose_services: List[Dict[str, Any]],
        compose_edges: List[Tuple[str, str, str, str]],
        dockerfiles: List[Dict[str, Any]],
    ) -> Tuple[List[Dict[str, Any]], Dict[str, Any], Dict[str, str]]:
        services_by_name: Dict[str, Dict[str, Any]] = {}
        service_path_map: Dict[str, str] = {}

        for svc in compose_services:
            name = svc["name"]
            services_by_name[name] = svc
            if svc.get("path") and svc["path"] not in (".", "(image)"):
                service_path_map[svc["path"]] = name

        # Also infer services from directory layout (`services/*`, `apps/*`, `app/*`, `backend`, `frontend`)
        # or subdirs holding manifests / Dockerfiles
        for df in dockerfiles:
            df_dir = posixpath.dirname(df["path"]) or "."
            if df_dir == ".":
                continue
            inferred = self._service_name_for_dir(df_dir, "root")
            service_path_map.setdefault(df_dir, inferred)
            if inferred not in services_by_name:
                services_by_name[inferred] = {
                    "name": inferred,
                    "path": df_dir,
                    "ports": [str(p) for p in df.get("exposed_ports", [])],
                    "depends_on": [],
                    "source": "dockerfile",
                }

        for rel in self.rel_files:
            base = posixpath.basename(rel).lower()
            if base in MANIFEST_FILENAMES or base in ("main.py", "app.py", "server.py", "server.js", "server.ts", "index.ts", "main.go"):
                d = posixpath.dirname(rel) or "."
                if d == ".":
                    continue
                parts = d.split("/")
                if parts[0] in ("tests", "test", "docs", "scripts", "monitoring"):
                    continue
                inferred = self._service_name_for_dir(d, "root")
                service_path_map.setdefault(d, inferred)
                if inferred not in services_by_name:
                    services_by_name[inferred] = {
                        "name": inferred,
                        "path": d,
                        "ports": [],
                        "depends_on": [],
                        "source": "manifest_or_entrypoint",
                    }

        if not services_by_name:
            # Single-service repository at root
            root_svc = self.root_dir.name
            if root_svc in ("src", "app") or root_svc.startswith("deploymind_ws_"):
                root_svc = "app"
            services_by_name[root_svc] = {
                "name": root_svc,
                "path": ".",
                "ports": [],
                "depends_on": [],
                "source": "single_service_root",
            }
            service_path_map["."] = root_svc

        known_names = set(services_by_name.keys())
        edges: List[Dict[str, Any]] = []
        seen_edge_keys: Set[Tuple[str, str, str, str]] = set()

        for caller, target, dep_type, src_file in compose_edges:
            k = (caller, target, dep_type, src_file)
            if k not in seen_edge_keys and caller != target:
                seen_edge_keys.add(k)
                edges.append({"caller": caller, "target": target, "type": dep_type, "details": target, "source_file": src_file})

        # Build port map from discovered services for localhost:<port> call detection
        port_map: Dict[str, str] = {}
        for svc_name, svc_info in services_by_name.items():
            for p_raw in svc_info.get("ports", []):
                # "8080:8000" -> host/container port
                for part in str(p_raw).split(":"):
                    clean_p = part.split("/")[0].strip()
                    if clean_p.isdigit():
                        port_map[clean_p] = svc_name

        # Scan source files for inter-service HTTP calls & service hostname/env references
        url_re = re.compile(r'https?://([a-zA-Z0-9_\-\.]+)(?::(\d+))?(/[^\s"\'\`\)]*)?')
        for rel in self.rel_files:
            _, ext = posixpath.splitext(rel.lower())
            if ext not in (".py", ".js", ".jsx", ".ts", ".tsx", ".mjs", ".go", ".yml", ".yaml", ".env"):
                continue
            caller = self.map_file_to_service(rel, service_path_map, fallback=next(iter(known_names)))
            text = self._read_text(rel)
            if not text:
                continue

            for host, port, ep in url_re.findall(text):
                target = None
                if host in known_names:
                    target = host
                else:
                    for candidate in known_names:
                        if candidate.replace("-", "_") == host.replace("-", "_"):
                            target = candidate
                            break
                if not target and host in ("localhost", "127.0.0.1", "0.0.0.0") and port in port_map:
                    target = port_map[port]
                elif not target and port in port_map and host not in ("example.com", "github.com", "api.github.com"):
                    target = port_map[port]

                if target and target != caller:
                    url_full = f"http://{host}" + (f":{port}" if port else "") + (ep or "")
                    k = (caller, target, "http_call", rel)
                    if k not in seen_edge_keys:
                        seen_edge_keys.add(k)
                        edges.append(
                            {
                                "caller": caller,
                                "target": target,
                                "type": "http_call",
                                "details": url_full,
                                "source_file": rel,
                            }
                        )

        all_nodes = sorted(known_names | {e["caller"] for e in edges} | {e["target"] for e in edges})
        graph: Dict[str, List[str]] = {n: [] for n in all_nodes}
        for e in edges:
            if e["target"] not in graph[e["caller"]]:
                graph[e["caller"]].append(e["target"])

        dep_graph_dict = {
            "services": all_nodes,
            "dependencies": edges,
            "graph": graph,
        }
        return list(services_by_name.values()), dep_graph_dict, service_path_map

    @staticmethod
    def map_file_to_service(
        file_path: str,
        service_path_map: Dict[str, str],
        fallback: str = "root",
    ) -> str:
        norm = file_path.strip().replace("\\", "/").lstrip("./")
        # Longest prefix match first
        for prefix in sorted(service_path_map.keys(), key=len, reverse=True):
            if prefix == ".":
                continue
            if norm == prefix or norm.startswith(prefix + "/"):
                return service_path_map[prefix]
        parts = [p for p in norm.split("/") if p]
        if len(parts) > 1 and parts[0] in ("app", "apps", "services", "packages"):
            return parts[1]
        if len(parts) > 1 and parts[0] in service_path_map.values():
            return parts[0]
        if len(parts) == 1 and parts[0].lower() in ("dockerfile", "docker-compose.yml", "docker-compose.yaml", "requirements.txt", "package.json"):
            return "root"
        return fallback

    def analyze(self) -> ProjectAnalysisSummary:
        languages, directory_summary = self._detect_languages()
        manifests, frameworks, infra_deps = self._parse_manifests()
        dockerfiles, df_findings = self._parse_dockerfiles()
        compose_info, compose_services, compose_findings, compose_edges = self._parse_compose()
        code_findings = self._scan_code_patterns()
        services, dep_graph, service_path_map = self._discover_code_and_service_topology(
            compose_services=compose_services,
            compose_edges=compose_edges,
            dockerfiles=dockerfiles,
        )

        # Important configs list
        important_configs = [
            rel
            for rel in self.rel_files
            if any(pat in rel.lower() for pat in CRITICAL_CONFIG_PATTERNS)
        ][:30]

        # Identify critical hub services (exposed gateways/proxies or high incoming degree)
        critical: Set[str] = set()
        graph: Dict[str, List[str]] = dep_graph.get("graph", {})
        incoming_counts: Dict[str, int] = {s: 0 for s in dep_graph.get("services", [])}
        for caller, targets in graph.items():
            for tgt in targets:
                incoming_counts[tgt] = incoming_counts.get(tgt, 0) + 1
            if len(targets) >= 2 or any(tok in caller.lower() for tok in ("gateway", "proxy", "ingress", "bff", "api")):
                critical.add(caller)
        for svc, inc in incoming_counts.items():
            if inc >= 2:
                critical.add(svc)

        if compose_info or dockerfiles:
            frameworks.add("Docker")
        if compose_info:
            frameworks.add("Docker Compose")

        return ProjectAnalysisSummary(
            languages=languages,
            frameworks=sorted(frameworks),
            services=services,
            manifests=manifests,
            dockerfiles=dockerfiles,
            compose_config=compose_info,
            important_configs=important_configs,
            dependency_graph=dep_graph,
            risky_patterns=(code_findings + df_findings + compose_findings)[:50],
            critical_services=sorted(critical),
            infrastructure_dependencies=sorted(infra_deps),
            service_path_map=service_path_map,
            directory_summary=directory_summary,
        )
