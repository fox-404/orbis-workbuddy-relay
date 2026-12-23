#!/usr/bin/env python3
"""Apply WorkBuddy cloud-relay auth patch to an upstream WGooold/Orbis checkout.

Usage:
    python android-app/apply_patch.py <path-to-orbis-repo-root>
"""
import shutil
import subprocess
import sys
from pathlib import Path

HERE = Path(__file__).resolve().parent
PATCHES = HERE / "patches"


def main() -> int:
    if len(sys.argv) != 2:
        print(__doc__.strip())
        return 2
    root = Path(sys.argv[1]).resolve()
    target = root / "android" / "app" / "src" / "main" / "java" / "com" / "orbising" / "orbis"
    if not target.is_dir():
        print(f"Not an upstream Orbis checkout: {target} not found", file=sys.stderr)
        return 1

    patch = PATCHES / "workbuddy-auth.patch"
    check = subprocess.run(["git", "apply", "--check", str(patch)], cwd=root, capture_output=True, text=True)
    if check.returncode != 0:
        print("Patch does not apply cleanly:\n" + check.stderr, file=sys.stderr)
        return 1
    subprocess.run(["git", "apply", str(patch)], cwd=root, check=True)
    shutil.copy2(PATCHES / "WorkBuddyRelayAuth.kt", target / "WorkBuddyRelayAuth.kt")
    print("WorkBuddy auth patch applied. Now run: cd android && ./gradlew assembleDebug")
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
