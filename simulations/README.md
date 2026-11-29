# Offline contract simulation (v1.3)

Executable reference probe, **not the application**, independent of runtime implementation and live Google Flow. Synthetic request/response fixtures validate selected design rules against the actual committed SQLite schema and StoryPlan example; FFmpeg builds real synthetic clips locally. No provider call or credential. Fake credits and eligibility are test data, not observed Google costs or capabilities.

## Run
From repository root, Python 3.12 (tested), FFmpeg and ffprobe available on PATH, FFmpeg libx264 + AAC encoders:
```bash
python -m venv .venv-sim
# Linux/macOS: source .venv-sim/bin/activate
# Windows: .venv-sim\Scripts\activate
python -m pip install -r simulations/requirements.txt
python simulations/contract_simulation.py
```
Provision the dependencies before offline execution. Do not authenticate Google or install provider SDKs for this simulation. Python socket connect is blocked in contract tests, and FFmpeg invocations only use synthetic lavfi/local files; no network intended. Tests fail if FFmpeg/ffprobe unavailable; temporary DB and generated media cleaned up. The duration may vary slightly with local encoder rounding; assertion tolerance is explicit in harness.

## Scope
33 unittest methods (several contain subtests). Contract simulation uses fake Flow Agent with scripted outcome, a simplified independent reference controller, local SQLite DB and strict JSON validation, not real app routes, browser selectors, gflow-cli or live credentials. Lock test demonstrates top-level section locks; actual field/shot-level locks and ID mapping, more detailed provider bindings, concurrency/fencing, authentication/CSRF, real quote and media safety must be implemented and tested per official phase manifest. Simulated render authorization arguments represent hypothetical operator approval, not a production API. Mock export uses synthetic color/tone fixtures, not generated likeness or native video extend from Google. No live or formal phase gate is marked PASS, even if all tests here PASS.

See [simulation report](../docs/SIMULATION-REPORT.md), [raw test output](../docs/evidence/contract-simulation-v1.3.txt), and [mandatory phase exit tests](../docs/PHASE-EXIT-TESTS.md). Keep this probe for regression and translate assertions into implementation-owned tests; do not use the harness as production implementation or replace the gates with it.
