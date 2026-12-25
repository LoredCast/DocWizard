"""Setups from before the renaming to DokWizard (0.4.0) keep working."""

import os
import sqlite3
import subprocess
import sys
from pathlib import Path

from dokwizard import config
from dokwizard.projects import backup

ROOT = Path(__file__).resolve().parents[2]


def test_old_variables_and_config_file(tmp_path):
    (tmp_path / "docwizard.toml").write_text('[server]\npublic_url = "https://write.example.org"\nport = 1\n')
    env = {"DOKWIZARD_CONFIG": str(tmp_path / "dokwizard.toml"), "DOCWIZARD_SERVER_PORT": "2",
           "DOCWIZARD_SERVER_HOST": "192.0.2.1", "DOKWIZARD_SERVER_HOST": "192.0.2.2"}
    cfg = config.load(env=env)
    assert cfg.server.public_url == "https://write.example.org"
    assert cfg.server.port == 2
    assert cfg.server.host == "192.0.2.2"  # the new name wins
    (tmp_path / "dokwizard.toml").write_text('[server]\npublic_url = "https://new.example.org"\n')
    assert config.load(env=env).server.public_url == "https://new.example.org"


def test_old_session_cookie():
    cfg = config.Config()
    for url, prefix in (("https://write.example.org", "__Host-"), ("http://localhost:8080", "")):
        cfg.server.public_url = url
        assert cfg.session_token({f"{prefix}docwizard": "old"}) == "old"
        assert cfg.session_token({f"{prefix}docwizard": "old", f"{prefix}dokwizard": "new"}) == "new"
        assert cfg.session_token({}) == ""


def test_old_database_and_backup(tmp_path):
    cfg = config.Config()
    cfg.server.data_dir = str(tmp_path / "data")
    (tmp_path / "data").mkdir()
    assert cfg.db_path.name == "dokwizard.db"
    db = sqlite3.connect(tmp_path / "data" / "docwizard.db")
    db.execute("CREATE TABLE t(x)")
    db.commit()
    db.close()
    assert cfg.db_path.name == "docwizard.db"
    backup.backup(cfg, tmp_path / "new")
    assert (tmp_path / "new" / "dokwizard.db").is_file()


def test_old_backup_restores(tmp_path):
    cfg = config.Config()
    cfg.server.data_dir = str(tmp_path / "made")
    subprocess.run([sys.executable, "-m", "docwizard", "migrate"], check=True,
                   env={**os.environ, "PYTHONPATH": str(ROOT / "server"), "DOCWIZARD_CONFIG": str(tmp_path / "none"),
                        "DOCWIZARD_SERVER_DATA_DIR": str(tmp_path / "made")})
    backup.backup(cfg, tmp_path / "backup")
    (tmp_path / "backup" / "dokwizard.db").rename(tmp_path / "backup" / "docwizard.db")
    cfg.server.data_dir = str(tmp_path / "restored")
    backup.restore(cfg, tmp_path / "backup")
    assert (tmp_path / "restored" / "dokwizard.db").is_file()
