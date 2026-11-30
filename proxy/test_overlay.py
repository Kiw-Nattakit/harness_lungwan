#!/usr/bin/env python3
"""
Verify the deny overlay in proxy/deny-overlay.cfg blocks the dangerous Docker API
paths that upstream's prefix-based allowlist would permit once POST=1 + CONTAINERS=1
are enabled (both required for `docker exec`).

Runs without Docker: it re-implements the overlay's rule semantics and asserts
against a table of real Docker Engine API paths.

Usage:  python3 proxy/test_overlay.py
Exit:   0 = all assertions pass, 1 = failure
"""
import re
import sys
from pathlib import Path

OVERLAY = Path(__file__).with_name("deny-overlay.cfg")

# (regex, method_gate) where method_gate is None (any method), "GET-only", "POST-only"
RULES = [
    (r"^(/v[\d\.]+)?/containers/(create|prune)", None),
    (r"^(/v[\d\.]+)?/containers/[a-zA-Z0-9_.-]+/(update|kill|rename|archive|export)", None),
    (r"^(/v[\d\.]+)?/containers/[a-zA-Z0-9_.-]+$", "GET-only"),
    (r"^(/v[\d\.]+)?/(build|commit|swarm|secrets|configs|services|nodes|tasks|plugins|session|auth)(/|$)", None),
    (r"^(/v[\d\.]+)?/(images|volumes|networks)(/|$)", "GET-only"),
    (r"^(/v[\d\.]+)?/exec/[a-zA-Z0-9_.-]+/(start|resize)", "POST-only"),
]

MUST_DENY = [
    ("POST", "/v1.51/containers/create"),
    ("POST", "/containers/create"),
    ("DELETE", "/v1.51/containers/ai-sandbox"),
    ("POST", "/v1.51/containers/ai-sandbox/update"),
    ("POST", "/v1.51/containers/ai-sandbox/kill"),
    ("POST", "/v1.51/containers/prune"),
    ("POST", "/v1.51/build"),
    ("DELETE", "/v1.51/images/alpine"),
    ("POST", "/v1.51/volumes/create"),
    ("POST", "/v1.51/networks/create"),
    ("POST", "/v1.51/swarm/init"),
    ("GET", "/v1.51/secrets"),
]

MUST_ALLOW = [
    ("GET", "/v1.51/containers/json"),
    ("GET", "/v1.51/containers/ai-sandbox/json"),
    ("POST", "/v1.51/containers/ai-sandbox/exec"),
    ("POST", "/v1.51/exec/abc123/start"),
    ("POST", "/v1.51/exec/abc123/resize"),
    ("GET", "/v1.51/version"),
    ("GET", "/_ping"),
    ("GET", "/v1.51/events"),
]


def denied(method: str, path: str) -> bool:
    for pat, gate in RULES:
        if not re.search(pat, path, re.I):
            continue
        if gate is None:
            return True
        if gate == "GET-only" and method != "GET":
            return True
        if gate == "POST-only" and method != "POST":
            return True
    return False


def main() -> int:
    failures = []

    # 1. Overlay file must exist and contain every rule we claim to test.
    if not OVERLAY.is_file():
        print(f"FAIL: overlay not found at {OVERLAY}")
        return 1
    text = OVERLAY.read_text()
    for pat, _ in RULES:
        # crude containment check: the distinctive tail of each regex
        tail = pat.split(")?/")[-1][:20]
        if tail not in text:
            failures.append(f"rule missing from overlay file: {pat}")

    # 2. Behaviour table.
    print("=== MUST BE DENIED ===")
    for m, p in MUST_DENY:
        got = denied(m, p)
        print(f"  {'PASS' if got else 'FAIL'}  {m:6} {p}")
        if not got:
            failures.append(f"NOT denied: {m} {p}")

    print("=== MUST BE ALLOWED ===")
    for m, p in MUST_ALLOW:
        got = denied(m, p)
        print(f"  {'PASS' if not got else 'FAIL'}  {m:6} {p}")
        if got:
            failures.append(f"wrongly denied: {m} {p}")

    print()
    if failures:
        print(f"FAILED ({len(failures)}):")
        for f in failures:
            print(f"  - {f}")
        return 1
    print(f"PASS: {len(MUST_DENY)} deny + {len(MUST_ALLOW)} allow assertions")
    return 0


if __name__ == "__main__":
    sys.exit(main())
