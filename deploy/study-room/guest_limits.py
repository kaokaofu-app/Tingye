"""访客上行流量控制。只记录用户 ID、日期和字节总量，不记录请求地址、文件名或正文。"""

from contextlib import closing
import os
import shutil
import sqlite3
from threading import Lock
import time

from fastapi import HTTPException
from starlette.concurrency import run_in_threadpool
from deeptutor.multi_user.identity import USERS_FILE


def positive_limit(name: str, default: int) -> int:
    value = int(os.environ.get(name, default))
    if not 1 <= value <= 1_000_000:
        raise RuntimeError(f"{name} 须为 1 至 1000000 的整数")
    return value


MIB = 1024 * 1024
# 25 MiB 的聊天附件通过 WebSocket 传输时还有 Base64 和 JSON 开销。此处检查编码后的总量。
REQUEST_BYTES = positive_limit("TINGYE_GUEST_REQUEST_MIB", 40) * MIB
DAILY_BYTES = positive_limit("TINGYE_GUEST_UPLOAD_MIB_PER_DAY", 128) * MIB
SITE_DAILY = positive_limit("TINGYE_GUEST_SITE_MIB_PER_DAY", 512) * MIB
SITE_TOTAL = positive_limit("TINGYE_GUEST_SITE_MIB_TOTAL", 4096) * MIB
RESERVE = positive_limit("TINGYE_MIN_FREE_MIB", 3072) * MIB
LEDGER = USERS_FILE.with_name("tingye-guest-usage.sqlite3")
SMALL_MESSAGE = 64 * 1024
DAY = 86400


class DiskLease:
    """同一 API 进程内先预留并发请求尚未落盘的空间，避免两个请求同时占用最后一块余量。"""

    _lock = Lock()
    _pending = 0

    def __init__(self):
        self.amount = 0

    @classmethod
    def allow_new_workspace(cls):
        # 创建用户还要原子替换一遍账户索引，低空间时优先保证现有用户可继续阅读和退出。
        with cls._lock:
            available = shutil.disk_usage(LEDGER.parent).free - RESERVE - cls._pending
        if available < MIB + USERS_FILE.stat().st_size:
            raise HTTPException(507, "研习室暂时没有足够空间创建访客工作区，请稍后再试。")

    def take(self, size: int):
        with self._lock:
            if shutil.disk_usage(LEDGER.parent).free < RESERVE + DiskLease._pending + size:
                raise HTTPException(507, "研习室空间暂时不足，已暂停附件和大文件上传。仍可阅读和发送短文本。")
            self.amount += size
            DiskLease._pending += size

    def release(self):
        if self.amount:
            with self._lock:
                DiskLease._pending -= self.amount
                self.amount = 0


def _reserve(user_id: str | None, size: int, lease: DiskLease | None = None):
    # 正式账号只接受低空间保护，绝不占用访客额度。
    if lease is not None:
        lease.take(size)
    if user_id is None:
        return
    # 按北京时间零点重置，同一用户的 HTTP 与 WS 上传原子累加。每个用户始终只占一行。
    now = int(time.time()) + 8 * 3600
    day = now // DAY
    with closing(sqlite3.connect(LEDGER, timeout=2)) as db, db:
        db.execute("BEGIN IMMEDIATE")
        db.execute("CREATE TABLE IF NOT EXISTS usage(user_id TEXT PRIMARY KEY, day INTEGER NOT NULL, used INTEGER NOT NULL)")
        db.execute("""CREATE TABLE IF NOT EXISTS site(
            id INTEGER PRIMARY KEY CHECK(id=1), day INTEGER NOT NULL,
            daily INTEGER NOT NULL CHECK(daily>=0), total INTEGER NOT NULL CHECK(total>=daily))""")
        row = db.execute("SELECT day,used FROM usage WHERE user_id=?", (user_id,)).fetchone()
        total = size + (row[1] if row and row[0] == day else 0)
        retry = {"Retry-After":str(DAY-now%DAY)}
        if total > DAILY_BYTES:
            raise HTTPException(429, f"今天的访客上传额度为 {DAILY_BYTES//MIB} MiB，已不足本次上传。请在北京时间零点后重试。",
                                headers=retry)
        pool = db.execute("SELECT day,daily,total FROM site WHERE id=1").fetchone()
        if pool is None:
            # 旧账本每位访客只记最后一次上传日，先带入可核对的历史量，不因升级清零。
            daily,all_days = db.execute(
                "SELECT COALESCE(SUM(CASE WHEN day=? THEN used END),0), COALESCE(SUM(used),0) FROM usage",
                (day,),
            ).fetchone()
        else:
            daily,all_days = (pool[1] if pool[0]==day else 0),pool[2]
        if all_days + size > SITE_TOTAL:
            raise HTTPException(507, "访客可用的上传总量已满。仍可阅读和发送短文本，请联系管理员扩容。")
        if daily + size > SITE_DAILY:
            raise HTTPException(429, "今天全站访客上传额度已满，请在北京时间零点后重试。",headers=retry)
        db.execute("INSERT OR REPLACE INTO site VALUES (1,?,?,?)", (day,daily+size,all_days+size))
        db.execute("INSERT OR REPLACE INTO usage VALUES (?,?,?)", (user_id,day,total))


def check_size(size: int):
    if size > REQUEST_BYTES:
        raise HTTPException(413, f"访客每次上传的总量不能超过 {REQUEST_BYTES//MIB} MiB。请缩小文件或分批上传。")


async def reserve(user_id: str | None, size: int, lease: DiskLease):
    if not size:
        return
    try:
        await run_in_threadpool(_reserve,user_id,size,lease)
    except (sqlite3.Error,OSError):
        raise HTTPException(503,"暂时无法核对上传额度，请稍后重试。") from None


def metered_receive(receive, headers, user_id: str | None, lease: DiskLease):
    """已知大小时提前拒绝超限，分块上传逐段累计，不在内存中复制或拼装请求正文。"""
    declared = headers.get("content-length", "0")
    if len(declared)>18 or not declared.isascii() or not declared.isdigit():
        raise HTTPException(400, "无法核对上传长度，请重新选择文件。")
    expected = int(declared)
    if user_id is not None:
        check_size(expected)
    content_type = headers.get("content-type","").lower()
    file = content_type.startswith(("multipart/","application/octet-stream","application/pdf","image/","video/","audio/"))
    charged = seen = 0

    async def read():
        nonlocal charged, seen
        message = await receive()
        if message["type"] == "http.request":
            seen += len(message.get("body",b""))
            if user_id is not None:
                check_size(seen)
            amount = max(seen,expected)
            # 普通短文本、控制指令不占文件额度。无长度的流在首块核验，此后每 MiB 和结束时再补记。
            if (file or amount >= SMALL_MESSAGE) and amount > charged and (
                not charged or expected > charged or seen - charged >= MIB or not message.get("more_body")
            ):
                await reserve(user_id, amount-charged,lease)
                charged = amount
        return message
    return read
