#!/usr/bin/env python3
"""
Build the standalone PyInstaller sidecar binary for Tauri externalBin bundling.
Outputs: binaries/yomiori-motion-analyzer-<target-triple>[.exe]
"""

from __future__ import annotations

import argparse
import os
import shutil
import subprocess
import sys
from pathlib import Path


def detect_rust_host_triple() -> str:
    out = subprocess.check_output(["rustc", "-vV"], text=True)
    for line in out.splitlines():
        if line.startswith("host:"):
            return line.split(":", 1)[1].strip()
    raise RuntimeError("Could not detect Rust host target triple from `rustc -vV`.")


def main() -> int:
    parser = argparse.ArgumentParser(description="Build Yomiori Motion Analyzer sidecar binary.")
    parser.add_argument(
        "--target",
        default="",
        help="Rust target triple (defaults to host triple from `rustc -vV`).",
    )
    args = parser.parse_args()

    repo_root = Path(__file__).resolve().parents[2]
    analyzer_dir = repo_root / "scripts" / "motion_analyzer"
    binaries_dir = repo_root / "binaries"
    build_dir = analyzer_dir / ".build"
    binaries_dir.mkdir(parents=True, exist_ok=True)
    build_dir.mkdir(parents=True, exist_ok=True)

    triple = args.target.strip() or detect_rust_host_triple()
    is_windows = "windows" in triple or os.name == "nt"
    ext = ".exe" if is_windows else ""
    base_name = "yomiori-motion-analyzer"
    target_bin = binaries_dir / f"{base_name}-{triple}{ext}"

    cmd = [
        sys.executable,
        "-m",
        "PyInstaller",
        "--noconfirm",
        "--clean",
        "--onefile",
        "--console",
        "--name",
        base_name,
        "--paths",
        str(analyzer_dir),
        "--distpath",
        str(binaries_dir),
        "--workpath",
        str(build_dir / "work"),
        "--specpath",
        str(build_dir),
        "--hidden-import",
        "analyze_chapter",
        "--hidden-import",
        "analyze_manga",
        str(analyzer_dir / "cli.py"),
    ]

    print(f"Building sidecar for target {triple} ...")
    subprocess.check_call(cmd, cwd=str(repo_root))

    built_bin = binaries_dir / f"{base_name}{ext}"
    if not built_bin.exists():
        raise FileNotFoundError(f"Expected PyInstaller output not found: {built_bin}")

    if target_bin.exists():
        target_bin.unlink()
    shutil.move(str(built_bin), str(target_bin))
    if not is_windows:
        target_bin.chmod(0o755)

    size_mb = target_bin.stat().st_size / (1024 * 1024)
    print(f"Sidecar ready: {target_bin} ({size_mb:.1f} MB)")
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
