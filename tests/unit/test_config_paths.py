"""The data folders may be given relative to where the server starts (the defaults are)."""

import json
import os
import subprocess
import sys
import time
from pathlib import Path

from dokwizard import config

WORKER = Path(__file__).parents[2] / "worker" / "dokwizard_worker.py"


def test_data_folders_are_absolute(tmp_path, monkeypatch):
    monkeypatch.chdir(tmp_path)
    cfg = config.load(env={"DOKWIZARD_SERVER_CACHE_DIR": "somewhere/cache"})
    assert cfg.data_dir == tmp_path / "data/app" and cfg.jobs_dir == tmp_path / "data/jobs"
    assert cfg.cache_dir == tmp_path / "somewhere/cache"


def test_worker_with_relative_folders(tmp_path):
    """Each step runs inside its job's folder, so {job} has to be a full path."""
    import socket

    job = tmp_path / "jobs/run/j_0123456789abcdef0123456789abcdef"
    (job / "src").mkdir(parents=True)
    (tmp_path / "cache").mkdir()
    fake = tmp_path / "bin/pandoc"
    fake.parent.mkdir()
    fake.write_text('#!/bin/sh\necho made > "$1"\n')
    fake.chmod(0o755)
    (job / "job.json").write_text(json.dumps({"limits": {}, "steps": [{"tool": "pandoc", "args": ["{job}/out/a.txt"]}]}))
    proc = subprocess.Popen([sys.executable, str(WORKER), "--socket", "jobs/w.sock", "--jobs", "jobs", "--cache", "cache"],
                            cwd=tmp_path, env={**os.environ, "PATH": f"{fake.parent}:{os.environ['PATH']}"})
    try:
        for _ in range(100):
            if (tmp_path / "jobs/w.sock").exists():
                break
            time.sleep(0.05)
        with socket.socket(socket.AF_UNIX) as s:
            s.settimeout(20)
            s.connect(str(tmp_path / "jobs/w.sock"))
            s.sendall(json.dumps({"run": job.name}).encode() + b"\n")
            answer = b""
            while b'"done"' not in answer:
                chunk = s.recv(65536)
                assert chunk, answer
                answer += chunk
        assert b'"ok"' in answer, answer
        assert (job / "out/a.txt").read_text() == "made\n"
    finally:
        proc.terminate()
        proc.wait(10)
