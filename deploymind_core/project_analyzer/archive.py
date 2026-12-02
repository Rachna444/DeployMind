"""
Isolated, non-executing archive ingestion for DeployMind.

Guarantees:
- Only extracts `.zip`, `.tar.gz`, or `.tgz` archives inside an isolated temporary directory.
- Never executes any uploaded file, script, hook, or package manager.
- Enforces strict size, file count, single-file, nesting depth, and zip-bomb ratio limits.
- Rejects path traversal (`..`, drive letters, absolute paths), null bytes, symlinks,
  hardlinks, FIFOs, and block/char device entries BEFORE writing to disk.
- Rejects archives containing dangerous compiled binaries or zero recognizable code/config files.
"""

from __future__ import annotations

import io
import os
import posixpath
import shutil
import stat
import tarfile
import tempfile
import zipfile
from dataclasses import dataclass, field
from pathlib import Path
from typing import Dict, List, Optional, Tuple


MAX_COMPRESSED_BYTES = 25 * 1024 * 1024  # 25 MB upload cap
MAX_UNCOMPRESSED_BYTES = 100 * 1024 * 1024  # 100 MB extracted total cap
MAX_SINGLE_FILE_BYTES = 5 * 1024 * 1024  # 5 MB per file cap
MAX_FILE_COUNT = 2000
MAX_PATH_DEPTH = 20
MAX_COMPRESSION_RATIO = 100.0  # Zip bomb heuristic

SUPPORTED_ARCHIVE_SUFFIXES = (".zip", ".tar.gz", ".tgz")

IGNORED_DIRS = {
    ".git",
    "node_modules",
    "__pycache__",
    ".pytest_cache",
    ".mypy_cache",
    ".ruff_cache",
    ".venv",
    "venv",
    "env",
    "dist",
    "build",
    ".next",
    ".nuxt",
    "coverage",
    "target",
}

DANGEROUS_BINARY_EXTENSIONS = {
    ".exe",
    ".dll",
    ".so",
    ".dylib",
    ".msi",
    ".bat",
    ".cmd",
    ".com",
    ".scr",
    ".pif",
    ".vbs",
    ".cpl",
    ".sys",
}

RECOGNIZABLE_CODE_OR_CONFIG_EXTENSIONS = {
    ".py", ".pyi",
    ".js", ".jsx", ".mjs", ".cjs", ".ts", ".tsx",
    ".go", ".rs", ".java", ".kt", ".rb", ".php", ".cs",
    ".json", ".yml", ".yaml", ".toml", ".ini", ".cfg", ".conf",
    ".env", ".sh", ".sql", ".prisma", ".graphql",
    ".html", ".css", ".scss", ".md", ".txt",
}

RECOGNIZABLE_FILENAMES = {
    "dockerfile",
    "docker-compose.yml",
    "docker-compose.yaml",
    "makefile",
    "procfile",
    "gemfile",
    "go.mod",
    "cargo.toml",
    "requirements.txt",
    "pyproject.toml",
    "pipfile",
    "package.json",
    "tsconfig.json",
    "pom.xml",
    "build.gradle",
    "build.gradle.kts",
    ".gitignore",
    ".dockerignore",
}


class ArchiveValidationError(ValueError):
    """Raised when an uploaded archive violates security or format limits."""

    def __init__(self, message: str, status_code: int = 400):
        super().__init__(message)
        self.status_code = status_code


@dataclass
class ExtractedWorkspace:
    """Represents an isolated extracted project tree inside a temporary directory."""

    root_dir: Path
    workspace_parent: Path
    archive_name: str
    archive_format: str
    compressed_bytes: int
    uncompressed_bytes: int
    total_files: int
    analyzed_files: List[str] = field(default_factory=list)
    ignored_entries_count: int = 0
    stripped_prefix: Optional[str] = None

    def cleanup(self) -> None:
        shutil.rmtree(self.workspace_parent, ignore_errors=True)

    def __enter__(self) -> "ExtractedWorkspace":
        return self

    def __exit__(self, exc_type, exc_val, exc_tb) -> None:
        self.cleanup()


def _detect_archive_format(filename: str, payload: bytes) -> str:
    lower = (filename or "").strip().lower()
    if not any(lower.endswith(ext) for ext in SUPPORTED_ARCHIVE_SUFFIXES):
        raise ArchiveValidationError(
            f"Unsupported archive format for '{filename}'. Upload a .zip, .tar.gz, or .tgz archive.",
            status_code=415,
        )
    if not payload:
        raise ArchiveValidationError("Uploaded archive is empty (0 bytes).", status_code=400)
    if len(payload) > MAX_COMPRESSED_BYTES:
        raise ArchiveValidationError(
            f"Archive size ({len(payload) / (1024 * 1024):.2f} MB) exceeds maximum limit of "
            f"{MAX_COMPRESSED_BYTES // (1024 * 1024)} MB.",
            status_code=413,
        )

    if lower.endswith(".zip"):
        if not payload[:4].startswith(b"PK"):
            raise ArchiveValidationError(
                "Invalid ZIP archive: file header does not match ZIP magic bytes.",
                status_code=400,
            )
        return "zip"

    # .tar.gz or .tgz
    if not payload[:2] == b"\x1f\x8b":
        raise ArchiveValidationError(
            "Invalid gzip tar archive: file header does not match gzip magic bytes.",
            status_code=400,
        )
    return "tar.gz"


def _validate_and_normalize_member_path(raw_name: str) -> Optional[str]:
    """Validate an archive entry path against traversal, absolute paths, and excessive depth.

    Returns normalized POSIX relative path, or None if the entry represents root '.'.
    """
    if "\x00" in raw_name:
        raise ArchiveValidationError(f"Malicious archive entry rejected (null byte in path): {raw_name!r}")

    unified = raw_name.replace("\\", "/").strip("/")
    if not unified or unified == ".":
        return None

    # Reject Windows drive letters (e.g., C:/...) or UNC paths or explicit leading slashes in raw input
    if raw_name.startswith("/") or raw_name.startswith("\\") or (len(unified) >= 2 and unified[1] == ":"):
        raise ArchiveValidationError(f"Path traversal / absolute path rejected: {raw_name!r}")

    parts = [p for p in unified.split("/") if p != "."]
    if not parts:
        return None

    for part in parts:
        if part == ".." or part.startswith(".."):
            raise ArchiveValidationError(f"Path traversal segment '..' rejected in entry: {raw_name!r}")
        if ":" in part:
            raise ArchiveValidationError(f"Invalid path character ':' rejected in entry: {raw_name!r}")

    if len(parts) > MAX_PATH_DEPTH:
        raise ArchiveValidationError(
            f"Archive path nesting depth ({len(parts)}) exceeds maximum of {MAX_PATH_DEPTH}: {raw_name!r}"
        )

    normalized = posixpath.join(*parts)
    if normalized.startswith("..") or posixpath.isabs(normalized):
        raise ArchiveValidationError(f"Unsafe archive entry path rejected: {raw_name!r}")
    return normalized


def _is_ignored_path(rel_path: str) -> bool:
    parts = rel_path.split("/")
    return any(part in IGNORED_DIRS for part in parts[:-1]) or (parts[0] in IGNORED_DIRS)


def _is_recognizable_project_file(rel_path: str) -> bool:
    name_lower = posixpath.basename(rel_path).lower()
    if name_lower in RECOGNIZABLE_FILENAMES or name_lower.startswith("dockerfile."):
        return True
    _, ext = posixpath.splitext(name_lower)
    return ext in RECOGNIZABLE_CODE_OR_CONFIG_EXTENSIONS


def _safe_target_path(base_dir: Path, rel_path: str) -> Path:
    resolved_base = base_dir.resolve()
    target = (resolved_base / Path(*rel_path.split("/"))).resolve()
    try:
        target.relative_to(resolved_base)
    except ValueError as exc:
        raise ArchiveValidationError(f"Resolved path escapes sandbox directory: {rel_path!r}") from exc
    return target


def _maybe_strip_top_folder(extract_dir: Path, file_paths: List[str]) -> Tuple[Path, Optional[str], List[str]]:
    """Unwrap single outer directory (e.g., `repo-main/...`) so baseline ZIPs align cleanly."""
    if not file_paths:
        return extract_dir, None, []
    top_segments = {p.split("/")[0] for p in file_paths}
    if len(top_segments) == 1:
        only_top = next(iter(top_segments))
        # Only unwrap if every entry is inside that folder and that folder is a real subdir
        candidate = extract_dir / only_top
        if candidate.is_dir() and all("/" in p for p in file_paths):
            prefix = only_top + "/"
            stripped = [p[len(prefix):] for p in file_paths]
            return candidate, only_top, stripped
    return extract_dir, None, file_paths


def safe_extract_archive(
    payload: bytes,
    filename: str = "project.zip",
    base_temp_dir: Optional[Path] = None,
) -> ExtractedWorkspace:
    """Safely inspect, validate, and extract an uploaded archive into an isolated temp folder."""
    fmt = _detect_archive_format(filename, payload)

    parent_kw = {"dir": str(base_temp_dir)} if base_temp_dir else {}
    workspace_parent = Path(tempfile.mkdtemp(prefix="deploymind_ws_", **parent_kw))
    extract_dir = workspace_parent / "src"
    extract_dir.mkdir(parents=True, exist_ok=True)

    extracted_files: List[str] = []
    total_uncompressed = 0
    ignored_count = 0

    try:
        if fmt == "zip":
            try:
                zf = zipfile.ZipFile(io.BytesIO(payload), "r")
            except zipfile.BadZipFile as exc:
                raise ArchiveValidationError(f"Corrupted ZIP archive: {exc}") from exc

            with zf:
                infos = zf.infolist()
                if len(infos) > MAX_FILE_COUNT * 2:
                    raise ArchiveValidationError(
                        f"Archive entry count ({len(infos)}) exceeds safety limit ({MAX_FILE_COUNT * 2})."
                    )

                file_count = 0
                for info in infos:
                    if info.flag_bits & 0x1:
                        raise ArchiveValidationError(
                            f"Encrypted ZIP entry rejected ({info.filename}); upload unencrypted archives only."
                        )

                    # Reject UNIX symlinks / special modes stored in external_attr upper 16 bits
                    unix_mode = (info.external_attr >> 16) & 0o170000
                    if unix_mode and unix_mode in (stat.S_IFLNK, stat.S_IFIFO, stat.S_IFCHR, stat.S_IFBLK, stat.S_IFSOCK):
                        raise ArchiveValidationError(
                            f"Unsafe special file or symlink rejected in ZIP: {info.filename!r}"
                        )

                    rel = _validate_and_normalize_member_path(info.filename)
                    if not rel or info.is_dir():
                        continue

                    if info.file_size > MAX_SINGLE_FILE_BYTES:
                        raise ArchiveValidationError(
                            f"File '{rel}' exceeds per-file size limit ({MAX_SINGLE_FILE_BYTES // (1024 * 1024)} MB)."
                        )

                    # Pre-check declared uncompressed size + bomb ratio
                    total_uncompressed += max(0, info.file_size)
                    if total_uncompressed > MAX_UNCOMPRESSED_BYTES:
                        raise ArchiveValidationError(
                            f"Total extracted size exceeds limit ({MAX_UNCOMPRESSED_BYTES // (1024 * 1024)} MB)."
                        )

                    if info.compress_size > 0 and (info.file_size / info.compress_size) > MAX_COMPRESSION_RATIO and info.file_size > 1024 * 1024:
                        raise ArchiveValidationError(
                            f"Suspicious compression ratio detected in '{rel}' (possible zip bomb)."
                        )

                    if _is_ignored_path(rel):
                        ignored_count += 1
                        continue

                    _, ext = posixpath.splitext(rel.lower())
                    if ext in DANGEROUS_BINARY_EXTENSIONS:
                        raise ArchiveValidationError(
                            f"Unsupported or potentially unsafe binary file rejected: '{rel}' ({ext})."
                        )

                    file_count += 1
                    if file_count > MAX_FILE_COUNT:
                        raise ArchiveValidationError(
                            f"File count exceeds maximum limit of {MAX_FILE_COUNT} files."
                        )

                    target = _safe_target_path(extract_dir, rel)
                    target.parent.mkdir(parents=True, exist_ok=True)

                    # Stream read and double-check actual decompressed bytes to foil spoofed ZIP headers
                    actual_written = 0
                    with zf.open(info, "r") as src, open(target, "wb") as dst:
                        while True:
                            chunk = src.read(65536)
                            if not chunk:
                                break
                            actual_written += len(chunk)
                            if actual_written > MAX_SINGLE_FILE_BYTES:
                                raise ArchiveValidationError(
                                    f"Decompressed stream for '{rel}' exceeded per-file safety limit."
                                )
                            if (total_uncompressed - max(0, info.file_size) + actual_written) > MAX_UNCOMPRESSED_BYTES:
                                raise ArchiveValidationError("Decompressed archive exceeded total safety limit.")
                            dst.write(chunk)

                    # Adjust tracked uncompressed total to true streamed byte count
                    total_uncompressed = total_uncompressed - max(0, info.file_size) + actual_written
                    extracted_files.append(rel)

        else:
            # tar.gz / tgz
            try:
                tf = tarfile.open(fileobj=io.BytesIO(payload), mode="r:gz")
            except (tarfile.TarError, EOFError) as exc:
                raise ArchiveValidationError(f"Corrupted tar.gz archive: {exc}") from exc

            with tf:
                file_count = 0
                for member in tf:
                    if member.issym() or member.islnk() or member.isdev() or member.ischr() or member.isblk() or member.isfifo():
                        raise ArchiveValidationError(
                            f"Unsafe symlink/hardlink/device rejected in tar archive: {member.name!r}"
                        )

                    rel = _validate_and_normalize_member_path(member.name)
                    if not rel or member.isdir():
                        continue
                    if not member.isreg():
                        continue

                    if member.size > MAX_SINGLE_FILE_BYTES:
                        raise ArchiveValidationError(
                            f"File '{rel}' exceeds per-file limit ({MAX_SINGLE_FILE_BYTES // (1024 * 1024)} MB)."
                        )

                    if _is_ignored_path(rel):
                        ignored_count += 1
                        continue

                    _, ext = posixpath.splitext(rel.lower())
                    if ext in DANGEROUS_BINARY_EXTENSIONS:
                        raise ArchiveValidationError(
                            f"Unsupported or potentially unsafe binary file rejected: '{rel}' ({ext})."
                        )

                    file_count += 1
                    if file_count > MAX_FILE_COUNT:
                        raise ArchiveValidationError(
                            f"File count exceeds maximum limit of {MAX_FILE_COUNT} files."
                        )

                    target = _safe_target_path(extract_dir, rel)
                    target.parent.mkdir(parents=True, exist_ok=True)
                    src = tf.extractfile(member)
                    if src is None:
                        continue
                    with src, open(target, "wb") as dst:
                        actual_written = 0
                        while True:
                            chunk = src.read(65536)
                            if not chunk:
                                break
                            actual_written += len(chunk)
                            total_uncompressed += len(chunk)
                            if actual_written > MAX_SINGLE_FILE_BYTES:
                                raise ArchiveValidationError(f"Tar entry '{rel}' exceeded per-file size limit.")
                            if total_uncompressed > MAX_UNCOMPRESSED_BYTES:
                                raise ArchiveValidationError("Extracted tar archive exceeded total size limit.")
                            dst.write(chunk)

                    extracted_files.append(rel)

        if not extracted_files:
            raise ArchiveValidationError(
                "Archive contains no analyzable project files after filtering build/dependency directories."
            )

        recognizable = [f for f in extracted_files if _is_recognizable_project_file(f)]
        if not recognizable:
            raise ArchiveValidationError(
                "Unsupported project contents: no recognized source code, configuration, or dependency manifest files found.",
                status_code=415,
            )

        root_dir, stripped_prefix, normalized_files = _maybe_strip_top_folder(extract_dir, extracted_files)

        return ExtractedWorkspace(
            root_dir=root_dir,
            workspace_parent=workspace_parent,
            archive_name=filename,
            archive_format=fmt,
            compressed_bytes=len(payload),
            uncompressed_bytes=total_uncompressed,
            total_files=len(normalized_files),
            analyzed_files=sorted(normalized_files),
            ignored_entries_count=ignored_count,
            stripped_prefix=stripped_prefix,
        )
    except Exception:
        shutil.rmtree(workspace_parent, ignore_errors=True)
        raise
