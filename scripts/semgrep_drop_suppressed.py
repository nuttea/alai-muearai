"""Remove findings suppressed with `nosemgrep` from a Semgrep SARIF file, in place.

Semgrep's summary does not count a finding that carries a `nosemgrep` comment,
but it still writes that finding to `--sarif` output, tagged
`"suppressions": [{"kind": "inSource"}]`. GitHub's code-scanning upload ignores
the tag and opens an alert for every result, so each scan re-filed the two
deliberate, documented false positives (see the comments at
src/worker/auth/turnstile.ts and src/client/ocr-review/dateHits.ts).

This runs between the scan and the upload in
.github/workflows/security.yml. The decision to suppress stays where it
belongs — a comment on the line, visible in review and in `git blame` — and
the Security tab keeps showing everything nobody has justified.

Prints how many results were removed and how many remain. Exits non-zero if
the file cannot be read or is not a SARIF file, so a broken filter is loud
rather than silently uploading everything.

Usage:
    python3 scripts/semgrep_drop_suppressed.py semgrep.sarif

Tags: security, semgrep, sarif, code-scanning, ci
Model: glm-5.4 (ZCode)
Related: .github/workflows/security.yml, src/worker/auth/turnstile.ts,
         src/client/ocr-review/dateHits.ts
"""

import json
import sys

SUPPRESSED_IN_SOURCE = "inSource"


def drop_suppressed(sarif: dict) -> tuple[int, int]:
    """Drop suppressed results from every run. Returns (removed, kept)."""
    removed = kept = 0
    for run in sarif.get("runs", []):
        results = run.get("results", [])
        visible = [
            result
            for result in results
            if not any(
                suppression.get("kind") == SUPPRESSED_IN_SOURCE
                for suppression in result.get("suppressions", [])
            )
        ]
        removed += len(results) - len(visible)
        kept += len(visible)
        run["results"] = visible
    return removed, kept


def main(path: str) -> int:
    with open(path, encoding="utf-8") as handle:
        sarif = json.load(handle)
    if "runs" not in sarif:
        print(f"not a SARIF file (no `runs`): {path}", file=sys.stderr)
        return 1
    removed, kept = drop_suppressed(sarif)
    with open(path, "w", encoding="utf-8", newline="\n") as handle:
        json.dump(sarif, handle, ensure_ascii=False)
        handle.write("\n")
    print(f"removed {removed} finding(s) suppressed in source; {kept} remain")
    return 0


if __name__ == "__main__":
    if len(sys.argv) != 2:
        print("usage: python3 scripts/semgrep_drop_suppressed.py <file.sarif>",
              file=sys.stderr)
        sys.exit(2)
    sys.exit(main(sys.argv[1]))
