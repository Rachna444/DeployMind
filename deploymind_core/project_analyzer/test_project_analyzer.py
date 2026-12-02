import io
import json
import stat
import tarfile
import unittest
import zipfile
from pathlib import Path
from unittest.mock import patch

from fastapi.testclient import TestClient

from app.gateway.main import app
from deploymind_core.project_analyzer import archive as archive_mod
from deploymind_core.project_analyzer.archive import (
    ArchiveValidationError,
    _validate_and_normalize_member_path,
    safe_extract_archive,
)


def _make_zip(entries: dict) -> bytes:
    buf = io.BytesIO()
    with zipfile.ZipFile(buf, "w", compression=zipfile.ZIP_DEFLATED) as zf:
        for name, content in entries.items():
            if isinstance(content, tuple):
                # (data, external_attr)
                info = zipfile.ZipInfo(name)
                info.external_attr = content[1]
                zf.writestr(info, content[0])
            else:
                zf.writestr(name, content)
    return buf.getvalue()


def _sample_multi_service_entries(prefix: str = "shop-app-main/", extra_secret: bool = False) -> dict:
    secret_line = 'AWS_KEY = "AKIA1234567890ABCDEF"\n' if extra_secret else ""
    return {
        f"{prefix}docker-compose.yml": """services:
  api_gateway:
    build: ./services/api_gateway
    ports:
      - "8080:8080"
    depends_on:
      - orders_service
  orders_service:
    build: ./services/orders_service
    ports:
      - "8081:8081"
    depends_on:
      - billing_worker
  billing_worker:
    build: ./services/billing_worker
    ports:
      - "8082:8082"
""",
        f"{prefix}services/api_gateway/Dockerfile": "FROM python:3.11-slim\nEXPOSE 8080\nUSER appuser\n",
        f"{prefix}services/api_gateway/package.json": json.dumps(
            {"name": "api-gateway", "dependencies": {"express": "^4.18.2", "axios": "^1.6.0"}}
        ),
        f"{prefix}services/api_gateway/index.js": (
            'const express = require("express");\n'
            'const url = "http://orders_service:8081/orders";\n'
        ),
        f"{prefix}services/orders_service/requirements.txt": "fastapi==0.110.0\npsycopg2-binary==2.9.9\n",
        f"{prefix}services/orders_service/main.py": (
            "from fastapi import FastAPI\n"
            + secret_line
            + 'WORKER_URL = "http://billing_worker:8082/charge"\n'
            "app = FastAPI()\n"
        ),
        f"{prefix}services/billing_worker/requirements.txt": "fastapi==0.110.0\nredis==5.0.0\n",
        f"{prefix}services/billing_worker/main.py": "def charge():\n    return {'ok': True}\n",
    }


class TestArchiveSecurityAndAnalysis(unittest.TestCase):
    def setUp(self):
        self.client = TestClient(app)

    def test_valid_zip_extracts_cleanly_never_executes_code_and_strips_wrapper(self):
        sentinel = Path("should_never_exist_execution_marker.txt")
        if sentinel.exists():
            sentinel.unlink()

        entries = _sample_multi_service_entries()
        # Inject Python side-effect payload; static analysis must NEVER execute it
        entries["shop-app-main/services/billing_worker/evil_side_effect.py"] = (
            "open('should_never_exist_execution_marker.txt', 'w').write('executed!')\n"
        )
        payload = _make_zip(entries)

        res = self.client.post(
            "/projects/inspect",
            files={"archive": ("shop-app.zip", payload, "application/zip")},
        )
        self.assertEqual(res.status_code, 200, res.text)
        data = res.json()
        self.assertFalse(sentinel.exists(), "Uploaded Python code must NEVER be executed")
        self.assertEqual(data["stripped_prefix"], "shop-app-main")
        self.assertEqual(data["execution_policy"], "static_only_no_code_executed")

        service_names = {s["name"] for s in data["summary"]["services"]}
        self.assertEqual(service_names, {"api_gateway", "orders_service", "billing_worker"})
        self.assertIn("Express.js", data["summary"]["frameworks"])
        self.assertIn("FastAPI", data["summary"]["frameworks"])
        self.assertIn("PostgreSQL", data["summary"]["infrastructure_dependencies"])
        self.assertIn("Redis", data["summary"]["infrastructure_dependencies"])

    def test_valid_targz_archive_accepted(self):
        buf = io.BytesIO()
        with tarfile.open(fileobj=buf, mode="w:gz") as tf:
            code = b"from fastapi import FastAPI\napp = FastAPI()\n"
            info = tarfile.TarInfo("app/main.py")
            info.size = len(code)
            tf.addfile(info, io.BytesIO(code))
            reqs = b"fastapi==0.110.0\n"
            rinfo = tarfile.TarInfo("requirements.txt")
            rinfo.size = len(reqs)
            tf.addfile(rinfo, io.BytesIO(reqs))

        res = self.client.post(
            "/projects/analyze-archive",
            files={"archive": ("sample-app.tar.gz", buf.getvalue(), "application/gzip")},
        )
        self.assertEqual(res.status_code, 200, res.text)
        body = res.json()
        self.assertEqual(body["analysis_scope"], "external_project")
        self.assertEqual(body["validation_mode"], "static_inspection")
        self.assertIn(body["final_decision"], ("SAFE", "CANARY"))

    def test_baseline_zip_comparison_detects_real_diff_and_blast_radius(self):
        v1 = _sample_multi_service_entries(prefix="app-v1/")
        v2 = _sample_multi_service_entries(prefix="app-v2/")
        # Modify deeply depended-on billing_worker & root docker-compose + orders requirements
        v2["app-v2/services/billing_worker/main.py"] = "\n".join(
            [f"LINE_{i} = {i}" for i in range(40)] + ["def charge():\n    return {'ok': True}"]
        )
        v2["app-v2/services/orders_service/requirements.txt"] += "celery\n"
        v2["app-v2/docker-compose.yml"] += "\n# updated compose\n"

        res = self.client.post(
            "/projects/analyze-archive",
            files={
                "archive": ("app-v2.zip", _make_zip(v2), "application/zip"),
                "baseline_archive": ("app-v1.zip", _make_zip(v1), "application/zip"),
            },
        )
        self.assertEqual(res.status_code, 200, res.text)
        body = res.json()
        self.assertEqual(body["project_overview"]["baseline_mode"], "baseline_archive_diff")
        self.assertEqual(body["validation_mode"], "static_inspection")
        changed_paths = {c["file_path"] for c in body["changed_files"]}
        self.assertIn("services/billing_worker/main.py", changed_paths)
        # Blast radius traverses billing_worker <- orders_service <- api_gateway
        self.assertGreaterEqual(body["blast_radius"]["total_affected_service_count"], 1)
        self.assertEqual(body["final_decision"], "CANARY")

    def test_critical_secret_in_archive_triggers_blocked_decision(self):
        entries = _sample_multi_service_entries(extra_secret=True)
        res = self.client.post(
            "/projects/analyze-archive",
            files={"archive": ("secret-leak.zip", _make_zip(entries), "application/zip")},
        )
        self.assertEqual(res.status_code, 200, res.text)
        body = res.json()
        self.assertEqual(body["validation_results"]["static_security_scan"], "FAIL")
        self.assertEqual(body["final_decision"], "BLOCKED")

    def test_reject_unsupported_file_extension_and_invalid_magic_bytes(self):
        res_ext = self.client.post(
            "/projects/inspect",
            files={"archive": ("not_an_archive.py", b"print('hi')", "text/plain")},
        )
        self.assertEqual(res_ext.status_code, 415)

        res_magic = self.client.post(
            "/projects/inspect",
            files={"archive": ("fake.zip", b"not-zip-header-bytes", "application/zip")},
        )
        self.assertEqual(res_magic.status_code, 400)

    def test_reject_path_traversal_entries(self):
        for evil_name in [
            "../../etc/passwd",
            "/etc/shadow",
            "C:\\Windows\\win.ini",
            "C:/Windows/win.ini",
            "app/../../../outside.py",
        ]:
            payload = _make_zip({evil_name: "evil = True"})
            with self.assertRaises(ArchiveValidationError):
                safe_extract_archive(payload, filename="evil.zip")

            res = self.client.post(
                "/projects/inspect",
                files={"archive": ("evil.zip", payload, "application/zip")},
            )
            self.assertEqual(res.status_code, 400, f"Expected 400 for {evil_name}")

        with self.assertRaises(ArchiveValidationError):
            _validate_and_normalize_member_path("good.py\x00.txt")

        # Also test path traversal + null byte inside tar.gz
        tbuf = io.BytesIO()
        with tarfile.open(fileobj=tbuf, mode="w:gz") as tf:
            tinfo = tarfile.TarInfo("app/../../escape.py")
            tinfo.size = 6
            tf.addfile(tinfo, io.BytesIO(b"x = 1\n"))
        with self.assertRaises(ArchiveValidationError):
            safe_extract_archive(tbuf.getvalue(), filename="evil.tar.gz")

    def test_reject_zip_and_tar_symlinks(self):
        symlink_attr = (stat.S_IFLNK | 0o777) << 16
        zip_sym = _make_zip({"link_to_etc": (b"/etc/passwd", symlink_attr)})
        with self.assertRaises(ArchiveValidationError):
            safe_extract_archive(zip_sym, filename="sym.zip")

        buf = io.BytesIO()
        with tarfile.open(fileobj=buf, mode="w:gz") as tf:
            info = tarfile.TarInfo("sym_etc")
            info.type = tarfile.SYMTYPE
            info.linkname = "/etc/passwd"
            tf.addfile(info)
        with self.assertRaises(ArchiveValidationError):
            safe_extract_archive(buf.getvalue(), filename="sym.tar.gz")

    def test_reject_dangerous_executable_and_unrecognized_archive(self):
        exe_zip = _make_zip({"malware.exe": b"MZ...", "app.py": "x=1\n"})
        res_exe = self.client.post(
            "/projects/inspect",
            files={"archive": ("exe.zip", exe_zip, "application/zip")},
        )
        self.assertEqual(res_exe.status_code, 400)

        bin_only_zip = _make_zip({"assets/photo.png": b"\x89PNG\r\n\x1a\n"})
        res_bin = self.client.post(
            "/projects/inspect",
            files={"archive": ("images.zip", bin_only_zip, "application/zip")},
        )
        self.assertEqual(res_bin.status_code, 415)

    def test_enforce_file_count_and_size_limits(self):
        too_many = {f"src/file_{i}.py": "x=1\n" for i in range(6)}
        with patch.object(archive_mod, "MAX_FILE_COUNT", 4):
            with self.assertRaises(ArchiveValidationError):
                safe_extract_archive(_make_zip(too_many), filename="many.zip")

        with patch.object(archive_mod, "MAX_UNCOMPRESSED_BYTES", 500):
            big_payload = _make_zip({"app.py": "x = '" + ("A" * 1200) + "'\n"})
            with self.assertRaises(ArchiveValidationError):
                safe_extract_archive(big_payload, filename="big.zip")

        with patch.object(archive_mod, "MAX_COMPRESSED_BYTES", 100):
            with self.assertRaises(ArchiveValidationError):
                safe_extract_archive(_make_zip({"app.py": "x = '" + ("B" * 400) + "'\n"}), filename="over.zip")


if __name__ == "__main__":
    unittest.main()
