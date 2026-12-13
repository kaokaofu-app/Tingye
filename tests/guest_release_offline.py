"""在专用空目录验证可信的本机研习室发布包。只监听回环地址，不依赖 systemd。"""
from __future__ import annotations

import argparse
from contextlib import closing, contextmanager
from http.client import HTTPConnection
from http.cookies import SimpleCookie
import json
import logging
import os
from pathlib import Path
import runpy
import shutil
import socket
import subprocess
import sys
from tempfile import TemporaryDirectory
from threading import Thread
import time
from unittest.mock import patch

sys.path.insert(0,str(Path(__file__).resolve().parent))
import guest_access_offline as fixture
from test_guest_release import DEPLOY, installer


def verify(value,reason):
    if not value:
        raise RuntimeError(reason)


def prepare(base: Path,adapter: Path,deps: Path | None):
    runtime=base/"runtime"
    runtime.mkdir()
    fixture.configure_environment(runtime,deps)
    for name in ("main","agents"):
        (runtime/"data/user/settings"/(name+".yaml")).write_text("{}",encoding="utf8")
    os.environ.update(CORS_ORIGINS="https://"+installer.ORIGIN,DISABLE_TELEMETRY="1",
                      DEEPTUTOR_SANDBOX_ALLOW_SUBPROCESS="false")
    # 不把当前源码的适配器当作回退。网站自带的三份 Python 文件必须全部来自制品。
    sys.path.remove(str(DEPLOY))
    sys.path.insert(0,str(adapter))
    from fastapi import FastAPI
    from fastapi.testclient import TestClient
    from deeptutor.api.routers import auth
    from deeptutor.multi_user.identity import USERS_FILE
    verify(USERS_FILE.is_relative_to(runtime),"临时身份库路径异常")
    bootstrap=FastAPI()
    bootstrap.include_router(auth.router,prefix="/api/auth")
    provision=runpy.run_path(str(DEPLOY/"provision-owner.py"))["provision"]
    # 与首次安装的顺序一致。管理员已建立后才能启用关闭公共注册的访客适配器。
    with TestClient(bootstrap,base_url="http://127.0.0.1:18782/api/auth") as client:
        provision(base,client)
    installer.check_workspace(base)
    import guest_access,guest_policy,guest_limits
    verify(guest_policy.CLOSED.is_relative_to(runtime),"临时访客库路径异常")
    for module in (guest_access,guest_policy,guest_limits):
        verify(Path(module.__file__).resolve().is_relative_to(adapter),"未能加载包内的访客适配器")
    return guest_access.app


@contextmanager
def api_server(app):
    import uvicorn
    config=uvicorn.Config(app,host="127.0.0.1",port=0,lifespan="off",access_log=False,
                          log_level="error",proxy_headers=False,ws_max_size=41943040)
    server=uvicorn.Server(config)
    worker=Thread(target=server.run,daemon=True)
    worker.start()
    try:
        for _ in range(150):
            if server.started:
                yield server.servers[0].sockets[0].getsockname()[1]
                return
            verify(worker.is_alive(),"本地研习室 API 提前终止")
            time.sleep(.1)
        raise RuntimeError("本地 API 启动超时")
    finally:
        server.should_exit=True
        worker.join(10)


@contextmanager
def web_server(node,base,work,modules,api):
    with closing(socket.socket()) as server:
        server.bind(("127.0.0.1",0))
        port=server.getsockname()[1]
    # 临时服务只需要从 Web 代理到本机 API。用可信的本机构建验证，不运行来源未知的脚本。
    guard=base/"offline.cjs"
    guard.write_text("""const net = require('node:net');
const connect = net.Socket.prototype.connect;
net.Socket.prototype.connect = function (...args) {
  const first = Array.isArray(args[0]) ? args[0][0] : args[0];
  const host = typeof first === 'object' ? first.host : args[1];
  if (!['127.0.0.1','localhost','::1'].includes(host)) throw new Error('offline');
  return connect.apply(this,args);
};
""",encoding="utf8")
    env=dict(os.environ,NODE_PATH=str(modules),NEXT_TELEMETRY_DISABLED="1",TINGYE_GUEST_ENABLED="true",
             DEEPTUTOR_AUTH_ENABLED="true",DEEPTUTOR_API_BASE_URL=f"http://127.0.0.1:{api}",
             HOSTNAME="127.0.0.1",PORT=str(port),NODE_ENV="production")
    # 所有内部日志随临时目录销毁。嵌入的临时令牌和身份不可进入测试报告。
    with (base/"next.log").open("wb") as log:
        proc=subprocess.Popen([node,"--require",str(guard),str(work/"server.js")],cwd=work,
                              env=env,stdout=log,stderr=subprocess.STDOUT)
        try:
            for _ in range(120):
                verify(proc.poll() is None,"本地研习室 Web 提前终止")
                try:
                    with socket.create_connection(("127.0.0.1",port),timeout=.25):
                        break
                except PermissionError:
                    raise
                except OSError:
                    time.sleep(.1)
            else:
                raise RuntimeError("本地 Web 启动超时")
            yield port
        finally:
            if proc.poll() is None:
                proc.terminate()
                try:
                    proc.wait(15)
                except subprocess.TimeoutExpired:
                    proc.kill()
                    proc.wait(5)


def fetch(port,method,path,cookie="",*,payload=None,principal=None):
    with closing(HTTPConnection("127.0.0.1",port,timeout=10)) as client:
        headers={"Host":installer.ORIGIN,"X-Forwarded-Proto":"https","Origin":"https://"+installer.ORIGIN,
                 "Sec-Fetch-Site":"same-origin"}
        if cookie:
            headers["Cookie"]=cookie
        if principal:
            headers["X-Tingye-Principal"]=principal
        data=None
        if payload is not None:
            headers["Content-Type"]="application/json"
            data=json.dumps(payload,ensure_ascii=False).encode()
        client.request(method,path,body=data,headers=headers)
        response=client.getresponse()
        body=response.read()
        cookies=SimpleCookie()
        for name,value in response.getheaders():
            if name.lower()=="set-cookie":
                cookies.load(value)
        verify(all(c["secure"] and c["httponly"] for c in cookies.values()),"访客 Cookie 缺少保护属性")
        return response.status,"; ".join(k+"="+v.value for k,v in cookies.items()),body


def verify_service(api,web):
    request=installer.request
    with patch.object(installer,"request",side_effect=lambda p,path: request({18781:web,18782:api}[p],path)):
        verify(installer.check(18782,True),"API 健康检查失败")
        verify(installer.check(18781,True),"Web 健康检查失败")
    visitors=[]
    for _ in range(2):
        status,cookie,_=fetch(web,"POST","/api/auth/guest-access")
        verify(status==204 and len(cookie.split("; "))==2,"访客入口未建立独立会话")
        status,_,body=fetch(web,"GET","/api/auth/status",cookie)
        data=json.loads(body)
        verify(status==200 and data.get("authenticated") and not data.get("is_admin") and data.get("user_id"),
               "访客身份或权限异常")
        visitors.append((cookie,data["user_id"]))
    verify(visitors[0][1]!=visitors[1][1],"独立浏览器收到同一身份")
    first,second=visitors
    # 区分访客短令牌过期、账号切换和首次进入。空的凭据不得自动注册新身份。
    resume="/api/auth/guest-access?resume=1"
    status,headers,_=fetch(web,"POST",resume)
    verify(status==409 and not headers,"无凭据的续期申请不应创建新账号")
    long_cookie=next(item for item in first[0].split("; ") if item.startswith("__Host-tingye_visitor="))
    status,renewed,_=fetch(web,"POST",resume,long_cookie)
    verify(status==204 and renewed,"长凭据续期失败")
    status,_,body=fetch(web,"GET","/api/auth/status",renewed)
    verify(status==200 and json.loads(body).get("user_id")==first[1],"短令牌续期更改了访客工作区")
    notes="/api/notebooks"
    status,_,body=fetch(web,"POST",notes,first[0],payload={"name":"本机验收"},principal=first[1])
    verify(status==200,"创建临时笔记本失败")
    notebook_id=json.loads(body)["notebook"]["id"]
    status,_,_=fetch(web,"GET",notes+"/"+notebook_id,second[0])
    verify(status==404,"临时访客间的笔记本访问未隔离")
    status,_,_=fetch(web,"GET",notes,second[0],principal=first[1])
    verify(status==409,"代理未保留笔记身份核对请求头")
    record={"notebook_ids":[notebook_id],"record_type":"question","title":"错因复盘",
            "summary":"听清了原词，遗漏了否定词。","output":"离线笔记。","user_query":"核对原文。","metadata":{}}
    from deeptutor.api.routers import notebook
    with patch.object(notebook,"NotebookSummarizeAgent",side_effect=AssertionError) as agent:
        status,_,body=fetch(web,"POST",notes+"/actions/add-record",first[0],payload=record,principal=first[1])
        agent.assert_not_called()
    verify(status==200,"保存临时笔记失败")
    result=json.loads(body)
    verify(result.get("success") and result["record"]["id"] and result["added_to_notebooks"]==[notebook_id],
           "制品未确认真实写入笔记")
    event={"title":"Paper B","start":"2026-10-17T01:00:00Z","end":"2026-10-17T02:00:00Z"}
    for path,payload in (("/api/calendar/events",event),("/api/task-board/cards",{"title":"Paper B"})):
        verify(fetch(web,"POST",path,first[0],payload=payload)[0]==201,"日历或看板保存失败")
    for path in ("/api/calendar/export.ics","/api/task-board"):
        for index,(cookie,_) in enumerate(visitors):
            status,_,body=fetch(web,"GET",path,cookie)
            verify(status==200 and (b"Paper B" in body)==(index==0),"日历或任务卡未按访客隔离")
    status,_,_=fetch(web,"POST","/api/auth/logout",visitors[0][0])
    verify(200<=status<300,"访客退出失败")
    verify(fetch(web,"POST",resume,long_cookie)[0]==409,"已退出的会话被错误续用")
    verify(fetch(web,"GET","/login?next=%2Fchat")[0]==200,"退出后旧页签触发了重新开户引导")
    for n,(cookie,identity) in enumerate(visitors):
        status,_,body=fetch(web,"GET","/api/auth/status",cookie)
        data=json.loads(body)
        verify(status==200 and (data.get("authenticated") is False if not n else data.get("user_id")==identity),
               "退出一名访客时，原会话没有撤销或另一名访客受到影响")


def main():
    parser=argparse.ArgumentParser(description=__doc__)
    parser.add_argument("archive",type=Path)
    parser.add_argument("sha256",help="请使用可信构建机记录的独立摘要")
    parser.add_argument("--deps",type=Path,help="可选的独立 Python 依赖目录")
    parser.add_argument("--modules",type=Path,default=fixture.SITE/"upstream/study-room/web/node_modules")
    parser.add_argument("--check-current",action="store_true",help="同时核对包中的适配器是否与本地受信任源码相同")
    args=parser.parse_args()
    node=shutil.which("node")
    verify(node,"找不到 Node.js")
    original=Path.cwd()
    modules=args.modules.resolve(strict=True)
    with TemporaryDirectory(prefix="ty-guest-release-",dir=original) as temp:
        base=Path(temp).resolve()
        work=base/"release"
        try:
            installer.unpack(args.archive.resolve(strict=True),args.sha256,work,modules)
            count=sum(1 for f in work.rglob("*") if f.is_file())
            if args.check_current:
                for name in ("guest_access.py","guest_policy.py","guest_limits.py","guest-entry.html"):
                    verify((work/"adapter"/name).read_bytes()==(fixture.SITE/"deploy/study-room"/name).read_bytes(),
                           "制品与当前受信任适配器不一致 "+name)
            app=prepare(base,work/"adapter",args.deps.resolve(strict=True) if args.deps else None)
            with api_server(app) as api,web_server(node,base,work,modules,api) as web:
                verify_service(api,web)
        finally:
            logging.shutdown()
            os.chdir(original)
    print(f"{count} 个制品文件通过校验，管理员初始化、服务健康、笔记、日历、看板、双访客隔离和退出撤销均通过。")


if __name__=="__main__":
    main()
