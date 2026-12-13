"""在保留 DeepTutor 账户隔离的前提下，给普通浏览器颁发访客会话。"""

from collections import deque
from contextlib import closing
from datetime import datetime
from functools import lru_cache
import hmac
import json
import os
from pathlib import Path
import re
import secrets
import sqlite3
from threading import Lock, RLock
import time
from typing import NamedTuple

from fastapi import APIRouter, Depends, HTTPException, Request
from fastapi.responses import HTMLResponse, JSONResponse, Response, StreamingResponse
from starlette.concurrency import run_in_threadpool
from starlette.datastructures import MutableHeaders
from starlette.requests import ClientDisconnect, HTTPConnection

import guest_limits as limits
from deeptutor.api.routers.auth import AUTH_COOKIE_NAME, require_learning_surface
from deeptutor.core.errors import AccessError
from deeptutor.multi_user.identity import USERS_FILE, load_users, save_user
from deeptutor.services.config import load_auth_settings
from deeptutor.services.auth import (
    AUTH_ENABLED,
    AUTH_SECRET,
    POCKETBASE_ENABLED,
    TOKEN_EXPIRE_HOURS,
    create_token,
    decode_token,
    delete_user,
    get_user_info,
)

router = APIRouter()
ORIGIN = os.environ.get("TINGYE_STUDY_ORIGIN", "https://study.kaokaofu.top")
PATH = "/api/auth/guest-access"
VISITOR_COOKIE = "__Host-tingye_visitor"
VISITOR_AGE = 30 * 24 * 60 * 60
NO_PASSWORD = "!tingye-guest"
PREFIX = "访客-"
COOKIE_OPTIONS = {"path": "/", "secure": True, "httponly": True, "samesite": "lax"}
# 与上游登录路由在同一阶段读取。跳过安装脚本启动时，也不能让普通登录回退到明文 Cookie。
AUTH_COOKIE_SECURE = load_auth_settings().get("cookie_secure") is True
LOGIN = {"/api/auth/login", "/api/auth/device-login", "/api/auth/session-handoff/complete"}
LOGOUT = "/api/auth/logout"
STATUS = "/api/auth/status"
OAUTH = "/api/settings/providers/openai-codex/oauth/"
GUEST_LINK = {OAUTH+"start", OAUTH+"complete"}
VIDEO_ACCOUNT = "/api/video-learning/invidious/account/"
GUEST_UNLINK = {OAUTH+"cancel", OAUTH+"logout", VIDEO_ACCOUNT+"disconnect"}
KB = "/api/knowledge-bases/"
PIPELINE = KB+"rag-pipelines/"
# 1.7.5 的这些设置直接持久化到管理员共享设置目录。个人知识库及其检索模式不在本集合里。
ADMIN_CONFIG = {PIPELINE+engine+"/config" for engine in (
    "pageindex","ima","lightrag-server","llamaindex","graphrag","lightrag",
)} | {
    PIPELINE+"active-model",
    # 这两项写入服务端共享的 main.yaml / agents.yaml，不能按个人界面偏好放行。
    "/api/capabilities/settings","/api/memory/settings",
}
GUEST_CREDENTIAL = {
    "/api/auth/session-handoff", "/api/auth/profile/password", "/api/auth/devices",
    "/api/marginnote4/pair", VIDEO_ACCOUNT+"authorize", VIDEO_ACCOUNT+"callback",
    "/api/auth/openai-codex/callback", "/api/space/mcp/oauth/callback",
    KB+"list-ima", KB+"probe-ima", KB+"connect-ima", KB+"connect-lightrag-server", KB+"probe-lightrag-server",
}
GUEST_MCP_WRITE = re.compile(r"/api/space/mcp/(?:servers/[^/]+(?:/authorize|/test)?|catalog/[^/]+/install)")
PARTNERS = "/api/partners"
GUEST_PARTNER_LINK = re.compile(
    r"/api/partners/[^/]+/(?:links/code|channels/weixin/qr(?:/[^/]+)?|channel-onboarding/[^/]+(?:/apply)?)"
)
GUEST_DEVICE_REVOKE = re.compile(
    r"/api/(?:(?:space/mcp/servers|marginnote4/devices)/[^/]+|partners/[^/]+/(?:links/.+|channel-onboarding/[^/]+))"
)
# 适配 1.7.5。工具安装和凭据绑定要求正式身份。部署方的语音、索引、远端资料源并不使用个人 LLM 授权。
# 不拦截笔记、手动日历、看板、个人文件和题库，也不限制已有资料的下载、撤销与停止操作。
GUEST_EXTERNAL = {
    "GET": re.compile(r"/api/(?:skills/hub/(?:catalog|detail)|subagents/detect)"),
    "POST": re.compile(
        r"/api/(?:skills/install|subagents/connections(?:/[^/]+/message)?|"
        r"visualizers/(?:import|bundled/[^/]+/install|[^/]+/enable)|"
        r"settings/providers/openai-codex/models/(?:refresh|reasoning-effort)|"
        r"partners/[^/]+/(?:channels/reload|scheduled-tasks)|"
        r"system/test/(?:llm|embeddings|search)|voice/(?:tts|stt)|reading/materials/[^/]+/read-aloud|"
        r"knowledge-bases(?:/(?:connect-[^/]+|probe-[^/]+|[^/]+/(?:upload|reindex|retry|"
        r"link-folder|sync-folder/[^/]+|github-source|sync-github|web-source|sync-web|web-source/[^/]+/retry)))?)"
    ),
    "PUT": re.compile(r"/api/partners/[^/]+/scheduled-tasks/[^/]+"),
}
AUTO_PROCESS = re.compile(r"/api/reading/(?:materials|library/import-urls|materials/[^/]+/retry)")
SOURCE_SCHEDULE = re.compile(r"/api/knowledge-bases/[^/]+/web-source/[^/]+/schedule")
# 插件动态路由可调用服务进程，静态清单、介绍和页面资源由原有权限继续管理。
PLUGIN_READ = re.compile(r"/api/plugins/(?:extensions|catalog|state|[^/]+/(?:info|pages/[^/]+(?:/assets/.+)?))")
# 只有实际启动生成的入口才查询模型权限。统一 /ws 的消息和断点续传由上游的逐轮授权控制。
GUEST_GENERATION = {
    "GET": re.compile(r"/api/(?:dashboard/suggestions|reading/workspaces/[^/]+/ask-hint)"),
    "POST": re.compile(
        r"/api/(?:dashboard/suggestions/refresh|documents/actions/(?:edit|edit-react(?:/stream)?|automark)|"
        r"reading/materials/[^/]+/extensions/[^/]+/actions/[^/]+|video-learning/materials/[^/]+/mark-suggestions|"
        r"memory/(?:runs/start|doc/[^/]+/[^/]+/(?:update|audit|dedup))|"
        r"mastery-paths/(?:topics(?:/draft)?|progress/[^/]+/generate-from-(?:notebook|reading))|"
        r"books(?:/(?:confirm-proposal|confirm-spine|compile-page|regenerate-block|deep-dive|supplement|resume|rebuild))?|"
        r"partners/(?:drafts/[^/]+/confirm|[^/]+/(?:start|chat(?:/execute-stream)?))|"
        r"partner-groups/[^/]+/(?:messages|invocations(?:/[^/]+/approve)?|rounds/[^/]+/summary|turns/[^/]+/partners/[^/]+/retry))"
    ),
    "WEBSOCKET": re.compile(r"/ws/(?:questions/(?:generate|mimic|judge)|books|mastery-paths|(?:partner-groups|partners)/[^/]+)"),
}
NOTES = "/api/notebooks"
NOTE_ADD = NOTES+"/actions/add-record"
NOTE_STREAM = NOTE_ADD+"-with-summary"
GUEST_SAVE = NOTES+"/actions/tingye-save"
CLOSED = USERS_FILE.with_name("tingye-guest-logout.sqlite3")

# 一台单进程研习室的默认容量。按真实用户量调整，任何阈值都不得清理或覆盖已有账户。
MAX_NEW_SESSIONS_PER_MINUTE = limits.positive_limit("TINGYE_GUESTS_PER_MINUTE", 120)
MAX_NEW_SESSIONS_PER_DAY = limits.positive_limit("TINGYE_GUESTS_PER_DAY", 600)
MAX_STORED_GUESTS = limits.positive_limit("TINGYE_GUEST_CAPACITY", 5000)
MAX_WRITES_PER_MINUTE = limits.positive_limit("TINGYE_GUEST_WRITES_PER_MINUTE", 180)
_creates = deque()
_provision_lock = RLock()
_usage_lock = Lock()
_writes: dict[str, deque] = {}
_next_cleanup = 0.0
_entry_html = Path(__file__).with_name("guest-entry.html").read_text(encoding="utf-8")


def _require_guest_service():
    if not AUTH_ENABLED or not AUTH_COOKIE_SECURE or not AUTH_SECRET or POCKETBASE_ENABLED:
        raise HTTPException(503, "访客工作区暂不可用")


def _sign(visitor: str, expires: int) -> str:
    # 使用独立的用途前缀。访客凭据无法作为上游 API 访问令牌使用。
    text = f"tingye-visitor-v1:{visitor}:{expires}".encode()
    return hmac.digest(AUTH_SECRET.encode(), text, "sha256").hex()


def _version(path: Path):
    try:
        meta = path.stat()
        return meta.st_ino, meta.st_mtime_ns, meta.st_ctime_ns, meta.st_size
    except FileNotFoundError:
        return None


class Account(NamedTuple):
    user_id: str
    role: str
    disabled: bool
    guest: bool
    created_at: str


@lru_cache(maxsize=1)
def _accounts(version):
    # 复用上游权威身份存储。只缓存核对所需的公开字段和访客标记，不缓存密码散列或签名。
    # 上游以原子替换更新用户清单，下一次请求检查文件版本后立即看到停用或权限变动。
    # 上游读取旧版账户时可能顺带规范化并写回。与新增访客共用锁，缓存命中则无需等待。
    with _provision_lock:
        return {
            name: Account(row["id"], row["role"], row["disabled"], row["hash"] == NO_PASSWORD, row["created_at"])
            for name, row in load_users().items()
        }


@lru_cache(maxsize=1)
def _closed(version):
    if version is None:
        return frozenset()
    with closing(sqlite3.connect(CLOSED.as_uri() + "?mode=ro", uri=True, timeout=2)) as db:
        return frozenset(row[0] for row in db.execute(
            "SELECT tag FROM closed WHERE expires > ?", (int(time.time()),)
        ))


def _close_visitor(cookie: str):
    # 退出时仅撤销本次签名。保留学习资料与账户，不在日志或数据库中保存原始 Cookie。
    with _provision_lock:
        result = _visitor_claim(cookie)
        if not result:
            return
        _, expires, tag = result
        with closing(sqlite3.connect(CLOSED, timeout=2)) as db, db:
            db.execute("CREATE TABLE IF NOT EXISTS closed(tag BLOB PRIMARY KEY, expires INTEGER NOT NULL)")
            db.execute("DELETE FROM closed WHERE expires <= ?", (int(time.time()),))
            db.execute("INSERT OR REPLACE INTO closed VALUES (?,?)", (tag,expires))
        _closed.cache_clear()


def _visitor_claim(cookie: str):
    match = re.fullmatch(r"([0-9a-f]{16})\.([0-9]{10})\.([0-9a-f]{64})", cookie)
    if not match:
        return None
    visitor, expiry, signature = match.groups()
    expires = int(expiry)
    if expires <= time.time() or not hmac.compare_digest(signature, _sign(visitor, expires)):
        return None
    tag = hmac.digest(AUTH_SECRET.encode(), ("tingye-logout:" + cookie).encode(), "sha256")
    return visitor, expires, tag


def _restore_visitor(cookie: str):
    result = _visitor_claim(cookie)
    if not result:
        return None
    visitor, expires, tag = result
    if tag in _closed(_version(CLOSED)):
        return None
    record = _accounts(_version(USERS_FILE)).get(PREFIX + visitor)
    if not record or not record.guest or record.role != "user" or record.disabled:
        return None
    return visitor, expires, record.user_id


def _active_account(token) -> bool:
    record = _accounts(_version(USERS_FILE)).get(token.username)
    if record:
        return not record.disabled and not record.guest and record.user_id == token.user_id and record.role == token.role
    # 仅配置文件声明的管理员不会写入 users.json，仍须走原本的账户核对逻辑。
    active = get_user_info(token.username)
    return bool(active and not active["disabled"] and active["id"] == token.user_id and active["role"] == token.role)


def _recent(created: str) -> bool:
    try:
        return datetime.fromisoformat(created).timestamp() > time.time() - 86400
    except (TypeError, ValueError, OSError, OverflowError):
        return True


def _budget(user_id: str) -> bool:
    # 只对访客变更操作和大消息计数，不让站内列表轮询、连接握手和阅读原文消耗写入名额。
    global _next_cleanup
    with _usage_lock:
        now = time.monotonic()
        if now >= _next_cleanup:
            for old_id, times in list(_writes.items()):
                if not times or now - times[-1] >= 60:
                    del _writes[old_id]
            _next_cleanup = now + 60
        recent = _writes.setdefault(user_id, deque())
        while recent and now - recent[0] >= 60:
            recent.popleft()
        if len(recent) >= MAX_WRITES_PER_MINUTE:
            return False
        recent.append(now)
        return True


def _count_write(user_id: str):
    if not _budget(user_id):
        raise HTTPException(429, "操作过于频繁，请稍后再试", headers={"Retry-After":"60"})


def _new_visitor():
    # 单个 API 进程内限制新账户创建速率，已有访客续用工作区不消耗新名额。
    now = time.monotonic()
    while _creates and now - _creates[0] >= 60:
        _creates.popleft()
    if len(_creates) >= MAX_NEW_SESSIONS_PER_MINUTE:
        raise HTTPException(429, "研习室当前访问较多，请稍后重试", headers={"Retry-After": "60"})
    accounts = _accounts(_version(USERS_FILE))
    if not any(row.role == "admin" and not row.disabled and not row.guest for row in accounts.values()):
        raise HTTPException(503, "研习室暂时无法创建访客工作区")
    visitors = [row for row in accounts.values() if row.guest]
    if len(visitors) >= MAX_STORED_GUESTS:
        raise HTTPException(503, "访客工作区容量已满，已有工作区仍可使用")
    if sum(_recent(row.created_at) for row in visitors) >= MAX_NEW_SESSIONS_PER_DAY:
        raise HTTPException(429, "新增访客较多，请稍后再试", headers={"Retry-After": "3600"})
    limits.DiskLease.allow_new_workspace()
    visitor = secrets.token_hex(8)
    while PREFIX + visitor in accounts:
        visitor = secrets.token_hex(8)
    username = PREFIX + visitor
    # 使用上游的原子用户存储和普通权限。访客没有可登录的密码，也没有管理员模型授权。
    record = save_user(username, NO_PASSWORD, role="user", preset="standard")
    if record["role"] != "user":
        delete_user(username)
        raise HTTPException(503, "研习室暂时无法创建访客工作区")
    # 当前上游的 save_user 与 load_users 存在可选字段差异。签发前先完成该用户首次规范化，
    # 避免下一次权限查询和下一位访客建档同时改写同一份账户文件。
    stored = _accounts(_version(USERS_FILE)).get(username)
    if not stored or not stored.guest or stored.user_id != record["id"] or stored.disabled or stored.role != "user":
        raise HTTPException(503, "研习室暂时无法确认访客身份")
    _creates.append(now)
    return visitor, int(time.time()) + VISITOR_AGE, record["id"]


@router.get(PATH, include_in_schema=False)
def guest_entry():
    _require_guest_service()
    nonce = secrets.token_urlsafe(18)
    return HTMLResponse(
        _entry_html.replace("{{NONCE}}", nonce),
        headers={
            "Cache-Control": "no-store",
            "Content-Security-Policy": (
                "default-src 'none'; "
                f"script-src 'nonce-{nonce}'; style-src 'nonce-{nonce}'; "
                "connect-src 'self'; base-uri 'none'; frame-ancestors https://listen.kaokaofu.top; form-action 'none'"
            ),
            "Referrer-Policy": "no-referrer",
            "X-Content-Type-Options": "nosniff",
            "X-Robots-Tag": "noindex",
        },
    )


@router.post(PATH, include_in_schema=False)
def start_guest(request: Request):
    _require_guest_service()
    if request.headers.get("origin") != ORIGIN or request.headers.get("sec-fetch-site") not in {None, "same-origin"}:
        raise HTTPException(403, "请在研习室页面打开访客工作区")

    response = Response(status_code=204, headers={"Cache-Control": "no-store"})
    # 续期与首次进入分开。旧页签在退出后晚到、长期凭据被撤销或过期，都不能默默建空白空间。
    resume = request.query_params.get("resume") == "1"
    token = decode_token(request.cookies.get(AUTH_COOKIE_NAME, ""))
    try:
        if token and _active_account(token):
            if resume:
                raise HTTPException(409, "研习身份已切换，请从听页重新进入。")
            return response
        with _provision_lock:
            restored = _restore_visitor(request.cookies.get(VISITOR_COOKIE, ""))
            if resume and not restored:
                raise HTTPException(409, "原访客空间已无法续用，请从听页重新进入。")
            visitor, expires, user_id = restored or _new_visitor()
            if token and restored and token.username == PREFIX + visitor and token.user_id == user_id and token.role == "user":
                return response
    except (AccessError, sqlite3.Error, OSError):
        raise HTTPException(503, "研习室暂时无法核验会话，请稍后重试") from None
    remaining = max(1, expires - int(time.time()))
    response.set_cookie(
        AUTH_COOKIE_NAME,
        create_token(PREFIX + visitor, role="user", user_id=user_id),
        max_age=min(TOKEN_EXPIRE_HOURS * 3600, remaining),
        **COOKIE_OPTIONS,
    )
    response.set_cookie(
        VISITOR_COOKIE,
        f"{visitor}.{expires}.{_sign(visitor, expires)}",
        max_age=remaining,
        **COOKIE_OPTIONS,
    )
    return response


def _has_model(payload):
    # 中间件早于上游路由的身份上下文。按已验证的来访者临时设置当前用户，避免误读默认管理员权限。
    from deeptutor.multi_user.context import set_current_user, reset_current_user, user_from_token_payload
    from deeptutor.multi_user.model_access import has_capability_access
    context=set_current_user(user_from_token_payload(payload))
    try:
        return has_capability_access("llm")
    finally:
        reset_current_user(context)


def _session(token: str, cookie: str, expected: str | None = None, admin_only: bool = False,
             require_model: bool = False):
    # 登录仍由上游校验。此处补查已签发凭据的归属和当前权限，防止退出、停用或改权后沿用旧身份。
    payload = decode_token(token) if token else None
    # 旧页签以打开笔记时的 user_id 作为写入前提。请求头只能拒绝操作，绝不用于选择工作区。
    if expected is not None and (not expected or not payload or expected != payload.user_id):
        raise HTTPException(409, "研习室身份已变化，请刷新页面核对当前账户后重试。")
    if not payload:
        return None  # 上游仍会按路由要求拒绝无效令牌，不影响公开的登录页和认证状态。
    if admin_only and payload.role != "admin":
        raise HTTPException(403, "只有管理员可以更改共享配置或测试站点模型。")
    if _active_account(payload):
        return None
    restored = _restore_visitor(cookie)
    if restored:
        visitor, _, user_id = restored
        if payload.username == PREFIX + visitor and payload.user_id == user_id and payload.role == "user":
            if require_model and not _has_model(payload):
                raise HTTPException(403, "当前访客没有模型使用权。你仍可整理笔记和练习记录。")
            return restored
    raise HTTPException(401, "会话已失效，请重新打开研习室")


def _token(connection: HTTPConnection) -> str:
    # 与上游 HTTP 和 WebSocket 的令牌优先级保持一致。
    if connection.scope["type"] == "websocket":
        explicit = connection.query_params.get("token")
    else:
        parts = connection.headers.get("authorization", "").split(None, 1)
        explicit = parts[1].strip() if len(parts) == 2 and parts[0].lower() == "bearer" else None
    return explicit or connection.cookies.get(AUTH_COOKIE_NAME, "")


def _save_guest_note(payload: dict):
    # 和原接口共用结构校验、当前工作区和笔记锁。访客无模型授权，每次保存都只在本机做摘录。
    from deeptutor.api.routers.notebook import AddRecordRequest, clean_thinking_tags, notebook_manager

    try:
        note = AddRecordRequest.model_validate(payload)
        targets = list(dict.fromkeys(note.notebook_ids))
        if not targets:
            raise HTTPException(422, "请选择笔记本。")
        # 上游为每个目标保存独立副本，不能让一次上传无限放大磁盘占用。
        if len(targets) > 64 or len(note.model_dump_json().encode()) * len(targets) > 8 * limits.MIB:
            raise HTTPException(413, "一次最多保存到 64 本笔记，合计不能超过 8 MiB。请缩短正文或减少目标。")
        # 在写入前验证 JSON 数值和字符，避免磁盘已写入后才在返回响应时报错。
        json.dumps(note.metadata, ensure_ascii=False, allow_nan=False).encode()
        summary = clean_thinking_tags(note.summary).strip()
        if not summary:
            for field in (note.output, note.user_query, note.title):
                plain = " ".join(clean_thinking_tags(field).split())
                if plain:
                    summary = "摘录 · " + plain[:160] + ("…" if len(plain)>160 else "")
                    break
        if not summary:
            raise HTTPException(422, "请先填写笔记内容。")
    except (ValueError, RecursionError):
        raise HTTPException(422, "笔记格式有误，请检查内容。") from None
    try:
        available = {row["id"] for row in notebook_manager.list_notebooks() if not row.get("unreadable")}
        if any(target not in available for target in targets):
            raise HTTPException(409, "目标笔记本不可用，请刷新列表后重新选择。")
        result = notebook_manager.add_record(
            notebook_ids=targets, record_type=note.record_type, title=note.title, summary=summary,
            user_query=note.user_query, output=note.output, metadata=note.metadata, kb_name=note.kb_name,
        )
    except (OSError, AccessError, ValueError):
        raise HTTPException(503, "笔记写入遇到问题，请刷新后核对保存结果。") from None
    if not result["added_to_notebooks"]:
        raise HTTPException(409, "目标笔记本不可用，请刷新列表后重新选择。")
    return {"success": True, "summary": result["record"]["summary"], **result}


@router.post(GUEST_SAVE, include_in_schema=False, dependencies=[Depends(require_learning_surface)])
async def guest_save(request: Request, payload: dict):
    # 只有已核验的访客请求才能由中间件转入此路由，外部请求头无法设置 ASGI 标记。
    source = request.scope.get("tingye_guest_note")
    if source not in {NOTE_ADD, NOTE_STREAM}:
        raise HTTPException(404)
    result = await run_in_threadpool(_save_guest_note, payload)
    if source == NOTE_ADD:
        return result
    events = [{"type": "summary_chunk", "content": result["summary"]}, {"type": "result", **result}]
    return StreamingResponse(
        (f"data: {json.dumps(event, ensure_ascii=False)}\n\n" for event in events),
        media_type="text/event-stream", headers={"X-Accel-Buffering": "no"},
    )


def _check_binding(method: str, path: str):
    # 访客可以在当前浏览器登录已有正式账号、取消授权或解绑，不能创建超出访客期限的新凭证。
    if path in GUEST_LINK:
        raise HTTPException(403, {
            "code":"guest_oauth_disabled",
            "message":"访客工作区不绑定个人订阅。请在听页交卷后使用自己的密钥讲题。"
        })
    if path in GUEST_CREDENTIAL or (
        method in {"PUT","POST"} and GUEST_MCP_WRITE.fullmatch(path)
    ) or (method in {"POST","GET"} and GUEST_PARTNER_LINK.fullmatch(path)):
        raise HTTPException(403, "访客工作区不能设置密码、配对设备或绑定外部服务。请使用正式账号。")
    if method=="POST" and AUTO_PROCESS.fullmatch(path):
        raise HTTPException(403, "导入阅读材料时可能产生转录费用，请使用正式账号。已有资料仍可阅读、批注和下载。")
    external=GUEST_EXTERNAL.get(method)
    if (external and external.fullmatch(path)) or (
        path.startswith("/api/plugins/") and (method not in {"HEAD","GET"} or not PLUGIN_READ.fullmatch(path))
    ):
        raise HTTPException(403, "访客不能安装或运行外部工具，也不能调用站点的付费服务。请使用正式账号。")


async def _checked_preferences(scope, receive, schedule=False):
    # 只有伙伴资料和同步计划需要区分同一 JSON 路径上的开通与停用，不记录或改写正文。
    try:
        request = Request(scope,receive)
        payload = await request.json()
    except (ValueError,RecursionError,ClientDisconnect):
        raise HTTPException(400, "设置格式有误，请刷新后重试。") from None
    if schedule:
        if not isinstance(payload,dict) or payload.get("auto_sync_enabled") is not False:
            raise HTTPException(403, "访客可以关闭已有的同步计划。开启自动同步需要正式账号。")
    elif isinstance(payload,dict):
        if payload.get("channels"):
            raise HTTPException(403, "访客可以使用站内伙伴，不能绑定外部消息通道。")
        # 上游创建时缺省 start=True，mcp_tools=null 则表示开放所有工具。只放行明确停用工具的本地草稿。
        if payload.get("mcp_tools",[])!=[] or payload.get("enabled_tools") or payload.get("builtin_tools"):
            raise HTTPException(403, "访客不能为伙伴启用外部工具。")
        if scope["method"]=="POST" and payload.get("start") is not False:
            raise HTTPException(403, "访客可以保存未启动的伙伴草稿。启动伙伴需要正式账号。")
    raw = await request.body()

    async def replay():
        nonlocal raw
        if raw is None:
            return await receive()
        body,raw = raw,None
        return {"type":"http.request","body":body,"more_body":False}
    return replay


async def _protected_socket(app, scope, receive, send, cookie, token, identity, lease):
    # WebSocket 会跨过 Cookie 失效时刻。退出后，不再向已打开的另一张页签继续推送资料。
    closed = False

    model_socket=bool(GUEST_GENERATION["WEBSOCKET"].fullmatch(scope["path"].rstrip("/")))

    async def valid(check_model=False):
        nonlocal closed
        if closed:
            return False
        if identity is None:
            return True  # 正式账号的身份由上游维护，只对大消息做磁盘余量检查。
        code=4001
        try:
            if await run_in_threadpool(_session, token, cookie, require_model=check_model) == identity:
                return True
        except HTTPException as error:
            if error.status_code==403:
                code=4003
        except (AccessError, OSError, sqlite3.Error):
            pass
        if not closed:
            closed = True
            await send({"type":"websocket.close", "code":code})
        return False

    async def read():
        nonlocal closed
        while True:
            # 当应用索取下一帧时上一帧已交付。不要让空闲的长连接一直占用预留容量。
            lease.release()
            message = await receive()
            if message["type"] != "websocket.receive":
                return message
            # 长连接上授权可以撤销。每次新指令重新判断，输出每个片段时只查身份，不反复读模型目录。
            if not await valid(check_model=model_socket):
                return {"type":"websocket.disconnect","code":4001}
            text = message.get("text") or ""
            binary = message.get("bytes")
            # 仅按上行消息的长度计费，不解析对话。ASCII 字符串无需再复制一份大附件。
            if binary is None and len(text)*4 < limits.SMALL_MESSAGE:
                return message
            size = len(binary) if binary is not None else len(text) if text.isascii() else len(text.encode())
            if binary is None and size < limits.SMALL_MESSAGE:
                return message
            try:
                if identity:
                    limits.check_size(size)
                    _count_write(identity[2])
                await limits.reserve(identity[2] if identity else None,size,lease)
                return message
            except HTTPException as exc:
                if scope["path"].rstrip("/") == "/ws":
                    # 沿用聊天协议的拒绝事件。保留原会话，避免前端断线重连后反复提交。
                    await send({"type":"websocket.send","text":json.dumps({
                        "type":"protocol_error","protocol_version":"2.0","error_code":"start_turn_rejected",
                        "message":exc.detail,"retryable":False,"session_id":"","turn_id":""
                    },ensure_ascii=False)})
                    continue
                closed = True
                code = 1009 if exc.status_code == 413 else 1013
                await send({"type":"websocket.close","code":code,"reason":exc.detail})
                return {"type":"websocket.disconnect","code":code}

    async def write(message):
        if not closed and (message["type"] == "websocket.close" or await valid()):
            await send(message)

    await app(scope, read, write)


class GuestBoundary:
    """纯 ASGI 中间件，不读取学习正文，不缓冲文件、生成过程或模型流。"""

    def __init__(self, app):
        self.app = app

    async def __call__(self, scope, receive, send):
        if scope["type"] not in {"http", "websocket"}:
            return await self.app(scope, receive, send)
        lease = limits.DiskLease()
        try:
            return await self._serve(scope,receive,send,lease)
        finally:
            # 处理失败、连接中断、任务取消也要退还尚未落盘的临时预留，持久化流量账本不回退。
            lease.release()

    async def _serve(self, scope, receive, send, lease):
        socket = scope["type"] == "websocket"
        connection = HTTPConnection(scope)
        path = scope["path"].rstrip("/")
        cookie = connection.cookies.get(VISITOR_COOKIE,"")
        token = _token(connection)
        expected = None
        if not socket and (path == NOTES or path.startswith(NOTES + "/")):
            values = connection.headers.getlist("x-tingye-principal")
            if values:
                expected = values[0] if len(values) == 1 else ""
        method = "WEBSOCKET" if socket else scope["method"]
        write = method not in {"GET","HEAD","OPTIONS"}
        clear_visitor = write and (path == LOGOUT or path in LOGIN)
        identity = None
        try:
            # 首位管理员由本地部署流程预置。公开访客服务不提供引导注册，即使身份文件暂时不可读。
            if path == "/api/auth/register" and write:
                raise HTTPException(403, "请由站点管理员开通账户")
            if write and (cookie or token or clear_visitor):
                if connection.headers.get("origin") not in {None, ORIGIN} or connection.headers.get("sec-fetch-site") == "cross-site":
                    raise HTTPException(403, "请从研习室发起操作")
            if path == LOGOUT and write and cookie:
                await run_in_threadpool(_close_visitor,cookie)
            elif (token or expected is not None) and not clear_visitor and path != PATH:
                admin_only = (method=="PUT" and path in ADMIN_CONFIG) or (
                    method=="POST" and path == PIPELINE+"graphrag/model-compatibility"
                )
                rule=GUEST_GENERATION.get(method)
                require_model=bool(rule and rule.fullmatch(path))
                identity = await run_in_threadpool(_session,token,cookie,expected,admin_only,require_model)
                if identity and not socket and method != "OPTIONS":
                    _check_binding(method,path)
                revoke = path in GUEST_UNLINK or (method=="DELETE" and GUEST_DEVICE_REVOKE.fullmatch(path))
                if write and not socket and not revoke:
                    if identity:
                        _count_write(identity[2])
                    receive = limits.metered_receive(receive,connection.headers,identity[2] if identity else None,lease)
                if identity and write and not socket and not revoke:
                    schedule=method=="PUT" and bool(SOURCE_SCHEDULE.fullmatch(path))
                    if schedule or (method=="POST" and path == PARTNERS) or (
                        method=="PATCH" and re.fullmatch(r"/api/partners/[^/]+",path)
                    ):
                        receive = await _checked_preferences(scope,receive,schedule)
                    if method == "POST" and path in {NOTE_ADD, NOTE_STREAM}:
                        scope = {**scope, "path": GUEST_SAVE, "raw_path": GUEST_SAVE.encode(),
                                 "tingye_guest_note": path}
        except (HTTPException, AccessError, sqlite3.Error, OSError) as error:
            if socket:
                denied=isinstance(error,HTTPException) and error.status_code==403
                return await send({"type":"websocket.close", "code":4003 if denied else 4001})
            if isinstance(error, HTTPException):
                status, detail, headers = error.status_code, error.detail, error.headers
            else:
                status, detail, headers = 503, "研习室暂时无法核验会话，请稍后重试", None
            if status == 401 and path == STATUS:
                response = JSONResponse({"enabled":True,"authenticated":False,"is_admin":False})
            else:
                response = JSONResponse({"detail":detail}, status_code=status, headers=headers)
            response.headers["Cache-Control"] = "private, no-store"
            if status == 401 and token == connection.cookies.get(AUTH_COOKIE_NAME):
                response.delete_cookie(AUTH_COOKIE_NAME, **COOKIE_OPTIONS)
            return await response(scope, receive, send)

        if socket:
            return await _protected_socket(self.app,scope,receive,send,cookie,token,identity,lease)

        login_blocked = False
        async def private_response(message):
            nonlocal login_blocked
            if login_blocked:
                return
            if message["type"] == "http.response.start":
                headers = MutableHeaders(scope=message)
                if token or path.startswith("/api/auth/"):
                    headers["cache-control"] = "private, no-store"
                if identity:
                    headers["x-tingye-guest"] = "1"
                if clear_visitor and cookie and 200 <= message["status"] < 300:
                    if path in LOGIN:
                        # 成功切换到正式账号前撤销原访客，另一张页签的旧连接也一并失效。
                        # 账号或密码不正确时不走本分支，保留原访客的学习资料与会话。
                        try:
                            await run_in_threadpool(_close_visitor,cookie)
                        except (AccessError,OSError,sqlite3.Error):
                            login_blocked = True
                            blocked = JSONResponse(
                                {"detail":"暂时无法关闭原访客会话，请稍后重新登录。"},
                                status_code=503,headers={"Cache-Control":"private, no-store"},
                            )
                            return await blocked(scope,receive,send)
                    deleted = Response()
                    deleted.delete_cookie(VISITOR_COOKIE, **COOKIE_OPTIONS)
                    headers.append("set-cookie", deleted.headers["set-cookie"])
            await send(message)

        await self.app(scope, receive, private_response)


def install_guest(app):
    # 未启用鉴权时上游单机版默认以管理员工作区运行。公开部署必须直接拒绝启动。
    _require_guest_service()
    app.include_router(router)
    app.add_middleware(GuestBoundary)
