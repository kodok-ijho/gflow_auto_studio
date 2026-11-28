# Requirements traceability

Traceability links PRD to ROADMAP task and TESTING-QA acceptance. IDs stable; extend rather than renumber. Status below is SPECIFIED (not implemented).

| Req | Main design | Task | Test |
|---|---|---|---|
| FR-01 | DATA-MODEL; UI-UX | T03/T04/T09 | QA-01 |
| FR-02 | DATA-MODEL; PRODUCTION-WORKFLOW | T04/T09 | QA-02 |
| FR-03 | DATA-MODEL; UI-UX | T03/T04/T09 | QA-03 |
| FR-04 | ENGINE-INTEGRATION; SECURITY-CREDITS | T05/T07 | QA-04/QA-27 |
| FR-05 | ENGINE-INTEGRATION | T05/T07/T10 | QA-05 |
| FR-06 | ENGINE-INTEGRATION | T05/T07/T10 | QA-06 |
| FR-07 | ENGINE-INTEGRATION; PRODUCTION-WORKFLOW | T11 | QA-07/QA-08 |
| FR-08 | ENGINE-INTEGRATION; PRODUCTION-WORKFLOW | T13 | QA-09 |
| FR-09 | SYSTEM-DESIGN | T06/T10 | QA-10/QA-12–QA-15 |
| FR-10 | SECURITY-CREDITS | T06/T10 | QA-11/QA-16 |
| FR-11 | UI-UX; DATA-MODEL | T10 | QA-17 |
| FR-12 | PRODUCTION-WORKFLOW | T12 | QA-18 |
| FR-13 | PRODUCTION-WORKFLOW | T13 | QA-19 |
| FR-14 | PRODUCTION-WORKFLOW | T12/T13 | QA-20 |
| FR-15 | API-MCP; SECURITY-CREDITS | T14 | QA-21/QA-22 |
| FR-16 | DATA-MODEL; SYSTEM-DESIGN | T03/T06/T15 | QA-01/QA-12/QA-23 |
| FR-17 | DEPLOYMENT-OPERATIONS | T01/T05/T15/T16 | QA-04/QA-27/QA-28 |
| FR-18 | UI-UX; DESIGN-SYSTEM | T09/T10/T15 | QA-25 |
| FR-19 (P2) | API-MCP; PRODUCTION-WORKFLOW | backlog (not required) | QA-30 (guard only) |
| NFR-01 | SYSTEM-DESIGN | T03/T06 | QA-12/QA-23 |
| NFR-02 | SYSTEM-DESIGN; SECURITY-CREDITS | T06/T08 | QA-10 |
| NFR-03 | UI-UX | T09/T15 | QA-26 |
| NFR-04 | SECURITY-CREDITS | T02/T14/T15 | QA-24/QA-30 |
| NFR-05 | SECURITY-CREDITS | T05/T06/T07 | QA-04/QA-11/QA-27 |
| NFR-06 | DEPLOYMENT-OPERATIONS | T01/T15/T16 | QA-28/QA-29 |
| NFR-07 | DESIGN-SYSTEM; UI-UX | T09/T15 | QA-25 |
| NFR-08 | DATA-MODEL; PRODUCTION-WORKFLOW | T03/T12 | QA-03/QA-20/QA-23 |
| NFR-09 | SECURITY-CREDITS | T02/T06/T15 | QA-16/QA-24 |
| NFR-10 | ENGINE-INTEGRATION | T07/T08/T17 | QA-27 |
| NFR-11 | AGENTS; TESTING-QA | T01/T02/T15 | QA-29 |

## Phase validation
Use case per phase menghubungkan QA IDs dengan phase gate; lihat [PHASE-EXIT-TESTS.md](PHASE-EXIT-TESTS.md) dan ../contracts/phase-gates.json. Status semua use case saat dokumen dibuat: NOT_RUN.

## Status/evidence template for implementers
```text
Requirement: FR-07
Task: T11
Tests: QA-07, QA-08
Spec status: SPECIFIED
Implementation status: NOT_STARTED | IN_PROGRESS | IMPLEMENTED | BLOCKED
Mock evidence: test path, command, output summary or NOT_RUN
Live evidence: NOT_LIVETESTED | VERIFIED | UNAVAILABLE (provider/host/model/version, date)
Known limitations:
Commit/PR:
```
