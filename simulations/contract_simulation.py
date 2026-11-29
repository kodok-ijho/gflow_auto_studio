"""Offline executable specification probe, NOT the GFlow Auto Studio application.

No browser, credentials, provider SDK, HTTP or real generation. Fake responses
exercise selected v1.3 invariants; production implementation must still pass P0-P6.
"""
from __future__ import annotations

import copy
import hashlib
import json
import pathlib
import re
import shutil
import socket
import sqlite3
import subprocess
import tempfile
import unittest
import uuid
from unittest.mock import patch

from jsonschema import Draft202012Validator, ValidationError

ROOT = pathlib.Path(__file__).resolve().parents[1]
SCHEMA = json.loads((ROOT / "contracts/story-plan.schema.json").read_text())
VALIDATOR = Draft202012Validator(SCHEMA)
PLAN = json.loads((ROOT / "examples/story-plan.example.json").read_text())
BRIEF = json.loads((ROOT / "examples/story-brief.example.json").read_text())
NOW = "2026-11-29T00:00:00Z"
FUTURE = "2026-11-29T00:05:00Z"
PAST = "2026-11-28T23:59:59Z"


def canon(value):
    return json.dumps(value, sort_keys=True, separators=(",", ":"), ensure_ascii=False)


def digest(value):
    return hashlib.sha256(canon(value).encode()).hexdigest()


def uid():
    return str(uuid.uuid4())


def require(condition, reason):
    if not condition:
        raise ValueError(reason)


def strict_json(text):
    require(len(text) <= 60000, "response_size")
    # Only accept a complete object or exactly one fenced JSON object.
    text = text.strip()
    fenced = re.fullmatch(r"```(?:json)?\s*([\s\S]*?)\s*```", text)
    if fenced:
        text = fenced.group(1)

    def unique_pairs(pairs):
        obj = {}
        for key, value in pairs:
            require(key not in obj, "duplicate_key")
            obj[key] = value
        return obj

    def invalid_number(_):
        raise ValueError("non_json_number")

    result = json.loads(text, object_pairs_hook=unique_pairs, parse_constant=invalid_number)
    require(isinstance(result, dict), "not_object")
    return result


def validate(plan, brief=BRIEF, prior=None, locks=(), scope=None):
    VALIDATOR.validate(plan)
    require(plan["aspect"] == brief["aspect"], "aspect")
    require(plan["language"] == brief["language"], "language")
    require(plan["target_duration_ms"] == brief["target_duration_ms"], "target")
    characters = {c["id"] for c in plan["characters"]}
    environments = {e["id"] for e in plan["environments"]}
    all_ids = [x["id"] for key in ("characters", "environments", "scenes") for x in plan[key]]
    seen_shots = set()
    total = 0
    for ordinal, scene in enumerate(plan["scenes"]):
        require(scene["ordinal"] == ordinal, "scene_order")
        for order, shot in enumerate(scene["shots"]):
            require(shot["ordinal"] == order, "shot_order")
            require(set(shot["character_ids"]) <= characters, "character_ref")
            require(set(shot["environment_ids"]) <= environments, "environment_ref")
            source = shot.get("source_shot_id")
            if source:
                require(source in seen_shots, "nonprior_source")
            if shot["mode_suggestion"] in ("native_extend", "frame_chain"):
                require(source is not None, "missing_source")
                role = "source_video" if shot["mode_suggestion"] == "native_extend" else "first_frame"
                require(role in {r["role"] for r in shot["reference_requirements"]}, "source_role")
            for ref in shot["reference_requirements"]:
                entity = ref.get("draft_entity_id")
                if entity:
                    require(entity in characters | environments, "reference_entity")
                    if ref["role"] == "character":
                        require(entity in characters, "reference_type")
                    if ref["role"] == "background":
                        require(entity in environments, "reference_type")
            seen_shots.add(shot["id"])
            all_ids.append(shot["id"])
            total += shot["duration_ms"]
    require(len(seen_shots) <= 40, "shot_cap")
    require(len(all_ids) == len(set(all_ids)), "duplicate_id")
    require(abs(total - brief["target_duration_ms"]) <= max(2000, brief["target_duration_ms"] * .1), "duration")
    if prior is not None:
        for key in locks:
            require(plan[key] == prior[key], "locked_field")
        if scope:
            for key in plan.keys() | prior.keys():
                if key not in scope:
                    require(plan.get(key) == prior.get(key), "outside_scope")
    return total


class FakeFlowAgent:
    """Scripted test double, not evidence of any live provider behavior."""

    def __init__(self):
        self.context = {"account": "mock-account", "project": "fake-project",
                        "session": "fake-session", "policy": "always",
                        "capability": "fake-ui-v1"}
        self.ready = True
        self.safe_transport = True
        self.quota = 10
        self.pending = False
        self.calls = []
        self.media_approvals = 0
        self.media_calls = 0
        self.outcome = "success"
        self.response = canon(PLAN)

    def discover(self):
        return dict(self.context)

    def send_text(self, request_id):
        self.calls.append(request_id)
        if self.outcome == "timeout":
            raise TimeoutError("simulated connection loss")
        if self.outcome == "unexpected_media":
            self.media_calls += 1  # simulate externally observed bad provider behavior
            return {"kind": "incident", "request": request_id, "media_clear": False}
        if self.outcome in ("approval_0", "approval_6"):
            self.pending = True
            return {"kind": "approval", "request": request_id, "cost": int(self.outcome[-1])}
        if self.outcome == "quota":
            return {"kind": "quota", "request": request_id, "media_clear": True}
        self.quota -= 1
        return {"kind": "text", "request": "stale" if self.outcome == "stale" else request_id,
                "text": self.response, "media_clear": self.outcome != "unverified",
                "remaining": self.quota}


class Simulation:
    """Deliberately small reference state machine using actual draft SQLite schema."""

    def __init__(self, db_path):
        self.path = db_path
        self.db = sqlite3.connect(db_path)
        self.db.row_factory = sqlite3.Row
        self.db.executescript((ROOT / "contracts/schema.sql").read_text())
        with self.db:
            self.db.execute("INSERT INTO projects(id,title,aspect,target_ms,budget_credits,created_at,updated_at) VALUES('p','Fixture','16:9',31000,20,?,?)", (NOW, NOW))
            self.db.execute("INSERT INTO accounts(id,alias,state,balance_credits,created_at) VALUES('mock-account','Fake','mock',100,?)", (NOW,))
            self.db.execute("INSERT INTO provider_projects(id,project_id,account_id,engine,profile_key,external_project_id,verified_at) VALUES('render-binding','p','mock-account','mock','fake-profile','fake-project',?)", (NOW,))
            self.db.execute("INSERT INTO story_briefs VALUES('b','p',1,?,?,?)", (canon(BRIEF), digest(BRIEF), NOW))
        self.agent = FakeFlowAgent()
        self.render_calls = []

    def close(self):
        self.db.close()

    def one(self, sql, args=()):
        return self.db.execute(sql, args).fetchone()

    def count(self, tbl):
        # Only internal constant table names used.
        return self.one("SELECT count(*) FROM " + tbl)[0]

    def state(self, rid):
        return self.one("SELECT state FROM creative_runs WHERE id=?", (rid,))[0]

    def blocked(self):
        return bool(self.one("SELECT 1 FROM flow_agent_runs WHERE account_id='mock-account' AND side_effect_state IN ('pending','unknown','incident')") or
                    self.one("SELECT 1 FROM jobs WHERE account_id='mock-account' AND state IN ('SUBMITTING','UNKNOWN','ABANDONED')"))

    def lease(self, owner):
        require(not self.blocked(), "account_blocked")
        require(not self.one("SELECT 1 FROM account_leases WHERE account_id='mock-account' AND expires_at>?", (NOW,)), "lease_busy")
        self.db.execute("INSERT INTO account_leases VALUES('mock-account',?,1,?,?) ON CONFLICT(account_id) DO UPDATE SET owner_id=excluded.owner_id,epoch=epoch+1,expires_at=excluded.expires_at,heartbeat_at=excluded.heartbeat_at", (owner, FUTURE, NOW))

    def preflight(self, context):
        require(self.agent.ready, "auth_or_unavailable")
        require(self.agent.safe_transport, "unsafe_transport")
        require(self.agent.context["policy"] == "always", "unsafe_policy")
        require(self.agent.discover() == context, "context_changed")
        require((context["account"],context["project"],context["session"]) ==
                ("mock-account","fake-project","fake-session"), "binding_unverified")
        require(not self.agent.pending, "pending_action")
        require(self.agent.quota > 0, "quota")
        require(not self.blocked(), "account_blocked")

    def prepare(self, prior=None, locks=(), scope=None):
        context = self.agent.discover()
        self.preflight(context)
        rid = uid()
        request = {"brief": BRIEF, "context": context, "purpose": "planning_only",
                   "max_queries": 1, "max_input_chars": 60000, "max_response_chars": 60000,
                   "prior": prior, "locks": list(locks), "scope": scope}
        require(len(canon(request)) <= request["max_input_chars"], "input_size")
        h = digest(request)
        with self.db:
            self.db.execute("INSERT INTO creative_runs(id,project_id,brief_id,prior_proposal_id,provider,model,request_hash,request_json,max_input_tokens,max_output_tokens,state,created_at) VALUES(?,'p','b',?,'flow_agent','flow-agent-managed',?,?,16000,8000,'PREPARED',?)", (rid, prior, h, canon(request), NOW))
            self.db.execute("INSERT INTO flow_agent_runs(run_id,account_id,flow_project_id,session_id,confirmation_policy,policy_observed_at) VALUES(?,'mock-account',?,?,'always',?)", (rid, context["project"], context["session"], NOW))
        return rid, h

    def confirm(self, rid, h, actor="operator", expiry=FUTURE):
        row = self.one("SELECT * FROM creative_runs WHERE id=?", (rid,))
        require(row and row["state"] == "PREPARED" and row["request_hash"] == h, "request_mismatch")
        require(actor == "operator" and expiry > NOW, "consent_invalid")
        with self.db:
            self.db.execute("INSERT INTO creative_consents VALUES(?,?,'operator',?,'flow_agent','flow-agent-managed',16000,8000,?,?)", (uid(), rid, h, NOW, expiry))
            self.db.execute("UPDATE creative_runs SET state='CONSENTED' WHERE id=?", (rid,))

    def execute(self, rid):
        row = self.one("SELECT * FROM creative_runs WHERE id=?", (rid,))
        request = json.loads(row["request_json"])
        require(row["state"] == "CONSENTED", "not_consented_or_replay")
        consent = self.one("SELECT * FROM creative_consents WHERE run_id=?", (rid,))
        require(consent and consent["request_hash"] == row["request_hash"] == digest(request) and consent["expires_at"] > NOW, "consent_invalid")
        self.preflight(request["context"])
        with self.db:
            self.lease(rid)
            self.db.execute("UPDATE creative_runs SET state='RUNNING',submit_marker_at=? WHERE id=?", (NOW, rid))
            self.db.execute("UPDATE flow_agent_runs SET side_effect_state='pending' WHERE run_id=?", (rid,))
        try:
            result = self.agent.send_text(rid)
        except TimeoutError:
            result = {"kind": "timeout"}
        if result.get("request") != rid or result["kind"] not in ("text", "quota") or not result.get("media_clear"):
            incident = result["kind"] == "incident"
            with self.db:
                self.db.execute("UPDATE creative_runs SET state='UNKNOWN' WHERE id=?", (rid,))
                self.db.execute("UPDATE flow_agent_runs SET side_effect_state=?,query_status='unknown',evidence_json=? WHERE run_id=?", ("incident" if incident else "unknown", canon({"kind":result["kind"]}), rid))
                self.db.execute("DELETE FROM account_leases WHERE owner_id=?", (rid,))
            return None
        with self.db:
            self.db.execute("UPDATE flow_agent_runs SET side_effect_state='clear',query_status=?,remaining_queries=?,charge_credits=0 WHERE run_id=?", ("limit_reached" if result["kind"] == "quota" else "observed",result.get("remaining"),rid))
            self.db.execute("DELETE FROM account_leases WHERE owner_id=?", (rid,))
            if result["kind"] == "quota":
                self.db.execute("UPDATE creative_runs SET state='FAILED_FINAL' WHERE id=?", (rid,))
                return None
            try:
                plan = strict_json(result["text"])
                prior = self.one("SELECT plan_json FROM story_proposals WHERE id=?", (request["prior"],)) if request["prior"] else None
                validate(plan, prior=json.loads(prior[0]) if prior else None, locks=request["locks"], scope=request["scope"])
            except (ValueError, ValidationError):
                self.db.execute("UPDATE creative_runs SET state='INVALID' WHERE id=?", (rid,))
                return None
            pid = self.store_proposal(plan, "flow_agent", rid, request["prior"])
            self.db.execute("UPDATE creative_runs SET state='PROPOSAL_READY' WHERE id=?", (rid,))
            return pid

    def store_proposal(self, plan, origin="manual", run=None, parent=None):
        validate(plan)
        pid = uid()
        rev = self.one("SELECT coalesce(max(revision),0)+1 FROM story_proposals WHERE project_id='p'")[0]
        self.db.execute("INSERT INTO story_proposals(id,project_id,brief_id,run_id,parent_id,revision,origin,plan_json,plan_hash,validation_json,status,created_at) VALUES(?,'p','b',?,?,?,?,?,?,?,'valid',?)", (pid,run,parent,rev,origin,canon(plan),digest(plan),'{}',NOW))
        return pid

    def import_manual(self, text):
        with self.db:
            return self.store_proposal(strict_json(text))

    def apply(self, pid, expected_version, key, actor="operator"):
        require(actor == "operator", "apply_operator")
        proposal = self.one("SELECT * FROM story_proposals WHERE id=? AND project_id='p'", (pid,))
        require(proposal is not None, "proposal_missing")
        h = digest({"pid": pid, "expected_version": expected_version, "plan_hash": proposal["plan_hash"]})
        old = self.one("SELECT * FROM story_applications WHERE project_id='p' AND request_key=?", (key,))
        if old:
            require(old["request_hash"] == h, "key_conflict")
            return json.loads(old["mapping_json"])
        require(proposal["status"] == "valid", "already_applied")
        require(self.one("SELECT version FROM projects WHERE id='p'")[0] == expected_version, "stale_project")
        plan = json.loads(proposal["plan_json"])
        validate(plan)
        mapping = {}
        with self.db:
            for character in plan["characters"]:
                cid = uid()
                mapping[character["id"]] = cid
                self.db.execute("INSERT INTO characters(id,project_id,name,description,voice_preference,created_at) VALUES(?,'p',?,?,?,?)", (cid,character["name"],character["appearance"],character["voice"],NOW))
            ordinal = self.one("SELECT coalesce(max(ordinal),-1)+1 FROM scenes WHERE project_id='p'")[0]
            for scene in plan["scenes"]:
                sid = uid()
                mapping[scene["id"]] = sid
                self.db.execute("INSERT INTO scenes(id,project_id,ordinal,title,script) VALUES(?,'p',?,?,?)", (sid,ordinal,scene["title"],scene["summary"]))
                ordinal += 1
                for shot in scene["shots"]:
                    shid, rev = uid(), uid()
                    mapping[shot["id"]] = shid
                    self.db.execute("INSERT INTO shots(id,scene_id,ordinal,title) VALUES(?,?,?,?)", (shid,sid,shot["ordinal"],shot["title"]))
                    self.db.execute("INSERT INTO shot_revisions VALUES(?,?,1,?,?,?,?)", (rev,shid,shot["mode_suggestion"],shot["prompt"],canon({"draft":shot,"placeholder":True}),NOW))
                    self.db.execute("UPDATE shots SET active_revision_id=? WHERE id=?", (rev,shid))
            self.db.execute("INSERT INTO story_applications VALUES(?,'p',?,?,?,'append',?,?,?,?)", (uid(),pid,key,h,expected_version,expected_version+1,canon(mapping),NOW))
            self.db.execute("UPDATE story_proposals SET status='applied' WHERE id=?", (pid,))
            self.db.execute("UPDATE projects SET version=version+1 WHERE id='p'")
        return mapping

    def reconcile(self, rid, observed_charge, evidence, actor="operator"):
        require(actor == "operator" and evidence and type(observed_charge) is int and observed_charge >= 0, "reconcile_evidence")
        state = self.one("SELECT side_effect_state FROM flow_agent_runs WHERE run_id=?", (rid,))[0]
        require(state in ("pending","unknown","incident"), "reconcile_state")
        with self.db:
            self.db.execute("UPDATE flow_agent_runs SET side_effect_state='reconciled',charge_credits=?,evidence_json=?,reconciled_at=? WHERE run_id=?", (observed_charge,canon({"operator_evidence":evidence}),NOW,rid))

    def render(self, quoted=5, cap=5, actual=5, actor="operator", approved=True,
               current_quote=5, current_capability="c1", expiry=FUTURE, operation="r2v",
               supported=True, source_binding="render-binding", response="complete",
               plan_id=None):
        # Deliberately synthetic credit values, not real Flow pricing.
        require(actor == "operator" and approved and expiry > NOW, "render_approval")
        require(type(quoted) is int and quoted >= 0 and quoted == current_quote and quoted <= cap and current_capability == "c1", "quote_or_capability")
        require(supported, "unsupported")
        if operation == "native_extend":
            require(source_binding == "render-binding", "foreign_source")
        pid = plan_id or uid()
        snapshot = {"operation":operation,"quote":quoted,"binding":"render-binding"}
        h = digest(snapshot)
        prior = self.one("SELECT j.id,p.request_hash,a.amount_cap FROM jobs j JOIN approvals a ON j.approval_id=a.id JOIN render_plans p ON p.id=a.plan_id WHERE a.plan_id=?", (pid,))
        if prior:
            require(prior["request_hash"] == h and prior["amount_cap"] == cap, "render_key_conflict")
            return prior["id"]
        require(not self.blocked(), "account_blocked")
        spent = self.one("SELECT coalesce(sum(amount),0) FROM ledger_events WHERE event_type='charge'")[0]
        incidents = self.one("SELECT coalesce(sum(charge_credits),0) FROM flow_agent_runs WHERE side_effect_state='reconciled'")[0]
        require(spent + incidents + cap <= 20, "budget")
        aid, jid = uid(), uid()
        with self.db:
            self.lease(jid)
            self.db.execute("INSERT INTO render_plans(id,project_id,binding_id,request_hash,capability_hash,request_json,quote_json,quote_amount,quote_unit,quote_status,expires_at,state,created_at) VALUES(?,'p','render-binding',?,'c1',?,?,?,'credit','verified',?,'approved',?)", (pid,h,canon(snapshot),canon({"amount":quoted}),quoted,expiry,NOW))
            self.db.execute("INSERT INTO approvals VALUES(?,?,?,'c1',?,'operator',?,?)", (aid,pid,h,cap,NOW,expiry))
            self.db.execute("INSERT INTO jobs(id,project_id,account_id,approval_id,kind,state,queued_at) VALUES(?,'p','mock-account',?,'render','SUBMITTING',?)", (jid,aid,NOW))
            self.db.execute("INSERT INTO attempts(id,job_id,ordinal,provider_version,submit_marker_at,charge_status,created_at) VALUES(?,?,1,'fake',?,'pending',?)", (uid(),jid,NOW,NOW))
            self.ledger(jid,"reserve",cap,"reserved")
        self.render_calls.append(jid)
        with self.db:
            if response == "timeout":
                self.db.execute("UPDATE jobs SET state='UNKNOWN' WHERE id=?", (jid,))
                self.db.execute("UPDATE attempts SET charge_status='unknown' WHERE job_id=?", (jid,))
                self.ledger(jid,"hold",cap,"unknown")
            else:
                require(0 <= actual <= cap, "actual_exceeds_cap")
                self.db.execute("UPDATE jobs SET state='COMPLETE' WHERE id=?", (jid,))
                self.db.execute("UPDATE attempts SET accepted_at=?,charge_status='confirmed',charge_amount=? WHERE job_id=?", (NOW,actual,jid))
                self.ledger(jid,"charge",actual,"confirmed")
                self.ledger(jid,"release",cap-actual,"confirmed")
            self.db.execute("DELETE FROM account_leases WHERE owner_id=?", (jid,))
        return jid

    def ledger(self, jid, event, amount, certainty):
        self.db.execute("INSERT INTO ledger_events(id,job_id,account_id,project_id,event_type,amount,certainty,created_at) VALUES(?,?,'mock-account','p',?,?,?,?)", (uid(),jid,event,amount,certainty,NOW))


class ContractTests(unittest.TestCase):
    def setUp(self):
        # No provider network: block Python socket connections even if accidentally added.
        self.network = patch.object(socket.socket, "connect", side_effect=AssertionError("network forbidden"))
        self.network.start()
        self.addCleanup(self.network.stop)
        self.tmp = tempfile.TemporaryDirectory()
        self.addCleanup(self.tmp.cleanup)
        self.sim = Simulation(pathlib.Path(self.tmp.name) / "fixture.sqlite")
        self.addCleanup(self.sim.close)

    def run_agent(self, **kw):
        rid, h = self.sim.prepare(**kw)
        self.sim.confirm(rid, h)
        return rid, self.sim.execute(rid)

    def check_no_media(self):
        self.assertEqual(self.sim.agent.media_approvals, 0)
        self.assertEqual(self.sim.agent.media_calls, 0)
        self.assertEqual(self.sim.count("jobs"), 0)
        self.assertEqual(self.sim.count("ledger_events"), 0)
        self.assertEqual(len(self.sim.render_calls), 0)

    def test_01_schema_and_sample(self):
        Draft202012Validator.check_schema(SCHEMA)
        self.assertEqual(validate(PLAN), 31000)
        self.assertEqual(len(PLAN["characters"]), 1)
        self.assertEqual(sum(len(s["shots"]) for s in PLAN["scenes"]), 4)
        self.assertEqual(self.sim.one("PRAGMA integrity_check")[0], "ok")

    def test_02_prepare_is_local(self):
        rid, _ = self.sim.prepare()
        self.assertEqual(self.sim.state(rid), "PREPARED")
        self.assertEqual(self.sim.agent.calls, [])
        self.check_no_media()

    def test_03_missing_consent_blocked(self):
        rid, _ = self.sim.prepare()
        with self.assertRaisesRegex(ValueError, "not_consented"):
            self.sim.execute(rid)
        self.assertEqual(self.sim.agent.calls, [])

    def test_04_wrong_actor_hash_and_expired_consent(self):
        rid, h = self.sim.prepare()
        for invalid in [{"actor":"agent"}, {"expiry":PAST}]:
            with self.subTest(invalid=invalid), self.assertRaisesRegex(ValueError, "consent_invalid"):
                self.sim.confirm(rid, h, **invalid)
        with self.assertRaisesRegex(ValueError, "request_mismatch"):
            self.sim.confirm(rid, "wrong")
        self.assertEqual(self.sim.count("creative_consents"), 0)
        self.sim.confirm(rid,h)
        with self.sim.db:
            self.sim.db.execute("UPDATE creative_consents SET expires_at=? WHERE run_id=?", (PAST,rid))
        with self.assertRaisesRegex(ValueError,"consent_invalid"):
            self.sim.execute(rid)
        self.assertEqual(self.sim.agent.calls, [])

    def test_05_changed_context_blocks_send(self):
        self.sim.agent.context["account"]="other"
        with self.assertRaisesRegex(ValueError,"binding_unverified"):
            self.sim.prepare()
        self.sim.agent.context["account"]="mock-account"
        rid, h = self.sim.prepare()
        self.sim.confirm(rid,h)
        for field, val in [("account","other"),("project","other"),("session","other"),
                           ("capability","changed"),("policy","never")]:
            old = self.sim.agent.context[field]
            self.sim.agent.context[field]=val
            with self.subTest(field=field), self.assertRaises(ValueError):
                self.sim.execute(rid)
            self.sim.agent.context[field]=old
        self.assertEqual(self.sim.agent.calls, [])

    def test_06_unsafe_policy_or_transport(self):
        self.sim.agent.context["policy"]="never"
        with self.assertRaisesRegex(ValueError, "unsafe_policy"):
            self.sim.prepare()
        self.sim.agent.context["policy"]="always"
        self.sim.agent.safe_transport=False
        with self.assertRaisesRegex(ValueError, "unsafe_transport"):
            self.sim.prepare()
        self.assertEqual(self.sim.agent.calls, [])

    def test_07_auth_or_quota_not_ready(self):
        self.sim.agent.ready=False
        with self.assertRaisesRegex(ValueError, "auth_or_unavailable"):
            self.sim.prepare()
        self.sim.agent.ready=True
        self.sim.agent.quota=0
        with self.assertRaisesRegex(ValueError, "quota"):
            self.sim.prepare()
        self.assertEqual(self.sim.agent.calls, [])

    def test_08_valid_plan_text_only(self):
        rid, pid = self.run_agent()
        self.assertIsNotNone(pid)
        self.assertEqual(self.sim.state(rid), "PROPOSAL_READY")
        self.assertEqual(self.sim.count("scenes"), 0)
        self.assertEqual(self.sim.count("assets"), 0)
        self.assertEqual(self.sim.agent.calls, [rid])
        self.assertEqual(self.sim.agent.quota, 9)
        record = self.sim.one("SELECT * FROM flow_agent_runs WHERE run_id=?", (rid,))
        self.assertEqual((record["query_status"],record["remaining_queries"],record["side_effect_state"],record["charge_credits"]), ("observed",9,"clear",0))
        self.check_no_media()

    def test_09_duplicate_run_does_not_send(self):
        rid, _ = self.run_agent()
        with self.assertRaisesRegex(ValueError, "not_consented_or_replay"):
            self.sim.execute(rid)
        self.assertEqual(self.sim.agent.calls, [rid])

    def test_10_bad_json_retains_prior(self):
        _, pid = self.run_agent()
        self.sim.agent.response="not JSON"
        rid, result = self.run_agent(prior=pid)
        self.assertIsNone(result)
        self.assertEqual(self.sim.state(rid), "INVALID")
        self.assertEqual(self.sim.count("story_proposals"), 1)
        self.check_no_media()

    def test_11_unknown_fields_duplicate_keys_and_fenced_json(self):
        plan=copy.deepcopy(PLAN)
        plan["tool"]="generate_media"
        with self.assertRaises(ValidationError):
            validate(plan)
        with self.assertRaisesRegex(ValueError, "duplicate_key"):
            strict_json('{"x": 1, "x": 2}')
        with self.assertRaises(ValueError):
            strict_json('{"x": NaN}')
        self.assertEqual(strict_json("```json\n"+canon(PLAN)+"\n```"), PLAN)

    def test_12_semantic_references(self):
        mutations=[
            ("character_ref",lambda p:p["scenes"][0]["shots"][0].update(character_ids=["char_absent"])),
            ("environment_ref",lambda p:p["scenes"][0]["shots"][0].update(environment_ids=["env_absent"])),
            ("nonprior_source",lambda p:p["scenes"][0]["shots"][1].update(source_shot_id="shot_4")),
            ("duplicate_id",lambda p:p["scenes"][0]["shots"][3].update(id="shot_1")),
            ("duration",lambda p:p["scenes"][0]["shots"][0].update(duration_ms=30000)),
        ]
        for reason, mutation in mutations:
            p=copy.deepcopy(PLAN); mutation(p)
            with self.subTest(reason=reason), self.assertRaisesRegex(ValueError,reason):
                validate(p)

    def test_13_oversized_response(self):
        self.sim.agent.response="a"*60001
        rid,pid=self.run_agent()
        self.assertIsNone(pid)
        self.assertEqual(self.sim.state(rid),"INVALID")
        self.check_no_media()

    def test_14_scoped_refine_preserves_locked_material(self):
        _, prior=self.run_agent()
        revised=copy.deepcopy(PLAN)
        revised["scenes"][0]["shots"][0]["camera"]="Changed camera angle"
        self.sim.agent.response=canon(revised)
        rid, pid=self.run_agent(prior=prior,locks=("characters","script"),scope=["scenes"])
        self.assertIsNotNone(pid)
        self.assertEqual(self.sim.count("story_proposals"), 2)
        old=self.sim.one("SELECT plan_json FROM story_proposals WHERE id=?", (prior,))[0]
        self.assertEqual(json.loads(old), PLAN)
        self.assertEqual(self.sim.agent.calls[-1],rid)
        self.check_no_media()

    def test_15_changed_lock_rejected(self):
        prior=self.sim.import_manual(canon(PLAN))
        modified=copy.deepcopy(PLAN)
        modified["characters"][0]["wardrobe"]="Different clothes"
        self.sim.agent.response=canon(modified)
        rid, pid=self.run_agent(prior=prior,locks=("characters",),scope=["scenes"])
        self.assertIsNone(pid)
        self.assertEqual(self.sim.state(rid),"INVALID")
        self.assertEqual(self.sim.count("story_proposals"),1)

    def test_16_manual_import_no_login_or_calls(self):
        self.sim.agent.ready=False
        pid=self.sim.import_manual(canon(PLAN))
        self.assertEqual(self.sim.one("SELECT origin FROM story_proposals WHERE id=?",(pid,))[0],"manual")
        with self.assertRaises(ValueError):
            self.sim.import_manual("user prose, not structured JSON")
        self.assertEqual(self.sim.agent.calls,[])
        self.check_no_media()

    def test_17_apply_is_explicit_atomic_and_idempotent(self):
        _, pid=self.run_agent()
        self.assertEqual(self.sim.count("shots"),0)
        with self.assertRaisesRegex(ValueError,"stale_project"):
            self.sim.apply(pid,2,"k")
        with self.assertRaisesRegex(ValueError,"apply_operator"):
            self.sim.apply(pid,1,"k",actor="agent")
        mapping=self.sim.apply(pid,1,"k")
        self.assertEqual(mapping,self.sim.apply(pid,1,"k"))
        self.assertEqual(self.sim.count("shots"),4)
        self.assertEqual(self.sim.count("characters"),1)
        self.assertEqual(self.sim.count("story_applications"),1)
        self.assertEqual(self.sim.count("assets"),0)
        self.check_no_media()

    def test_18_apply_preserves_existing_scene(self):
        with self.sim.db:
            self.sim.db.execute("INSERT INTO scenes(id,project_id,ordinal,title) VALUES('existing','p',0,'Old')")
        pid=self.sim.import_manual(canon(PLAN))
        self.sim.apply(pid,1,"k")
        self.assertEqual(self.sim.one("SELECT title FROM scenes WHERE id='existing'")[0],"Old")
        self.assertEqual(self.sim.count("scenes"),2)

    def test_19_media_approval_positive_cost_stops(self):
        self.sim.agent.outcome="approval_6"
        rid, pid=self.run_agent()
        self.assertIsNone(pid)
        self.assertEqual(self.sim.state(rid),"UNKNOWN")
        self.assertTrue(self.sim.blocked())
        self.check_no_media()
        with self.assertRaisesRegex(ValueError,"account_blocked"):
            self.sim.render()

    def test_20_media_approval_zero_cost_stops(self):
        self.sim.agent.outcome="approval_0"
        rid, pid=self.run_agent()
        self.assertIsNone(pid)
        self.assertTrue(self.sim.blocked())
        self.check_no_media()
        with self.assertRaisesRegex(ValueError,"account_blocked"):
            self.sim.render(quoted=0,current_quote=0,actual=0,cap=0)

    def test_21_timeout_durable_block_after_restart(self):
        self.sim.agent.outcome="timeout"
        rid,pid=self.run_agent()
        self.assertIsNone(pid)
        self.assertEqual(self.sim.agent.calls,[rid])
        self.sim.db.close()
        self.sim.db=sqlite3.connect(self.sim.path)
        self.sim.db.row_factory=sqlite3.Row
        self.sim.db.execute("PRAGMA foreign_keys = ON")
        self.assertTrue(self.sim.blocked())
        self.assertIsNone(self.sim.one("SELECT charge_credits FROM flow_agent_runs WHERE run_id=?",(rid,))[0])
        with self.assertRaisesRegex(ValueError,"account_blocked"):
            self.sim.render()
        with self.assertRaisesRegex(ValueError,"not_consented_or_replay"):
            self.sim.execute(rid)

    def test_22_stale_response_cannot_apply(self):
        self.sim.agent.outcome="stale"
        rid,pid=self.run_agent()
        self.assertIsNone(pid)
        self.assertEqual(self.sim.state(rid),"UNKNOWN")
        self.assertTrue(self.sim.blocked())

    def test_23_unverified_media_clearance_blocks(self):
        self.sim.agent.outcome="unverified"
        _,pid=self.run_agent()
        self.assertIsNone(pid)
        self.assertTrue(self.sim.blocked())
        self.assertEqual(self.sim.count("story_proposals"),0)

    def test_24_quota_response_no_auto_retry(self):
        self.sim.agent.outcome="quota"
        rid,pid=self.run_agent()
        self.assertIsNone(pid)
        self.assertEqual(self.sim.state(rid),"FAILED_FINAL")
        self.assertEqual(self.sim.agent.calls,[rid])
        self.assertFalse(self.sim.blocked())
        self.check_no_media()

    def test_25_unexpected_media_incident_and_charge_projection(self):
        self.sim.agent.outcome="unexpected_media"
        rid,pid=self.run_agent()
        self.assertIsNone(pid)
        self.assertEqual(self.sim.agent.media_calls,1) # injected provider fault, not authorised action
        self.assertEqual(self.sim.agent.media_approvals,0)
        self.assertTrue(self.sim.blocked())
        with self.assertRaisesRegex(ValueError,"reconcile_evidence"):
            self.sim.reconcile(rid,None,"")
        self.sim.reconcile(rid,16,"synthetic catalogue and charge evidence")
        self.assertFalse(self.sim.blocked())
        with self.assertRaisesRegex(ValueError,"budget"):
            self.sim.render()
        self.assertEqual(self.sim.count("jobs"),0)

    def test_26_shared_lease_blocks_render_and_planner(self):
        rid,h=self.sim.prepare()
        self.sim.confirm(rid,h)
        with self.sim.db:
            self.sim.lease("existing-render-worker")
        with self.assertRaisesRegex(ValueError,"lease_busy"):
            self.sim.execute(rid)
        with self.assertRaisesRegex(ValueError,"lease_busy"):
            self.sim.render()
        self.assertEqual(self.sim.agent.calls,[])
        self.assertEqual(self.sim.render_calls,[])

    def test_27_render_requires_separate_consent(self):
        _,pid=self.run_agent()
        self.sim.apply(pid,1,"k")
        with self.assertRaisesRegex(ValueError,"render_approval"):
            self.sim.render(approved=False)
        with self.assertRaisesRegex(ValueError,"render_approval"):
            self.sim.render(actor="agent")
        self.check_no_media()

    def test_28_quote_capability_and_budget(self):
        for kwargs in [{"quoted":None},{"current_quote":6},{"cap":4},{"current_capability":"changed"},
                       {"expiry":PAST},{"supported":False},{"quoted":21,"cap":21,"actual":21,"current_quote":21}]:
            with self.subTest(kwargs=kwargs),self.assertRaises(ValueError):
                self.sim.render(**kwargs)
        self.assertEqual(self.sim.render_calls,[])

    def test_29_render_once_and_credit_reconciliation(self):
        job=self.sim.render(quoted=5,cap=5,actual=3,plan_id="plan1")
        self.assertEqual(self.sim.render(plan_id="plan1"),job)
        self.assertEqual(len(self.sim.render_calls),1)
        self.assertEqual(self.sim.count("jobs"),1)
        self.assertEqual(self.sim.one("SELECT state FROM jobs WHERE id=?",(job,))[0],"COMPLETE")
        ledger=self.sim.db.execute("SELECT event_type,amount FROM ledger_events ORDER BY rowid").fetchall()
        self.assertEqual([tuple(x) for x in ledger],[("reserve",5),("charge",3),("release",2)])
        with self.assertRaisesRegex(ValueError,"render_key_conflict"):
            self.sim.render(quoted=6,cap=6,current_quote=6,plan_id="plan1")

    def test_30_unknown_render_blocks_planning(self):
        job=self.sim.render(response="timeout")
        self.assertEqual(self.sim.one("SELECT state FROM jobs WHERE id=?",(job,))[0],"UNKNOWN")
        self.assertTrue(self.sim.blocked())
        with self.assertRaisesRegex(ValueError,"account_blocked"):
            self.sim.prepare()
        with self.assertRaisesRegex(ValueError,"account_blocked"):
            self.sim.render()
        self.assertEqual(len(self.sim.render_calls),1)

    def test_31_native_extend_requires_same_binding(self):
        with self.assertRaisesRegex(ValueError,"foreign_source"):
            self.sim.render(operation="native_extend",source_binding="other")
        self.assertEqual(len(self.sim.render_calls),0)
        self.sim.render(operation="native_extend")
        self.assertEqual(len(self.sim.render_calls),1)

    def test_32_sql_foreign_keys_and_integrity(self):
        _,pid=self.run_agent()
        self.sim.apply(pid,1,"k")
        self.assertEqual(self.sim.db.execute("PRAGMA foreign_key_check").fetchall(),[])
        self.assertEqual(self.sim.one("PRAGMA integrity_check")[0],"ok")
        self.assertEqual([x[0] for x in self.sim.db.execute("SELECT version FROM schema_migrations ORDER BY version")],[1,2,3])


def ffmpeg(*args):
    return subprocess.run(["ffmpeg","-v","error","-nostdin",*map(str,args)],check=True,capture_output=True)


def probe(path):
    result=subprocess.run(["ffprobe","-v","error","-show_entries","format=duration:stream=codec_type,width,height","-of","json",str(path)],check=True,capture_output=True,text=True)
    return json.loads(result.stdout)


class LocalMediaTests(unittest.TestCase):
    def test_33_synthetic_four_shot_export_and_last_frame(self):
        self.assertIsNotNone(shutil.which("ffmpeg"),"FFmpeg required; no skip")
        self.assertIsNotNone(shutil.which("ffprobe"),"ffprobe required; no skip")
        with tempfile.TemporaryDirectory() as d:
            directory=pathlib.Path(d)
            clips=[]
            for i,(color,seconds) in enumerate(zip(("red","green","blue","yellow"),(8,7,8,8)),1):
                path=directory/f"shot{i}.mp4"
                ffmpeg("-f","lavfi","-i",f"color=c={color}:s=320x180:r=25:d={seconds}",
                       "-f","lavfi","-i",f"sine=frequency={200+i*100}:sample_rate=48000:duration={seconds}",
                       "-c:v","libx264","-pix_fmt","yuv420p","-c:a","aac","-shortest",path)
                self.assertAlmostEqual(float(probe(path)["format"]["duration"]),seconds,delta=.10)
                clips.append(path)
            before=[hashlib.sha256(p.read_bytes()).hexdigest() for p in clips]
            frame=directory/"last-frame.png"
            ffmpeg("-sseof","-0.08","-i",clips[1],"-frames:v","1",frame)
            self.assertGreater(frame.stat().st_size,0)
            # Four actual local synthetic clips including the 7-second continuation.
            # The 8-second frame-chain clip is a separate fixture, not real Image-to-Video.
            concat=directory/"list.txt"
            concat.write_text("".join("file '"+p.name+"'\n" for p in clips))
            output=directory/"final.mp4"
            ffmpeg("-f","concat","-safe","1","-i",concat,"-c","copy",output)
            info=probe(output)
            duration=float(info["format"]["duration"])
            self.assertAlmostEqual(duration,31,delta=.15)
            self.assertEqual({s["codec_type"] for s in info["streams"]},{"audio","video"})
            self.assertEqual(before,[hashlib.sha256(p.read_bytes()).hexdigest() for p in clips])
            ffmpeg("-i",output,"-f","null","-")  # decode, not merely inspect metadata
            print(f"\nSynthetic export actual duration: {duration:.3f}s; 4 clips, 320x180, audio+video; source hashes unchanged.")


if __name__=="__main__":
    unittest.main(verbosity=2)
