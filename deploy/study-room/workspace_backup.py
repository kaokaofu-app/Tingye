"""研习室离线维护。备份 runtime/data，恢复到全新的工作目录，不切换在线服务。"""
from contextlib import closing
from datetime import datetime
from pathlib import Path, PurePosixPath
from tempfile import TemporaryDirectory, TemporaryFile
import argparse
import json
import os
import secrets
import shutil
import sqlite3
import stat
import sys
import tarfile
import time

from cryptography.exceptions import InvalidTag
from cryptography.hazmat.primitives.ciphers import Cipher, algorithms, modes


MAGIC = b"TINGYE-WORKSPACE-1\n"
NONCE = 12
TAG = 16
CHUNK = 1024 * 1024
MAX_ARCHIVE = 60 * 1024**3
SQLITE = b"SQLite format 3\x00"


class SnapshotError(Exception):
    """错误只包含操作提示，不把账号、文件内容和数据库异常回显到终端。"""


def _require(condition, message):
    if not condition:
        raise SnapshotError(message)


def _exclusive(path: Path):
    return os.fdopen(os.open(path, os.O_CREAT | os.O_EXCL | os.O_WRONLY | getattr(os, "O_BINARY", 0), 0o600), "wb")


def create_key(path: Path):
    with _exclusive(path) as output:
        output.write(secrets.token_bytes(32))
        output.flush()
        os.fsync(output.fileno())
    return {"keyCreated": True}


def _key(path: Path):
    info = path.lstat()
    _require(stat.S_ISREG(info.st_mode) and info.st_size == 32, "请选择独立生成的 32 字节备份密钥文件。")
    _require(os.name == "nt" or (info.st_mode & 0o077) == 0, "备份密钥只允许所有者读取，请先收紧权限。")
    return path.read_bytes()


def _target(path: Path):
    target = path.parent.resolve(strict=True) / path.name
    _require(not os.path.lexists(target), "目标已存在，请指定新名称。")
    return target


def _relative(name):
    path = PurePosixPath(name)
    _require(path.parts and not path.is_absolute() and path.as_posix() == name and
             ".." not in path.parts and "\\" not in name and ":" not in name and "\x00" not in name,
             "归档路径不兼容，已停止。")
    return path


def _inventory(root: Path):
    # 任何不可读子目录都中止备份。禁止跟随符号链接，避免把站点以外的资料带进归档。
    pending = [root]
    files = {}
    while pending:
        folder = pending.pop()
        for path in sorted(folder.iterdir()):
            info = path.lstat()
            directory = stat.S_ISDIR(info.st_mode)
            _require((directory or (stat.S_ISREG(info.st_mode) and info.st_nlink == 1)) and
                     not getattr(path,"is_junction",lambda:False)(),
                     "发现链接或特殊文件，请先核对数据目录。")
            name = path.relative_to(root).as_posix()
            _relative(name)
            if directory:
                pending.append(path)
            # SQLite 只读打开时也可能更新共享内存文件。持久状态由主库与 WAL 对应的事务决定。
            files[name] = (directory, info.st_size, info.st_mtime_ns, info.st_ctime_ns, info.st_ino)
    return files


def _accounts(root: Path):
    config = json.loads((root / "user/settings/auth.json").read_text("utf-8"))
    _require(isinstance(config,dict) and config.get("enabled") is True and config.get("cookie_secure") is True,
             "工作目录未启用安全登录，拒绝标记为可恢复。")
    _require((root / "system/auth/auth_secret").stat().st_size > 0, "工作目录缺少登录凭据文件。")
    users = json.loads((root / "system/auth/users.json").read_text("utf-8"))
    _require(isinstance(users,dict) and users, "账户清单为空或不可读。")
    seen, admins, guests, past_window = set(), 0, 0, 0
    for row in users.values():
        _require(isinstance(row,dict) and isinstance(row.get("id"),str) and row["id"] and row["id"] not in seen
                 and isinstance(row.get("hash"),str) and row["hash"], "账户标识缺失或重复，请核对原始身份库。")
        seen.add(row["id"])
        if row["hash"] == "!tingye-guest":
            _require(row.get("role") == "user", "访客权限异常，请核对身份库。")
            guests += 1
            try:
                created = datetime.fromisoformat(row["created_at"]).timestamp()
            except (KeyError, TypeError, ValueError, OverflowError, OSError):
                raise SnapshotError("访客账户的创建时间异常。") from None
            past_window += created + 30 * 86400 <= time.time()
        elif row.get("role") == "admin" and not row.get("disabled"):
            admins += 1
    _require(admins, "没有可用的本地管理员，请先恢复身份库。")
    return {"accounts":len(users), "guests":guests, "guestsOlderThan30Days":past_window}


def report(root: Path):
    """只返回运维需要的汇总量。兼容升级前的单人用量表，绝不查询用户标识或上传内容。"""
    root = root.resolve(strict=True)
    stats = _accounts(root)
    ledger = root/"system/auth/tingye-guest-usage.sqlite3"
    today = (int(time.time()) + 8 * 3600) // 86400
    daily = total = 0
    legacy = False
    if ledger.exists():
        _require(ledger.resolve() == ledger and ledger.is_file(), "上传账本路径异常，请核对工作目录。")
        with closing(sqlite3.connect(ledger.as_uri()+"?mode=ro", uri=True, timeout=2)) as db:
            db.execute("BEGIN")
            if db.execute("SELECT 1 FROM sqlite_master WHERE type='table' AND name='site'").fetchone():
                pool = db.execute("SELECT day,daily,total FROM site WHERE id=1").fetchone()
                _require(pool is not None and 0<=pool[1]<=pool[2], "上传汇总账本不完整，请先核查。")
                daily,total = (pool[1] if pool[0]==today else 0),pool[2]
            elif db.execute("SELECT 1 FROM sqlite_master WHERE type='table' AND name='usage'").fetchone():
                legacy = True
                daily,total = db.execute(
                    "SELECT COALESCE(SUM(CASE WHEN day=? THEN used END),0), COALESCE(SUM(used),0) FROM usage",
                    (today,),
                ).fetchone()
    return {**stats, "guestUploadTodayBytes":daily, "guestUploadTotalBytes":total,
            "legacyGuestUsage":legacy, "freeDiskBytes":shutil.disk_usage(root).free}


def _is_sqlite(path: Path):
    with path.open("rb") as source:
        header = source.read(16)
    _require(not header or header == SQLITE or path.suffix.lower() not in {".sqlite3",".sqlite"},
             "有 SQLite 文件格式不正确，已停止。")
    return header == SQLITE


def _check_db(path: Path):
    # 只在已经复制好的独立快照上使用 immutable。在线源库必须看得到已提交的 WAL 页。
    with closing(sqlite3.connect(path.as_uri()+"?mode=ro&immutable=1", uri=True)) as db:
        _require(db.execute("PRAGMA quick_check").fetchall() == [("ok",)], "数据库未通过一致性检查。")


def _sqlite_copy(source: Path, destination: Path):
    deadline = time.monotonic() + 90

    def progress(status, remaining, total):
        if time.monotonic() > deadline:
            raise SnapshotError("数据库繁忙，未完成一致快照。请暂停后台写入后重试。")

    # 已正常关闭的 WAL 库即使用只读连接也可能在源目录创建 -wal、-shm。维护窗口内没有
    # 辅助文件时按静态库读取，结束时重新核对文件版本。已有 WAL 则一定经 SQLite 读取已提交页。
    has_log = any(Path(str(source) + suffix).exists() for suffix in ("-wal","-journal"))
    mode = "?mode=ro" if has_log else "?mode=ro&immutable=1"
    with closing(sqlite3.connect(source.as_uri()+mode,uri=True,timeout=3)) as original, \
            closing(sqlite3.connect(destination)) as copy:
        original.backup(copy,pages=512,progress=progress,sleep=0.05)
    _check_db(destination)


class _Sink:
    """只向磁盘顺序写入加密数据。一个数据库快照用完随即释放，避免内存按总库大小增长。"""

    def __init__(self, target, key):
        self.target = target
        nonce = secrets.token_bytes(NONCE)
        self.cipher = Cipher(algorithms.AES(key), modes.GCM(nonce)).encryptor()
        self.cipher.authenticate_additional_data(MAGIC)
        target.write(MAGIC + nonce)

    def write(self, block):
        _require(self.target.tell() + len(block) + TAG < MAX_ARCHIVE, "工作区超过单份备份支持的容量。")
        self.target.write(self.cipher.update(block))
        return len(block)

    def finish(self):
        self.target.write(self.cipher.finalize())
        self.target.write(self.cipher.tag)
        self.target.flush()
        os.fsync(self.target.fileno())


def _decrypt(archive: Path, key: bytes, target=None):
    size = archive.stat().st_size
    remain = size - len(MAGIC) - NONCE - TAG
    _require(0 < remain and size <= MAX_ARCHIVE, "备份文件长度异常。")
    with archive.open("rb") as source:
        _require(source.read(len(MAGIC)) == MAGIC, "请选择受支持的听页工作区备份。")
        cipher = Cipher(algorithms.AES(key), modes.GCM(source.read(NONCE))).decryptor()
        cipher.authenticate_additional_data(MAGIC)
        while remain:
            encrypted = source.read(min(remain,CHUNK))
            _require(encrypted, "备份读取中断。")
            remain -= len(encrypted)
            block = cipher.update(encrypted)
            if target is not None:
                target.write(block)
        # 在认证标签验证成功之前，临时文件绝不用于解析、恢复或展示。
        cipher.finalize_with_tag(source.read(TAG))


def _add(archive, name, source, directory, mtime):
    entry = tarfile.TarInfo(name)
    entry.mode = 0o700 if directory else 0o600
    entry.mtime = mtime // 1_000_000_000
    if directory:
        entry.type = tarfile.DIRTYPE
        archive.addfile(entry)
    else:
        with source.open("rb") as file:
            entry.size = os.fstat(file.fileno()).st_size
            archive.addfile(entry,file)
    return entry.size


def backup(source: Path, target: Path, keyfile: Path):
    source, target = source.resolve(strict=True), _target(target)
    _require(not target.is_relative_to(source) and not keyfile.resolve().is_relative_to(source),
             "请将备份和独立密钥保存在工作目录之外。")
    key = _key(keyfile)
    before = _inventory(source)
    stats = _accounts(source)
    # 主库名称总排在它的辅助文件之前。Windows 下直接读已上锁的 -shm 还会触发权限错误。
    databases, sidecars = set(), set()
    for name in sorted(before):
        if not before[name][0] and name not in sidecars and _is_sqlite(source/name):
            databases.add(name)
            sidecars.update(name + suffix for suffix in ("-journal","-wal","-shm"))
    size = files = 0
    with TemporaryDirectory(prefix=".tingye-backup-", dir=target.parent) as work:
        packet = Path(work)/"encrypted"
        with _exclusive(packet) as target_file:
            encrypted = _Sink(target_file,key)
            with tarfile.open(fileobj=encrypted,mode="w|",bufsize=CHUNK) as archive:
                for name,(directory,_,mtime,*_) in before.items():
                    if name in sidecars:
                        continue
                    if name in databases:
                        with TemporaryDirectory(dir=work) as scratch:
                            snap = Path(scratch)/"db"
                            _sqlite_copy(source/name,snap)
                            size += _add(archive,name,snap,False,mtime)
                    else:
                        size += _add(archive,name,source/name,directory,mtime)
                    files += not directory
            encrypted.finish()
        after = _inventory(source)
        # 跨多个数据库和 JSON 文件不存在全局事务。维护期间发现写入，则拒绝发布这个快照。
        for name in before.keys() | after.keys():
            if name in sidecars and name.endswith("-shm"):
                continue
            _require(before.get(name) == after.get(name), "备份过程中有其他写入，请在维护窗口重新执行。")
        _decrypt(packet,key)
        # 只有完整读回并认证过的文件才获得最终名称，绝不覆盖同名备份。
        if os.name == "nt":
            packet.rename(target)
        else:
            os.link(packet,target)
    return {**stats,"files":files,"databases":len(databases),"bytes":size}


def verify(archive: Path, keyfile: Path, restore_home: Path | None = None):
    if restore_home is not None:
        restore_home = _target(restore_home)
    parent = restore_home.parent if restore_home else archive.resolve().parent
    with TemporaryDirectory(prefix=".tingye-verify-",dir=parent) as work:
        data = Path(work)/"data"
        data.mkdir(mode=0o700)
        with TemporaryFile(dir=work) as clear:
            _decrypt(archive,_key(keyfile),clear)
            clear.seek(0)
            files = size = databases = 0
            with tarfile.open(fileobj=clear,mode="r:") as tape:
                for entry in tape:
                    target = data / _relative(entry.name)
                    if entry.isdir():
                        target.mkdir(mode=0o700)
                        continue
                    _require(entry.isreg() and not entry.sparse and 0 <= entry.size <= MAX_ARCHIVE-size,
                             "备份包含不支持的文件类型。")
                    with _exclusive(target) as output, tape.extractfile(entry) as source:
                        while block := source.read(CHUNK):
                            output.write(block)
                        _require(output.tell() == entry.size, "备份中的资料不完整。")
                    size += entry.size
                    files += 1
                    if _is_sqlite(target):
                        _check_db(target)
                        databases += 1
        stats = _accounts(data)
        if restore_home is not None:
            restore_home.mkdir(mode=0o700)
            data.rename(restore_home/"data")
    return {**stats,"files":files,"databases":databases,"bytes":size}


def main():
    os.umask(0o077)
    parser = argparse.ArgumentParser(description=__doc__)
    actions = parser.add_subparsers(dest="action",required=True)
    for name in ("keygen","backup","verify","restore","report"):
        task = actions.add_parser(name)
        if name != "report":
            task.add_argument("--key",type=Path,required=True,help="独立备份密钥文件路径")
        if name in {"backup","report"}:
            task.add_argument("--data",type=Path,required=True,help="研习室运行目录下的 data")
        if name in {"backup","verify","restore"}:
            task.add_argument("--archive",type=Path,required=True,help="加密归档文件路径")
        if name == "restore":
            task.add_argument("--new-home",type=Path,required=True,help="尚不存在的工作目录")
    args = parser.parse_args()
    try:
        if args.action == "keygen":
            result = create_key(args.key)
        elif args.action == "report":
            result = report(args.data)
        elif args.action == "backup":
            result = backup(args.data,args.archive,args.key)
        else:
            result = verify(args.archive,args.key,getattr(args,"new_home",None))
        print(json.dumps(result,ensure_ascii=False))
    except SnapshotError as exc:
        sys.exit(str(exc))
    except InvalidTag:
        sys.exit("备份认证失败，请核对密钥与文件完整性。")
    except (sqlite3.Error, OSError, tarfile.TarError, ValueError, RecursionError):
        sys.exit("操作未完成，请核实身份库、数据库完整性、目录权限与可用空间。")


if __name__ == "__main__":
    main()
