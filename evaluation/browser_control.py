"""Natural-scenario evaluation fixtures for Becoming browser extension control & surface isolation.

Default mode only validates and lists scenarios (zero LLM calls):
    python -m evaluation.browser_control
"""
import json
from pathlib import Path

CASES_PATH = Path(__file__).resolve().parent / "browser_control_cases.json"
VALID_SURFACES = {"web", "browser_extension"}


def load_cases() -> list[dict]:
    raw = json.loads(CASES_PATH.read_text(encoding="utf-8"))
    if not isinstance(raw, list) or not raw:
        raise ValueError("browser_control_cases.json must be a non-empty list")
    seen_ids: set[str] = set()
    for item in raw:
        cid = item.get("id")
        if not isinstance(cid, str) or not cid or cid in seen_ids:
            raise ValueError(f"Invalid or duplicate case id: {cid!r}")
        seen_ids.add(cid)
        if item.get("surface") not in VALID_SURFACES:
            raise ValueError(f"Invalid surface for {cid}: {item.get('surface')!r}")
        turns = item.get("turns")
        criteria = item.get("criteria")
        if not isinstance(turns, list) or not turns or any(not isinstance(t, str) or not t.strip() for t in turns):
            raise ValueError(f"Invalid turns for {cid}")
        if not isinstance(criteria, list) or not criteria or any(not isinstance(c, str) or not c.strip() for c in criteria):
            raise ValueError(f"Invalid criteria for {cid}")
    return raw


def main() -> None:
    cases = load_cases()
    print(f"Validated {len(cases)} browser control evaluation scenarios:")
    for case in cases:
        print(f"  - {case['id']} [{case['surface']}]: {case['title']}")


if __name__ == "__main__":
    main()
