# Phase Pn — Exit Report (template)

- Phase / gate:
- Status: NOT_RUN | BLOCKED | PASS
- Tested commit SHA / branch:
- Date UTC:
- OS, Node, Python, FFmpeg, engine versions:
- Mode: MOCK / LIVE_READ_ONLY / LIVE_APPROVED_PER_FEATURE
- Prior gate PASS reference:
- Test command(s):
- Network assertion (mock: zero provider calls):
- Blocking issues / unverified OS or capability:

| UC ID | QA IDs | Expected | Actual | Status | Evidence path |
|---|---|---|---|---|---|
| UC-Pn-01 | QA-xx | ... | ... | NOT_RUN | ... |

## Regression
Prior gate(s), test command, status, evidence.

## Safety and budget
Unapproved paid calls: 0 required. Duplicate submit: 0 required. Unknown charge holds: count and resolution status. For live tests only, per-operation operator approval, verified cap and charge evidence (redacted; never include auth secrets).

## Exit decision
- All mandatory current UCs PASS: yes/no
- All prior applicable gates regression PASS: yes/no
- No blocking defects/unsafe routes: yes/no
- Reviewer/agent evidence checked:
- Next phase allowed: yes/no
- Notes (do not leave blank if BLOCKED):

For Flow Agent: record bridge/UI version, mapped account/project/conversation (redacted), Always observed/time, no-media guard, query consent/count/unknown allowance, response schema and lock diff, zero media approval/generation calls, incident/block/reconciliation and charge evidence if applicable. No live test without consent; mark BLOCKED/NOT_RUN when evidence absent.
