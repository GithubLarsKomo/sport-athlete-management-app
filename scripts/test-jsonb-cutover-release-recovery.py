#!/usr/bin/env python3
"""Synthetic safety tests for the separate 013 recovery orchestration.
No production Docker, PostgreSQL, network, backup or credential access.
"""
import contextlib, importlib.util, json, os, subprocess, sys, tempfile, threading, unittest
from pathlib import Path
from unittest import mock

spec=importlib.util.spec_from_file_location("release_recovery",Path(__file__).with_name("jsonb-cutover-release-recovery.py"))
s=importlib.util.module_from_spec(spec);spec.loader.exec_module(s)
HOLD=s.r.Hold
A="a"*64;B="b"*64

class CheckpointTests(unittest.TestCase):
    def test_stray_lines_do_not_authorize_or_abort(self):
        rd,wr=os.pipe()
        try:
            os.write(wr,b"\nwrong\nROTATION_ALREADY_COMPLETED_013\n")
            s.wait_checkpoint(rd,"ROTATION_ALREADY_COMPLETED_013",1)
        finally:
            os.close(rd);os.close(wr)
    def test_timeout_remains_hold(self):
        rd,wr=os.pipe()
        try:
            with self.assertRaises(HOLD):
                s.wait_checkpoint(rd,"CONFIRM",0.01)
        finally:
            os.close(rd);os.close(wr)
    def test_eof_never_authorizes(self):
        rd,wr=os.pipe()
        os.close(wr)
        try:
            with self.assertRaises(HOLD):
                s.wait_checkpoint(rd,"CONFIRM",1)
        finally:
            os.close(rd)

class ReceiptTests(unittest.TestCase):
    def records(self):
        return ({"main":s.m.MAIN,"prepared_sha256":s.m.PREPARED,"offsite_sha256":s.m.OFFSITE,
                 "regular_backup_sha256":A,"rollback_boundary":"NO_DATA_ROLLBACK_FROM_INTENT"},
                {"main":s.m.MAIN,"prepared_sha256":s.m.PREPARED,"offsite_recovery_sha256":s.m.OFFSITE,
                 "verified_013":True})
    def test_exact_intent(self):
        i,b=self.records();s.validate_intent(i,b,A)
    def test_reject_drift(self):
        for key in ("main","prepared_sha256","offsite_sha256","regular_backup_sha256","rollback_boundary"):
            with self.subTest(key=key):
                i,b=self.records();i[key]="wrong"
                with self.assertRaises(HOLD):s.validate_intent(i,b,A)
        i,b=self.records();b["verified_013"]=False
        with self.assertRaises(HOLD):s.validate_intent(i,b,A)
    def test_preserve_original_and_reject_second_attempt(self):
        with tempfile.TemporaryDirectory() as td, mock.patch.object(s,"W",Path(td)), mock.patch.object(s.r,"private_file",side_effect=lambda p:p):
            i,b=self.records()
            backup=s.W/"release-backup.json";backup.write_text(json.dumps(b))
            i["regular_backup_sha256"]=s.a.sha(backup)
            intent=s.W/"release-intent.json";intent.write_text(json.dumps(i))
            before=intent.read_bytes()
            self.assertEqual(s.original_evidence(),(s.a.sha(intent),s.a.sha(backup)))
            for name in ("release-complete.json","release-recovery-intent.json","release-recovery-intent.partial","release-recovery-complete.json"):
                with self.subTest(name=name):
                    p=s.W/name;p.touch()
                    with self.assertRaises(HOLD):s.original_evidence()
                    p.unlink()
            self.assertEqual(intent.read_bytes(),before)
    def test_archive_prior_intent_only_after_matching_evidence(self):
        with tempfile.TemporaryDirectory() as td, mock.patch.object(s,"W",Path(td)), mock.patch.object(s.r,"private_file",side_effect=lambda p:p), mock.patch.object(s.o,"docker",return_value=""):
            prior=s.W/"release-recovery-intent.json"
            record={"main":s.m.MAIN,"original_intent_sha256":A,"regular_backup_sha256":B,
                    "prepared_sha256":s.m.PREPARED,"offsite_sha256":s.m.OFFSITE,
                    "rollback_boundary":"NO_DATA_ROLLBACK_FROM_INTENT"}
            prior.write_text(json.dumps(record))
            digest=s.a.sha(prior)
            with self.assertRaises(HOLD):s.archive_fenced_attempt(B,B)
            self.assertTrue(prior.is_file())
            s.archive_fenced_attempt(A,B)
            self.assertFalse(prior.exists())
            self.assertEqual(s.a.sha(s.W/("release-recovery-attempt-"+digest+".json")),digest)
    def test_logs_do_not_overwrite_original_and_keep_cleanup_semantics(self):
        with mock.patch.object(s.r,"run") as original:
            s.unique_logs()
            s.r.run(["synthetic"],name="release-runtime-acl")
            s.r.run(["synthetic"],name="cleanup-release-role")
            first,second=[x.kwargs["name"] for x in original.call_args_list]
            self.assertTrue(first.startswith("recovery-"))
            self.assertTrue(first.endswith("-release-runtime-acl"))
            self.assertTrue(second.startswith("cleanup-recovery-"))
            self.assertNotEqual(first,"release-runtime-acl")

class ProbeTests(unittest.TestCase):
    def test_authentication_result_and_secret_transport(self):
        for result,ok in [
            ({"status":"PREPARATION_REQUIRED","reason":"ATHLETE_NOT_CONFIGURED","addr":"10.0.0.5"},True),
            ({"status":"HOLD","reason":"28P01"},False),
            ({"status":"PREPARATION_REQUIRED","reason":"ATHLETE_NOT_CONFIGURED","addr":"10.0.0.6"},False),
            ({"status":"HOLD","reason":"unexpected sensitive detail"},False)]:
            with self.subTest(result=result), mock.patch.object(s.o,"docker",side_effect=[s.IMAGE_ID,"10.0.0.5",""]), mock.patch.object(s.r,"run",return_value=json.dumps(result)) as run:
                if ok:s.probe({"container":"synthetic"},A)
                else:
                    with self.assertRaises(HOLD) as exc:s.probe({"container":"synthetic"},A)
                    self.assertNotIn("sensitive detail",str(exc.exception))
                self.assertEqual(run.call_args.kwargs["data"],A.encode())
                self.assertNotIn(A," ".join(run.call_args.args[0]))
                self.assertIn("--read-only",run.call_args.args[0])
                self.assertIn("--rm",run.call_args.args[0])
    def test_cleanup_removes_only_matching_probe(self):
        cid="c"*64;token="a"*16
        v={"status":"PREPARATION_REQUIRED","reason":"ATHLETE_NOT_CONFIGURED","addr":"10.0.0.5"}
        with mock.patch.object(s.secrets,"token_hex",return_value=token), mock.patch.object(s.o,"docker",side_effect=[s.IMAGE_ID,"10.0.0.5",cid+"|"+token,"",""]) as docker, mock.patch.object(s.r,"run",return_value=json.dumps(v)):
            s.probe({"container":"synthetic"},A)
            self.assertEqual(docker.call_args_list[3].args,("rm","-f",cid))
        with mock.patch.object(s.secrets,"token_hex",return_value=token), mock.patch.object(s.o,"docker",side_effect=[s.IMAGE_ID,"10.0.0.5",cid+"|wrong"]) as docker, mock.patch.object(s.r,"run",return_value=json.dumps(v)):
            with self.assertRaises(HOLD):s.probe({"container":"synthetic"},A)
            self.assertEqual(docker.call_count,3)
    def test_rebuilt_image_requires_exact_source_before_password(self):
        image="sha256:"+"f"*64
        v={"status":"PREPARATION_REQUIRED","reason":"ATHLETE_NOT_CONFIGURED","addr":"10.0.0.5"}
        with mock.patch.object(s.o,"docker",side_effect=[image,"10.0.0.5",""]), mock.patch.object(s.o,"image_manifest",return_value={"server.mjs":"fixture"}), mock.patch.object(s.r,"run",side_effect=["MATCH",json.dumps(v)]) as run:
            s.probe({"container":"synthetic"},A)
            first,second=run.call_args_list
            self.assertIn("none",first.args[0])
            self.assertNotIn(A.encode(),first.kwargs["data"])
            self.assertIn(image,second.args[0])
            self.assertEqual(second.kwargs["data"],A.encode())
        with mock.patch.object(s.o,"docker",return_value=image), mock.patch.object(s.o,"image_manifest",return_value={"server.mjs":"fixture"}), mock.patch.object(s.r,"run",return_value="WRONG") as run:
            with self.assertRaises(HOLD):s.probe({"container":"synthetic"},A)
            self.assertEqual(run.call_count,1)
            self.assertNotIn(A.encode(),run.call_args.kwargs["data"])
    def test_wrong_image_fails_before_network_probe(self):
        with mock.patch.object(s.o,"docker",return_value="wrong"), mock.patch.object(s.r,"run") as run:
            with self.assertRaises(HOLD):s.probe({"container":"synthetic"},A)
            run.assert_not_called()

class BoundaryTests(unittest.TestCase):
    @contextlib.contextmanager
    def fixture(self,argv,rotate=True):
        with tempfile.TemporaryDirectory() as td, contextlib.ExitStack() as stack:
            w=Path(td)
            def p(obj,name,**kw):return stack.enter_context(mock.patch.object(obj,name,**kw))
            p(s,"W",new=w);p(s.sys,"argv",new=["recovery"]+argv)
            p(s.sys,"stdin",new=mock.Mock(isatty=mock.Mock(return_value=True)))
            p(s.f.h,"workspace");p(s,"unique_logs")
            p(s,"original_evidence",return_value=(A,B))
            p(s.f.h,"read_evidence",return_value={"container":"synthetic"})
            p(s.o,"docker",return_value=str(w))
            p(s.r,"available_mem",return_value=8*1024**3);p(s.r,"df",return_value=10*1024**3)
            p(s.r,"STOP",new=threading.Event());p(s.r,"ABORT",new=threading.Event());p(s.r,"RESOURCE",new={})
            p(s.r,"MONITOR",new=None);p(s.r,"monitor",return_value=None)
            p(s.a,"Lease",return_value=contextlib.nullcontext("lease"))
            p(s.o,"preflight");p(s.o,"db_pin");p(s.o,"runtime_acl");p(s.o,"historical")
            p(s,"verifier",side_effect=[A,B if rotate else A,B if rotate else A])
            p(s.o,"read_routes",side_effect=[(A,"ping"),(B if rotate else A,"ping"),(B if rotate else A,"ping")])
            p(s.inv,"psql",return_value="true")
            p(s.o,"backup_receipt",return_value=B);p(s.o,"prompt")
            p(s.getpass,"getpass",return_value=A)
            p(s.o,"role_sql",return_value="synthetic-pinned-role-sql")
            sql=p(s.o,"sql",side_effect=HOLD("SYNTHETIC_LOGIN_FAILURE"))
            fail=p(s.o,"refence")
            p(s.signal,"signal")
            yield w,sql,fail
    def test_classification_never_enables_login(self):
        with self.fixture(["--classify-only"]) as (w,sql,fail):
            s.main()
            sql.assert_not_called();fail.assert_not_called()
            self.assertFalse((w/"release-recovery-intent.json").exists())
    def test_missing_rotation_fails_before_login_intent(self):
        with self.fixture(["--confirm","SPORT_RELEASE_RECOVERY_013","--external-writers-frozen"],rotate=False) as (w,sql,fail):
            with self.assertRaises(HOLD):s.main()
            sql.assert_not_called();fail.assert_not_called()
            self.assertFalse((w/"release-recovery-intent.json").exists())
    def test_prior_rotation_attestation_reaches_guarded_login(self):
        with self.fixture(["--confirm","SPORT_RELEASE_RECOVERY_013","--external-writers-frozen","--rotation-already-completed"],rotate=False) as (w,sql,fail):
            with self.assertRaises(HOLD):s.main()
            sql.assert_called_once();fail.assert_called_once()
            self.assertEqual(json.loads((w/"release-recovery-intent.json").read_text())["rotation_mode"],"prior_operator_attestation")
    def test_failure_after_intent_always_refences(self):
        with self.fixture(["--confirm","SPORT_RELEASE_RECOVERY_013","--external-writers-frozen"]) as (w,sql,fail):
            with self.assertRaises(HOLD):s.main()
            sql.assert_called_once();fail.assert_called_once()
            self.assertTrue((w/"release-recovery-intent.json").is_file())
            self.assertFalse((w/"release-recovery-complete.json").exists())

if __name__=="__main__":
    unittest.main(verbosity=2)
