"""离线验证工作区备份。所有账号、密钥和数据库都在临时目录中生成。"""
from contextlib import closing
from datetime import datetime, timedelta, timezone
from pathlib import Path
from tempfile import TemporaryDirectory
from unittest.mock import patch
import json
import os
import sqlite3
import sys
import unittest

sys.path.insert(0,str(Path(__file__).resolve().parents[1]/"deploy/study-room"))
import workspace_backup as tool


class BackupTests(unittest.TestCase):
    def setUp(self):
        temp = TemporaryDirectory(prefix="tingye-snapshot-")
        self.addCleanup(temp.cleanup)
        self.base = Path(temp.name).resolve()
        self.source = self.base/"runtime/data"
        self.archive = self.base/"test.ty"
        self.restore = self.base/"restored"
        self.key = self.base/"key"
        tool.create_key(self.key)
        account_dir = self.source/"system/auth"
        account_dir.mkdir(parents=True)
        self.accounts = account_dir/"users.json"
        self.accounts.write_text(json.dumps({
            "test-owner":{"id":"u_owner","role":"admin","hash":"!test"},
            "test-guest":{"id":"u_guest","role":"user","hash":"!tingye-guest",
                          "created_at":(datetime.now(timezone.utc)-timedelta(days=32)).isoformat()},
        }))
        (account_dir/"auth_secret").write_bytes(os.urandom(32))
        (self.source/"user/settings").mkdir(parents=True)
        (self.source/"user/settings/auth.json").write_text('{"enabled":true,"cookie_secure":true}')
        self.users = self.source/"users/u_guest"
        (self.users/"空目录").mkdir(parents=True)
        self.content = self.users/"听写.txt"
        self.content.write_text("only-the-test-student",encoding="utf-8")
        self.db = self.users/"example.sqlite3"

    def backup(self):
        return tool.backup(self.source,self.archive,self.key)

    def restore_data(self):
        return tool.verify(self.archive,self.key,self.restore)

    def test_maintenance_report_has_bytes_without_personal_details(self):
        day=(int(tool.time.time())+8*3600)//86400
        ledger=self.accounts.with_name("tingye-guest-usage.sqlite3")
        initial=tool.report(self.source)
        self.assertEqual(initial["guestUploadTodayBytes"],0)
        self.assertGreaterEqual(initial["freeDiskBytes"],0)
        self.assertFalse(ledger.exists())
        with closing(sqlite3.connect(ledger)) as db,db:
            db.execute("CREATE TABLE usage(user_id TEXT,day INTEGER,used INTEGER)")
            db.executemany("INSERT INTO usage VALUES (?,?,?)",[("private-id",day,42),("second-id",day-1,7)])
        legacy=tool.report(self.source)
        self.assertTrue(legacy["legacyGuestUsage"])
        self.assertEqual(legacy["guestUploadTotalBytes"],49)
        self.assertEqual(legacy["guestUploadTodayBytes"],42)
        with closing(sqlite3.connect(ledger)) as db,db:
            db.execute("CREATE TABLE site(id INTEGER,day INTEGER,daily INTEGER,total INTEGER)")
            db.execute("INSERT INTO site VALUES (1,?,42,100)",(day,))
        active=tool.report(self.source)
        self.assertFalse(active["legacyGuestUsage"])
        self.assertEqual(active["guestUploadTotalBytes"],100)
        self.assertNotIn("private-id",json.dumps(active))
        self.backup()
        self.restore_data()
        self.assertEqual(tool.report(self.restore/"data")["guestUploadTotalBytes"],100)

    def test_wal_committed_data_is_restored_without_active_transaction(self):
        with closing(sqlite3.connect(self.db)) as db:
            db.execute("PRAGMA journal_mode=WAL")
            db.execute("CREATE TABLE records(data TEXT)")
            db.execute("INSERT INTO records VALUES ('committed')")
            db.commit()
            db.execute("INSERT INTO records VALUES ('pending')")
            self.assertTrue(Path(str(self.db)+"-wal").exists())
            stats = self.backup()
            self.assertEqual(stats["accounts"],2)
            self.assertEqual(stats["guestsOlderThan30Days"],1)
            self.assertEqual(stats["databases"],1)
            self.assertEqual(tool.verify(self.archive,self.key),stats)
            self.assertEqual(self.restore_data(),stats)
        dest = self.restore/"data/users/u_guest"
        self.assertTrue((dest/"空目录").is_dir())
        self.assertEqual((dest/"听写.txt").read_text("utf-8"),"only-the-test-student")
        self.assertFalse((dest/"example.sqlite3-wal").exists())
        with closing(sqlite3.connect(dest/"example.sqlite3")) as restored:
            self.assertEqual(restored.execute("SELECT data FROM records").fetchall(),[("committed",)])
            self.assertEqual(restored.execute("PRAGMA integrity_check").fetchone()[0],"ok")
        contents = self.archive.read_bytes()
        self.assertNotIn(b"test-owner",contents)
        self.assertNotIn(b"only-the-test-student",contents)
        self.assertNotIn(b"committed",contents)

    def test_cleanly_closed_wal_db_is_unchanged_after_backup(self):
        with closing(sqlite3.connect(self.db)) as db:
            db.execute("PRAGMA journal_mode=WAL")
            db.execute("CREATE TABLE notes(data TEXT)")
            db.commit()
        old = list(self.users.iterdir())
        self.assertEqual(self.backup()["databases"],1)
        self.assertEqual(sorted(old), sorted(self.users.iterdir()))

    def test_wrong_key_or_corruption_never_restores_data(self):
        self.backup()
        wrong = self.base/"other"
        tool.create_key(wrong)
        with self.assertRaises(tool.InvalidTag):
            tool.verify(self.archive,wrong,self.restore)
        self.assertFalse(self.restore.exists())
        bytes_ = bytearray(self.archive.read_bytes())
        bytes_[len(bytes_)//2] ^= 1
        self.archive.write_bytes(bytes_)
        with self.assertRaises(tool.InvalidTag):
            self.restore_data()
        self.assertFalse(self.restore.exists())
        self.archive.write_bytes(bytes_[:22])
        with self.assertRaises(tool.SnapshotError):
            self.restore_data()
        self.assertFalse(self.restore.exists())

    def test_exclusive_destinations_and_key_separation(self):
        with self.assertRaises(FileExistsError):
            tool.create_key(self.key)
        with self.assertRaises(tool.SnapshotError):
            tool.backup(self.source,self.source/"copy",self.key)
        with self.assertRaises(tool.SnapshotError):
            tool.backup(self.source,self.archive,self.source/"system/auth/auth_secret")
        self.backup()
        with self.assertRaises(tool.SnapshotError):
            self.backup()
        with self.assertRaises(tool.SnapshotError):
            tool.verify(self.archive,self.key,self.source.parent)
        self.assertEqual(self.content.read_text("utf-8"),"only-the-test-student")

    def test_invalid_database_stops_the_backup(self):
        self.db.write_bytes(b"not-a-sqlite-database")
        with self.assertRaises(tool.SnapshotError):
            self.backup()
        self.assertFalse(self.archive.exists())

    def test_incomplete_authentication_stops_the_backup(self):
        self.accounts.write_text("{}")
        with self.assertRaises(tool.SnapshotError):
            self.backup()
        self.assertFalse(self.archive.exists())

    def test_mixed_snapshot_is_not_published(self):
        original = tool._add
        def changed(*args):
            count = original(*args)
            self.content.write_text("progress changed",encoding="utf-8")
            return count
        with patch.object(tool,"_add",side_effect=changed), self.assertRaises(tool.SnapshotError):
            self.backup()
        self.assertFalse(self.archive.exists())

    def test_unsupported_paths_stop_extraction(self):
        for name in ("", "../", "x/../../y", "/data", "C:/x", "x\\y", "x//y", "./data"):
            with self.assertRaises(tool.SnapshotError):
                tool._relative(name)

    def test_links_do_not_follow_files_outside_the_workspace(self):
        try:
            (self.source/"link").symlink_to(self.key)
        except OSError:
            # Windows 默认可能不开放符号链接，硬链接同样不能把外部密钥塞进数据归档。
            (self.source/"link").hardlink_to(self.key)
        with self.assertRaises(tool.SnapshotError):
            self.backup()
        self.assertFalse(self.archive.exists())


if __name__ == "__main__":
    unittest.main(verbosity=2)
