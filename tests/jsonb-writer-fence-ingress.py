#!/usr/bin/env python3
"""Real disposable Traefik file-provider and Docker image archive checks."""
import importlib.util,os,re,subprocess,tempfile,time,shutil
from pathlib import Path
assert os.environ.get("CI")=="true" and os.environ.get("GITHUB_ACTIONS")=="true" and os.geteuid()==0
root=Path(__file__).resolve().parents[1]
spec=importlib.util.spec_from_file_location("fence",root/"scripts/jsonb-cutover-writer-fence.py")
f=importlib.util.module_from_spec(spec);spec.loader.exec_module(f)
r=f.r;os.umask(0o077)
w=Path(tempfile.mkdtemp(prefix="sam-ingress-fixture.",dir="/var/tmp"))
r.WORK=w
d=w/"dynamic";d.mkdir()
cid=None
def docker(*args):return subprocess.check_output(["docker",*args],text=True).strip()
def status(host,path="/",extra=()):
    return subprocess.check_output(["curl","--noproxy","*","-k","-sS","--max-time","5","-o","/dev/null","-w","%{http_code}","--resolve",host+":"+port+":127.0.0.1",*extra,"https://"+host+":"+port+path],text=True).strip()
def eventually(host,path,expected):
    for _ in range(25):
        try:
            if status(host,path)==expected:return
        except subprocess.CalledProcessError:pass
        time.sleep(1)
    raise AssertionError("Unexpected status for "+host+path)
try:
    (d/"baseline.yaml").write_text("""http:
  routers:
    sport-base:
      rule: "Host(\x60sport.ratzeburg-ai.de\x60)"
      entryPoints: [https]
      service: ping@internal
      tls: {}
    sport-callback:
      rule: "Host(\x60sport.ratzeburg-ai.de\x60) && PathPrefix(\x60/outpost.goauthentik.io/\x60)"
      priority: 10000
      entryPoints: [https]
      service: ping@internal
      tls: {}
    sibling:
      rule: "Host(\x60neighbor.invalid\x60)"
      entryPoints: [https]
      service: ping@internal
      tls: {}
""")
    # Real binary, loopback-only random port on disposable CI runner.
    cid=docker("run","-d","--label","sam.fence.fixture="+w.name,"-p","127.0.0.1::8443","-v",str(d)+":/dynamic:ro","traefik:v3.6.25","--entrypoints.https.address=:8443","--providers.file.directory=/dynamic","--providers.file.watch=true","--ping=true","--ping.manualrouting=true")
    port=docker("port",cid,"8443/tcp").rsplit(":",1)[-1]
    assert re.fullmatch(r"[0-9]+",port)
    # ping@internal handles /ping; all other paths may be 404.
    eventually(f.HOST,"/ping","200")
    eventually("neighbor.invalid","/ping","200")
    f.install_overlay(d);f.verify_overlay(d)
    eventually(f.HOST,"/ping","418")
    for p in ("/","/healthz","/api/v1/deployment-check","/outpost.goauthentik.io/ping"):
        assert status(f.HOST,p,("-H","X-Authentik-Uid: fixture"))=="418"
    assert status("neighbor.invalid","/ping")=="200"
    try:f.install_overlay(d)
    except r.Hold:pass
    else:raise AssertionError("Existing maintenance overlay overwritten")
    # Cleanup only the fixture overlay, never production files.
    (d/f.NAME).unlink()
    eventually(f.HOST,"/ping","200")
    assert status("neighbor.invalid","/ping")=="200"
    print("A02D21B_INGRESS_FIXTURE=PASS_EXACT_HOST_TLS_CALLBACK_NEIGHBOR_RELOAD",flush=True)
    image=docker("inspect","--format","{{.Image}}",cid)
    archive=w/"image.tar"
    subprocess.run(["docker","image","save","-o",str(archive),image],check=True)
    f.image_verify(archive,image)
    try:f.image_verify(archive,"sha256:"+"0"*64)
    except r.Hold:pass
    else:raise AssertionError("Wrong image archive digest accepted")
    print("A02D21B_IMAGE_FIXTURE=PASS_REAL_DOCKER_ARCHIVE_CONFIG_AND_LAYERS",flush=True)
finally:
    if cid:
        assert docker("inspect","--format",'{{index .Config.Labels "sam.fence.fixture"}}',cid)==w.name
        docker("rm","-fv",cid)
    shutil.rmtree(w)
