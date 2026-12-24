"""Check that what DocWizard builds from is what the repository says (ARCHITECTURE.md §17). CI runs it.

- Every Python package in requirements.lock is in the inventory in §17.2, and the other way round.
- The vendored browser code has the checksums in web/vendor/MANIFEST, nothing else lies next to it,
  and scripts/vendor.sh asks for the versions the manifest lists.
- GitHub Actions are pinned to a commit and base images to a digest: tags can be moved.

    python3 scripts/check_deps.py             # the checks above
    python3 scripts/check_deps.py --npm DIR   # write DIR/package.json with every npm package used, for npm audit

Standard library only.
"""

from __future__ import annotations

import hashlib
import json
import re
import subprocess
import sys
from pathlib import Path

ROOT = Path(__file__).resolve().parents[1]
VENDOR = ROOT / "web" / "vendor"


def read(path: str) -> str:
    return (ROOT / path).read_text(encoding="utf-8")


def python_packages() -> list[str]:
    def normal(name: str) -> str:
        return re.sub(r"[-_.]+", "-", name).lower()

    locked = {normal(m) for m in re.findall(r"(?m)^([\w.-]+)==", read("requirements.lock"))}
    section = read("ARCHITECTURE.md").split("### 17.2", 1)[1].split("**Browser**", 1)[0]
    listed = {normal(m) for m in re.findall(r"(?m)^\| ([\w.-]+) \|", section)} - {"package"}
    return ([f"requirements.lock has {n}, which ARCHITECTURE.md §17.2 doesn't list" for n in sorted(locked - listed)]
            + [f"ARCHITECTURE.md §17.2 lists {n}, which requirements.lock doesn't have" for n in sorted(listed - locked)])


def vendored_files() -> list[str]:
    problems = []
    packages, sums = {}, {}
    for line in read("web/vendor/MANIFEST").splitlines():
        if m := re.fullmatch(r"([0-9a-f]{64})  (\S+)", line):
            sums[m[2]] = m[1]
        elif m := re.fullmatch(r"(@?[\w./-]+) (\d\S*) .+", line):
            packages[m[1]] = m[2]
    for name, digest in sums.items():
        path = VENDOR / name
        if not path.is_file() or hashlib.sha256(path.read_bytes()).hexdigest() != digest:
            problems.append(f"web/vendor/{name} doesn't have the checksum in MANIFEST")
    # Files git ignores (Harper, the browser renderer) are fetched and checked by deploy/fetch_tools.py.
    tracked = subprocess.run(["git", "ls-files", "web/vendor"], cwd=ROOT, capture_output=True, text=True, check=True)
    for path in tracked.stdout.split():
        name = path.removeprefix("web/vendor/")
        if name not in sums and name != "MANIFEST" and not name.endswith("/LICENSE"):
            problems.append(f"{path} isn't in MANIFEST")
    for name, version in vendor_script().items():
        if name != "esbuild" and packages.get(name) != version:
            problems.append(f"scripts/vendor.sh asks for {name} {version}, MANIFEST has {packages.get(name)}")
    return problems


def pins() -> list[str]:
    problems = []
    for path in sorted((ROOT / ".github" / "workflows").glob("*.yml")):
        for ref in re.findall(r"(?m)^\s*(?:- )?uses:\s*(\S+)", path.read_text()):
            if not ref.startswith("./") and not re.search(r"@[0-9a-f]{40}$", ref):
                problems.append(f"{path.name}: {ref} isn't pinned to a commit")
    for path in sorted((ROOT / "deploy").glob("Dockerfile.*")):
        for ref in re.findall(r"(?m)^FROM\s+(\S+)", path.read_text()):
            if not re.search(r"@sha256:[0-9a-f]{64}$", ref):
                problems.append(f"{path.name}: {ref} isn't pinned to a digest")
    return problems


NPM_NAME = r"(?:@[\w.-]+/)?[\w.-]+"


def vendor_script() -> dict[str, str]:
    return dict(re.findall(rf"(?m)^(?:ESBUILD=)?({NPM_NAME})@(\d[\w.-]*)$", read("scripts/vendor.sh")))


def npm_packages() -> dict[str, str]:
    """Everything from npm: bundled, fetched for the images, and used by CI."""
    out = vendor_script()
    out.update(re.findall(rf"https://registry\.npmjs\.org/({NPM_NAME})/-/[\w.-]+?-(\d[\w.-]*)\.tgz",
                          read("deploy/fetch_tools.py")))
    for args in re.findall(r"npm install ([^\n]+)", read(".github/workflows/ci-cd.yml")):
        out.update(re.findall(rf"(?:^|\s)({NPM_NAME})@(\d[\w.-]*)", args))
    return out


def main() -> int:
    if len(sys.argv) == 3 and sys.argv[1] == "--npm":
        package = {"name": "docwizard-audit", "private": True, "dependencies": npm_packages()}
        (Path(sys.argv[2]) / "package.json").write_text(json.dumps(package, indent=2))
        return 0
    problems = python_packages() + vendored_files() + pins()
    for problem in problems:
        print(problem, file=sys.stderr)
    print("Dependencies: " + (f"{len(problems)} problems" if problems else "ok"))
    return 1 if problems else 0


if __name__ == "__main__":
    sys.exit(main())
