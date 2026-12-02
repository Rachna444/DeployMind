"""
Baseline comparison and synthetic change diff generation utilities.

Generates standard `git diff` format strings (`diff --git a/... b/...`) so DeployMind's
existing `ChangeAnalyzer` parses line churn, change types, and file paths identically.
"""

from __future__ import annotations

import difflib
from pathlib import Path
from typing import Dict, Iterable, List, Optional


TEXT_READ_LIMIT = 512 * 1024  # 512 KB per file for text diffing


def _is_binary_bytes(sample: bytes) -> bool:
    if b"\x00" in sample:
        return True
    return False


def _read_text_lines(path: Path) -> Optional[List[str]]:
    try:
        raw = path.read_bytes()
    except OSError:
        return None
    if len(raw) > TEXT_READ_LIMIT or _is_binary_bytes(raw[:4096]):
        return None
    text = raw.decode("utf-8", errors="replace")
    return text.splitlines(keepends=False)


def read_project_file_list(root_dir: Path, rel_paths: Iterable[str]) -> List[Dict[str, object]]:
    """Return metadata for indexed files inside an extracted workspace."""
    items: List[Dict[str, object]] = []
    for rel in sorted(rel_paths):
        full = root_dir / Path(*rel.split("/"))
        if not full.is_file():
            continue
        size = full.stat().st_size
        lines = _read_text_lines(full)
        items.append(
            {
                "path": rel,
                "size_bytes": size,
                "line_count": len(lines) if lines is not None else None,
                "is_text": lines is not None,
            }
        )
    return items


def generate_workspace_diff(
    candidate_root: Path,
    candidate_files: Iterable[str],
    baseline_root: Path,
    baseline_files: Iterable[str],
) -> str:
    """Compute a unified git-style diff from `baseline_root` -> `candidate_root`."""
    cand_set = set(candidate_files)
    base_set = set(baseline_files)
    all_paths = sorted(cand_set | base_set)

    chunks: List[str] = []
    for rel in all_paths:
        cand_path = candidate_root / Path(*rel.split("/"))
        base_path = baseline_root / Path(*rel.split("/"))
        in_cand = rel in cand_set and cand_path.is_file()
        in_base = rel in base_set and base_path.is_file()

        if in_cand and not in_base:
            cand_lines = _read_text_lines(cand_path)
            if cand_lines is None:
                cand_lines = ["Binary file added"]
            diff_lines = list(
                difflib.unified_diff(
                    [],
                    cand_lines,
                    fromfile="/dev/null",
                    tofile=f"b/{rel}",
                    lineterm="",
                )
            )
            chunks.append(f"diff --git a/{rel} b/{rel}")
            chunks.append("new file mode 100644")
            chunks.extend(diff_lines)
        elif in_base and not in_cand:
            base_lines = _read_text_lines(base_path)
            if base_lines is None:
                base_lines = ["Binary file deleted"]
            diff_lines = list(
                difflib.unified_diff(
                    base_lines,
                    [],
                    fromfile=f"a/{rel}",
                    tofile="/dev/null",
                    lineterm="",
                )
            )
            chunks.append(f"diff --git a/{rel} b/{rel}")
            chunks.append("deleted file mode 100644")
            chunks.extend(diff_lines)
        elif in_cand and in_base:
            base_bytes = base_path.read_bytes()
            cand_bytes = cand_path.read_bytes()
            if base_bytes == cand_bytes:
                continue
            base_lines = _read_text_lines(base_path)
            cand_lines = _read_text_lines(cand_path)
            if base_lines is None or cand_lines is None:
                chunks.append(f"diff --git a/{rel} b/{rel}")
                chunks.append(f"--- a/{rel}")
                chunks.append(f"+++ b/{rel}")
                chunks.append("@@ -1,1 +1,1 @@")
                chunks.append("-binary baseline")
                chunks.append("+binary candidate")
            else:
                diff_lines = list(
                    difflib.unified_diff(
                        base_lines,
                        cand_lines,
                        fromfile=f"a/{rel}",
                        tofile=f"b/{rel}",
                        lineterm="",
                    )
                )
                if diff_lines:
                    chunks.append(f"diff --git a/{rel} b/{rel}")
                    chunks.extend(diff_lines)

    return "\n".join(chunks)


def generate_selection_diff(
    project_root: Path,
    selected_paths: Iterable[str],
    change_kind: str = "modified",
) -> str:
    """Construct a scoped git-style diff when a developer selects specific files in an archive."""
    chunks: List[str] = []
    for raw_rel in sorted(set(selected_paths)):
        rel = raw_rel.strip().replace("\\", "/").lstrip("./")
        full = project_root / Path(*rel.split("/"))
        if not full.is_file():
            continue
        lines = _read_text_lines(full)
        snippet = (lines[:40] if lines is not None else ["<binary resource>"]) or ["<empty file>"]
        chunks.append(f"diff --git a/{rel} b/{rel}")
        if change_kind == "added":
            chunks.append("new file mode 100644")
            chunks.append("--- /dev/null")
            chunks.append(f"+++ b/{rel}")
            chunks.append(f"@@ -0,0 +1,{len(snippet)} @@")
            chunks.extend(f"+{ln}" for ln in snippet)
        else:
            chunks.append(f"--- a/{rel}")
            chunks.append(f"+++ b/{rel}")
            chunks.append(f"@@ -1,{min(3, len(snippet))} +1,{len(snippet)} @@")
            chunks.extend(f"+{ln}" for ln in snippet)
    return "\n".join(chunks)
