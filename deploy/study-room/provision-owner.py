"""在回环接口预置首位管理员。凭据只写入部署账号的私有目录。"""
from http.cookies import SimpleCookie
import json
import os
from pathlib import Path
import secrets
import stat
import httpx


def provision(base: Path, client: httpx.Client):
    credential = base / "owner-login.json"
    if client.get("/status").raise_for_status().json().get("enabled") is not True:
        raise ValueError("未开启登录保护，不能预置管理员。")
    fresh = client.get("/is_first_user").raise_for_status().json().get("is_first_user") is True
    if not os.path.lexists(credential):
        # 恢复过的工作区已有身份库，此时不能生成第二份无效的登录资料，更不能覆盖原账户。
        if not fresh:
            raise ValueError("已存在账户，请沿用原管理员登录方式，无需重新初始化。")
        data = {"username": "tingye-admin", "password": secrets.token_urlsafe(30)}
        with os.fdopen(os.open(credential, os.O_WRONLY | os.O_CREAT | os.O_EXCL, 0o600), "w") as handle:
            json.dump(data, handle)
            handle.flush()
            os.fsync(handle.fileno())
    else:
        meta = credential.lstat()
        if (not stat.S_ISREG(meta.st_mode) or meta.st_nlink!=1 or
                (os.name=="posix" and (meta.st_uid!=os.getuid() or meta.st_mode & 0o077))):
            raise ValueError("请检查管理员凭据文件的归属与访问权限。")
        data = json.loads(credential.read_text(encoding="utf8"))
    if fresh:
        client.post("/register", json=data).raise_for_status()
    result = client.post("/login", json=data).raise_for_status()
    cookies=SimpleCookie()
    for header in result.headers.get_list("set-cookie"):
        cookies.load(header)
    # 两个保护属性必须都出现在上游 1.7.5 的登录令牌上，其他 Cookie 不能代替。
    cookie=cookies.get("dt_token")
    body=result.json()
    if not (body.get("is_admin") is True and body.get("username")==data["username"] and
            cookie and cookie.value and cookie["secure"] and cookie["httponly"]):
        raise ValueError("管理员或会话保护未通过核验。")


if __name__=="__main__":
    with httpx.Client(base_url="http://127.0.0.1:18782/api/auth", trust_env=False) as api:
        provision(Path.home()/"tingye-study",api)
    print("管理员登录已核对，凭据位于 ~/tingye-study/owner-login.json (0600)。")
