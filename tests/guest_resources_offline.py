"""使用临时访客检验上游实际的会话、搜索、附件、笔记、文件和资料库。全程不调用模型。"""
from pathlib import Path
from tempfile import TemporaryDirectory
from types import SimpleNamespace
from concurrent.futures import ThreadPoolExecutor
from contextlib import closing
import argparse
import importlib
import asyncio
import json
import os
import secrets
import sqlite3
import sys
import unittest
from unittest.mock import AsyncMock, patch

sys.path.insert(0,str(Path(__file__).resolve().parent))
import guest_access_offline as fixture


def configure(root, deps):
    fixture.configure(root,deps)
    for name in ("main","agents"):
        (root/"data/user/settings"/(name+".yaml")).write_text("{}",encoding="utf-8")
    from fastapi import Depends, Request, WebSocket
    from deeptutor.modules.catalog import manifests
    from deeptutor.multi_user.context import get_current_user
    from deeptutor.multi_user.knowledge_access import current_kb_manager, resolve_for_rag
    from deeptutor.multi_user.model_access import has_capability_access, redacted_model_access
    from deeptutor.multi_user.tool_access import allowed_mcp_tools, allowed_cli_apps, allowed_optional_tools, exec_override
    from deeptutor.services.session import get_session_store
    from deeptutor.services.storage.attachment_store import get_attachment_store
    from deeptutor.services.workspace import get_content_workspace_service

    required = {"sessions", "notebook", "knowledge", "attachments", "workspace_files", "file_library","settings",
                "video_learning","marginnote4","space_mcp","partners","calendar","task_board","practice",
                "question_notebook","memory","capabilities_settings","subagents"}
    for spec in manifests().values():
        for entry in spec["routes"]:
            name, handler = entry["reference"].split(":")
            short = name.split(".")[-1]
            if short not in required or handler != "router":
                continue
            # 按当前版本模块清单挂载真实路由，沿用上游的身份与空间权限入口。
            guard = {"public":None, "learning":fixture.auth.require_learning_surface, "admin":fixture.auth.require_admin,
                     "authenticated":fixture.auth.require_auth}[entry["auth"]]
            fixture.app.include_router(getattr(importlib.import_module(name),handler),
                                       **entry["options"],dependencies=[Depends(guard)] if guard else [])
            required.remove(short)
    if required:
        raise RuntimeError("缺少应当挂载的模块")

    @fixture.app.post("/test-upload",dependencies=[Depends(fixture.auth.require_auth)])
    async def upload(request: Request):
        return {"length":len(await request.body())}

    @fixture.app.websocket("/ws")
    async def chat_socket(socket: WebSocket):
        # 直接复用上游握手，只回传消息长度，不要把测试流量交给推理入口。
        from deeptutor.multi_user.context import reset_current_user
        token = await fixture.auth.ws_require_auth(socket)
        if token is fixture.auth.ws_auth_failed:
            return
        try:
            await socket.accept()
            while True:
                text=await socket.receive_text()
                await socket.send_json({"length":len(text)})
        except fixture.WSDisconnect:
            pass
        finally:
            reset_current_user(token)

    @fixture.app.post("/test-fixture",dependencies=[Depends(fixture.auth.require_auth)])
    async def seed(title: str):
        # 只准备测试数据。两人使用相同 session_id、附件名与附件 ID，检验实际存储层的归属。
        user = get_current_user()
        store, attachments = get_session_store(),get_attachment_store()
        workspace = get_content_workspace_service().current_binding()
        for path in (store.db_path,attachments.root,workspace.root,user.scope.root):
            if not path.is_relative_to(root):
                raise RuntimeError("临时用户资料没有进入隔离目录")
        session = await store.create_session(title=title,session_id="shared-test-id")
        upload = await attachments.put(session_id=session["id"],attachment_id="testfile",
                                       filename="review.txt",data=title.encode())
        # 注册空的本机目录，仅验证知识库可见性和检索解析，完全不生成向量。
        vault = user.scope.root/"test-vault"
        vault.mkdir()
        current_kb_manager().register_connected_entry(title, {"type":"obsidian","vault_path":str(vault)})
        kb = resolve_for_rag(title)
        return {"upload":upload,"owner":user.id,
                "paths":[str(p.relative_to(root)) for p in (store.db_path,attachments.root,workspace.root,kb.base_dir)],
                "llm":has_capability_access("llm"),"options":len(redacted_model_access()["llm"]),
                "mcp":sorted(allowed_mcp_tools()),"cli":sorted(allowed_cli_apps()),
                "optional":allowed_optional_tools(),"exec":exec_override()}


class ResourceTest(unittest.TestCase):
    def visitor(self):
        c = self.enterContext(fixture.client())
        owner = fixture.GuestTest().obtain(c)
        self.assertTrue(owner)
        return c,owner

    def member(self):
        from deeptutor.services.auth import hash_password
        identity={"username":"member-"+secrets.token_hex(4),"password":secrets.token_urlsafe(20)}
        fixture.policy.save_user(identity["username"],hash_password(identity["password"]),role="user",preset="standard")
        c=self.enterContext(fixture.client())
        c.post("/api/auth/login",json=identity).raise_for_status()
        return c

    def boundary(self,source):
        # 外部工具与模型操作只进入权限层。即使检查失效，下游也只是返回 204 的进程内哨兵。
        from starlette.responses import Response
        async def sink(scope,receive,send):
            if scope["type"]=="websocket":
                await send({"type":"websocket.accept"})
                if scope["path"]=="/ws/partners/limited":
                    await receive()  # websocket.connect
                    if (await receive())["type"]=="websocket.disconnect":
                        return
                await send({"type":"websocket.close","code":1000})
            else:
                await Response(status_code=204)(scope,receive,send)
        client=fixture.TestClient(fixture.policy.GuestBoundary(sink),base_url=fixture.policy.ORIGIN,
                                  cookies=source.cookies,headers={"origin":fixture.policy.ORIGIN})
        self.addCleanup(client.close)
        return client

    def test_local_calendar_board_and_question_bank_are_independent(self):
        first,_=self.visitor()
        second,_=self.visitor()
        event={"title":"Review A","start":"2026-10-17T01:00:00Z","end":"2026-10-17T02:00:00Z"}
        self.assertEqual(first.post("/api/calendar/events",json=event).status_code,201)
        self.assertEqual(first.post("/api/task-board/cards",json={"title":"Review A"}).status_code,201)
        self.assertEqual(first.post("/api/question-notebook/categories",json={"name":"Review A"}).status_code,201)
        for path in ("/api/calendar/export.ics","/api/task-board","/api/question-notebook/categories"):
            result=first.get(path)
            other=second.get(path)
            self.assertEqual(result.status_code,200,path)
            self.assertEqual(other.status_code,200,path)
            self.assertIn("Review A",result.text,path)
            self.assertNotIn("Review A",other.text,path)
        for path in ("/api/question-notebook/practice/queue","/api/question-notebook/practice/summary",
                     "/api/subagents/connections","/api/notebooks"):
            self.assertEqual(first.get(path).status_code,200,path)

    def test_only_administrator_can_save_deployment_yaml(self):
        from deeptutor.services.config import capabilities_settings
        from deeptutor.services.memory import settings
        guest,_=self.visitor()
        account=self.member()
        admin=self.enterContext(fixture.client())
        admin.post("/api/auth/login",json={"username":"test-owner","password":fixture.owner_password}).raise_for_status()
        with patch.object(capabilities_settings,"save_capabilities_settings",return_value={}) as caps,\
             patch.object(settings,"save_memory_settings") as memory:
            for path,store in (("/api/capabilities/settings",caps),("/api/memory/settings",memory)):
                for role in (guest,account):
                    self.assertEqual(role.get(path).status_code,200)
                    self.assertEqual(role.put(path,json={}).status_code,403)
                store.assert_not_called()
                self.assertEqual(admin.put(path,json={}).status_code,200)
                store.assert_called_once()

    def test_guest_external_services_require_formal_identity(self):
        visitor=self.boundary(self.visitor()[0])
        member=self.boundary(self.member())
        paths={
            "GET":["/api/subagents/detect","/api/skills/hub/catalog","/api/skills/hub/detail",
                   "/api/plugins/sample/run"],
            "POST":["/api/subagents/connections","/api/subagents/connections/sample/message",
                    "/api/skills/install","/api/system/test/llm","/api/system/test/embeddings","/api/system/test/search",
                    "/api/voice/tts","/api/voice/stt","/api/reading/materials/doc/read-aloud",
                    "/api/reading/materials","/api/reading/library/import-urls","/api/reading/materials/doc/retry",
                    "/api/settings/providers/openai-codex/models/refresh","/api/plugins/sample/run",
                    "/api/visualizers/import","/api/visualizers/sample/enable","/api/visualizers/bundled/sample/install",
                    "/api/knowledge-bases","/api/knowledge-bases/connect-folder",
                    "/api/knowledge-bases/sample/upload","/api/knowledge-bases/sample/reindex",
                    "/api/knowledge-bases/sample/retry","/api/knowledge-bases/sample/sync-folder/local",
                    "/api/knowledge-bases/sample/github-source","/api/knowledge-bases/sample/web-source/id/retry",
                    "/api/partners/sample/channels/reload","/api/partners/sample/scheduled-tasks"],
            "PUT":["/api/partners/sample/scheduled-tasks/task"],
        }
        for method,items in paths.items():
            for path in items:
                self.assertEqual(visitor.request(method,path).status_code,403,path)
                self.assertEqual(member.request(method,path).status_code,204,path)
        for method,path in [
            ("GET","/api/plugins/extensions"),("GET","/api/plugins/example/pages/file/assets/ui.css"),
            ("DELETE","/api/subagents/connections/demo"),("POST","/api/partners/demo/stop"),
            ("POST","/api/knowledge-bases/demo/web-source/id/cancel"),("GET","/api/knowledge-bases/demo/files"),
            ("GET","/api/settings/workspace/data/exports/test"),("POST","/api/settings/workspace/data/export"),
            ("GET","/api/reading/materials/doc"),("PUT","/api/reading/materials/doc/annotations"),
            ("POST","/api/documents/export/docx"),("GET","/api/sessions/demo"),
        ]:
            self.assertEqual(visitor.request(method,path).status_code,204,path)
        url="/api/knowledge-bases/manual/web-source/site/schedule"
        self.assertEqual(visitor.put(url,json={"auto_sync_enabled":False}).status_code,204)
        self.assertEqual(visitor.put(url,json={"auto_sync_enabled":True}).status_code,403)
        self.assertEqual(visitor.put(url,json={}).status_code,403)
        self.assertEqual(member.put(url,json={"auto_sync_enabled":True}).status_code,204)
        denied=visitor.post("/api/reading/materials")
        self.assertIn("转录费用",denied.json()["detail"])
        self.assertIn("no-store",denied.headers["cache-control"])

    def test_inference_checks_real_visitor_context_and_preserves_explicit_grants(self):
        from deeptutor.multi_user import model_access
        from deeptutor.multi_user.context import get_current_user
        guest,identity=self.visitor()
        visitor=self.boundary(guest)
        member=self.boundary(self.member())
        targets=[("GET","/api/dashboard/suggestions"),("POST","/api/dashboard/suggestions/refresh"),
                 ("GET","/api/reading/workspaces/work/ask-hint"),
                 ("POST","/api/reading/materials/page/extensions/quiz/actions/generate"),
                 ("POST","/api/video-learning/materials/doc/mark-suggestions"),
                 ("POST","/api/documents/actions/edit-react/stream"),("POST","/api/partners/demo/chat"),
                 ("POST","/api/partner-groups/demo/messages"),("POST","/api/memory/runs/start"),
                 ("POST","/api/books"),("POST","/api/mastery-paths/topics/draft")]
        # 使用全新空目录下的真实授权决策，随后仅替换权限函数模拟明确授权，不接触任何模型服务。
        self.assertEqual(visitor.get(targets[0][1]).status_code,403)
        for granted in (False,True):
            def decision(capability):
                self.assertEqual(capability,"llm")
                self.assertEqual(get_current_user().id,identity)
                self.assertFalse(get_current_user().is_admin)
                return granted
            with patch.object(model_access,"has_capability_access",side_effect=decision) as gate:
                for method,path in targets:
                    self.assertEqual(visitor.request(method,path).status_code,204 if granted else 403,path)
                    self.assertEqual(member.request(method,path).status_code,204,path)
                for endpoint in ("/ws/questions/judge","/ws/books","/ws/partners/example"):
                    address=fixture.policy.ORIGIN.replace("https://","wss://")+endpoint
                    if granted:
                        with visitor.websocket_connect(address):
                            pass
                    else:
                        with self.assertRaises(fixture.WSDisconnect) as close:
                            with visitor.websocket_connect(address):
                                self.fail("未授权的生成连接不应建立")
                        self.assertEqual(close.exception.code,4003)
                self.assertEqual(gate.call_count,len(targets)+3)
        # 即使连接已打开，授权被撤销后也不把下一个指令传给处理器。
        with patch.object(model_access,"has_capability_access",side_effect=[True,False]):
            address=fixture.policy.ORIGIN.replace("https://","wss://")+"/ws/partners/limited"
            with visitor.websocket_connect(address) as ws:
                ws.send_text("request")
                self.assertEqual(ws.receive()["code"],4003)

    def test_only_admin_controls_shared_rag_settings(self):
        from deeptutor.services import config
        from deeptutor.api.routers import knowledge
        guest,_=self.visitor()
        account=self.member()
        owner=self.enterContext(fixture.client())
        owner.post("/api/auth/login",json={"username":"test-owner","password":fixture.owner_password}).raise_for_status()
        api="/api/knowledge-bases/rag-pipelines/"
        # 替换实际写配置和测试模型的服务，验证真实路由在任何外部操作前完成权限判断。
        with patch.object(config,"get_runtime_settings_service") as settings,\
             patch.object(config,"get_model_catalog_service") as catalog,\
             patch.object(knowledge,"_probe_graphrag_model_compatibility",new_callable=AsyncMock) as probe:
            for c in (guest,account):
                for engine in ("pageindex","ima","graphrag","llamaindex","lightrag-server","lightrag"):
                    self.assertEqual(c.put(api+engine+"/config",json={}).status_code,403)
                self.assertEqual(c.put(api+"active-model",json={}).status_code,403)
                self.assertEqual(c.post(api+"graphrag/model-compatibility",json={}).status_code,403)
            settings.assert_not_called()
            catalog.assert_not_called()
            probe.assert_not_called()
            service=settings.return_value
            service.load_llamaindex.return_value={"chunk_size":1000}
            service.save_llamaindex.return_value={"chunk_size":1000}
            self.assertEqual(owner.put(api+"llamaindex/config",json={}).status_code,200)
            service.save_llamaindex.assert_called_once()
            self.assertEqual(guest.get("/api/knowledge-bases/list").status_code,200)

    def test_guest_binding_requires_member_while_disconnect_remains_available(self):
        from deeptutor.api.routers import video_learning as video, marginnote4 as margin
        guest,_=self.visitor()
        account=self.member()
        video_api="/api/video-learning/invidious/account/"
        # 只检查真实准入，禁用外部服务。正常账号仍能请求授权。访客可随时解绑已保存的授权。
        with patch.object(video,"invidious_account") as service,patch.object(margin,"_store_for") as store:
            for path in ("/api/marginnote4/pair", video_api+"authorize",
                         "/api/space/mcp/servers/local/authorize","/api/space/mcp/servers/local/test",
                         "/api/space/mcp/catalog/remote/install", "/api/partners/demo/channels/weixin/qr",
                         "/api/partners/demo/channel-onboarding/start","/api/partners/demo/channel-onboarding/old/apply",
                         "/api/partners/demo/links/code", "/api/knowledge-bases/connect-ima",
                         "/api/knowledge-bases/list-ima","/api/knowledge-bases/probe-ima",
                         "/api/knowledge-bases/connect-lightrag-server","/api/knowledge-bases/probe-lightrag-server"):
                self.assertEqual(guest.post(path,json={}).status_code,403,path)
            self.assertEqual(guest.put("/api/space/mcp/servers/local",json={}).status_code,403)
            for callback in (video_api+"callback","/api/space/mcp/oauth/callback","/api/auth/openai-codex/callback"):
                self.assertEqual(guest.get(callback).status_code,403)
            service.begin_invidious_account_authorization.assert_not_called()
            service.complete_invidious_account_authorization.assert_not_called()
            store.assert_not_called()
            service.begin_invidious_account_authorization.return_value="https://example.invalid/"
            self.assertEqual(account.post(video_api+"authorize").status_code,200)
            service.begin_invidious_account_authorization.assert_called_once()
            service.disconnect_invidious_account=AsyncMock(return_value={"ok":True})
            store.return_value.revoke_device.return_value=True
            with patch.object(fixture.policy,"MAX_WRITES_PER_MINUTE",0):
                self.assertEqual(guest.post(video_api+"disconnect").status_code,200)
                self.assertEqual(guest.delete("/api/marginnote4/devices/previous").status_code,200)
            service.disconnect_invidious_account.assert_awaited_once()
            store.return_value.revoke_device.assert_called_once_with("previous")

    def test_guest_local_partner_does_not_bind_external_channels(self):
        from deeptutor.api.routers import partners
        guest,_=self.visitor()
        account=self.member()
        path="/api/partners"
        payload={"name":"听写伙伴","start":False}
        external={**payload,"channels":{"sample":{"enabled":True}}}
        with patch.object(partners,"_create_partner",new_callable=AsyncMock,return_value={"ok":True}) as create:
            self.assertEqual(guest.post(path,json=external).status_code,403)
            self.assertEqual(guest.patch(path+"/example",json=external).status_code,403)
            self.assertEqual(guest.post(path,content=b"{").status_code,400)
            self.assertEqual(guest.post(path,json={"name":"学习"}).status_code,403)
            self.assertEqual(guest.post(path,json={**payload,"mcp_tools":None}).status_code,403)
            self.assertEqual(guest.patch(path+"/example",json={"builtin_tools":["tool"]}).status_code,403)
            create.assert_not_called()
            self.assertEqual(guest.post(path,json=payload).status_code,200)
            self.assertEqual(create.await_args.args[0].name,payload["name"])
            self.assertEqual(guest.post(path,json={**payload,"channels":{}}).status_code,200)
            self.assertEqual(account.post(path,json=external).status_code,200)
            self.assertEqual(create.await_args.args[0].channels,external["channels"])

    def test_anonymous_requests_cannot_read_workspaces(self):
        with fixture.client() as c:
            for path in ("/api/sessions","/api/sessions/search?q=book","/api/notebooks",
                         "/api/knowledge-bases/list","/api/settings/workspace/files"):
                self.assertEqual(c.get(path).status_code,401,path)

    def test_session_search_attachment_and_knowledge_scope(self):
        a, first = self.visitor()
        b, second = self.visitor()
        paths=[]
        for c,owner,title in ((a,first,"LectureOne"),(b,second,"LectureTwo")):
            response = c.post("/test-fixture",params={"title":title})
            self.assertEqual(response.status_code,200)
            data = response.json()
            self.assertEqual(data["owner"],owner)
            self.assertTrue(all(owner in p and Path(p).parts[0]=="data" for p in data["paths"]),data["paths"])
            paths.append(data["paths"])
            self.assertFalse(data["llm"])
            self.assertEqual(data["options"],0)
            self.assertEqual(data["mcp"],[])
            self.assertEqual(data["cli"],[])
            self.assertIn(data["exec"],(None,False))
            self.assertIn(data["optional"],(None,[]))
            if c is a:
                shared_url=data["upload"]
        for c,own,foreign in ((a,"LectureOne","LectureTwo"),(b,"LectureTwo","LectureOne")):
            self.assertEqual(c.get(shared_url).text,own)
            for path in ("/api/sessions","/api/sessions/shared-test-id","/api/sessions/search?q=Lecture",
                         "/api/knowledge-bases/list"):
                resp = c.get(path)
                self.assertEqual(resp.status_code,200,path)
                self.assertIn(own,resp.text,path)
                self.assertNotIn(foreign,resp.text,path)
            self.assertEqual(c.get("/api/sessions/search",params={"q":foreign}).json()["total"],0)
        # 再核对恢复后的实际会话库和附件，尤其是默认资料目录是否被纳入 runtime/data 备份。
        import workspace_backup as tool
        root=fixture.root
        key,archive,restored=root/"snapshot.key",root/"snapshot.tyb",root/"snapshot-restored"
        tool.create_key(key)
        summary=tool.backup(root/"data",archive,key)
        self.assertEqual(tool.verify(archive,key,restored),summary)
        for (db,files,_,_),title in zip(paths,("LectureOne","LectureTwo")):
            with closing(sqlite3.connect((restored/db).as_uri()+"?mode=ro",uri=True)) as session_db:
                rows=session_db.execute("SELECT title FROM sessions WHERE id=?",("shared-test-id",)).fetchall()
                self.assertEqual(rows,[(title,)])
            material=[file.read_bytes() for file in (restored/files).rglob("*.txt")]
            self.assertEqual(material,[title.encode()])

    def test_separate_notebooks(self):
        a,_ = self.visitor()
        b,_ = self.visitor()
        first = a.post("/api/notebooks",json={"name":"四级精听"}).json()["notebook"]
        second = b.post("/api/notebooks",json={"name":"六级翻译"}).json()["notebook"]
        self.assertNotEqual(first["id"],second["id"])
        for c,own,other in ((a,first,second),(b,second,first)):
            self.assertEqual(c.get("/api/notebooks/"+own["id"]).json()["name"],own["name"])
            self.assertEqual(c.get("/api/notebooks/"+other["id"]).status_code,404)
            self.assertEqual(c.get("/api/notebooks").json()["total"],1)

    def test_notebook_principal_guards_guest_account_changes_and_normal_login(self):
        api=fixture.policy.NOTES
        c,original=self.visitor()
        expected={"X-Tingye-Principal":original}
        self.assertEqual(c.get(api,headers=expected).status_code,200)
        self.assertEqual(c.post(fixture.policy.LOGOUT).status_code,200)
        self.assertEqual(c.get(api,headers=expected).status_code,409)
        current=fixture.GuestTest().obtain(c)
        self.assertNotEqual(original,current)
        for headers in [expected,{"X-Tingye-Principal":""},
                        [("x-tingye-principal",current),("X-Tingye-Principal",original)]]:
            self.assertEqual(c.post(api,json={"name":"旧页签"},headers=headers).status_code,409)
        self.assertEqual(c.get(api).json()["total"],0)
        self.assertEqual(c.get(fixture.policy.STATUS,headers=expected).json()["user_id"],current)
        c.post("/api/auth/login",json={"username":"test-owner","password":fixture.owner_password}).raise_for_status()
        signed_in=c.get(fixture.policy.STATUS).json()["user_id"]
        self.assertEqual(c.get(api,headers={"X-Tingye-Principal":current}).status_code,409)
        self.assertEqual(c.get(api,headers={"X-Tingye-Principal":signed_in}).status_code,200)
        # 普通登录用户仍走原接口，这里只验证明确提供摘要的路径。
        notebook=c.post(api,json={"name":"教师笔记"}).json()["notebook"]["id"]
        payload=self.note(notebook)
        with patch.object(fixture.policy,"_save_guest_note",side_effect=AssertionError):
            result=c.post(fixture.policy.NOTE_ADD,headers={"X-Tingye-Principal":signed_in},json=payload)
        self.assertEqual(result.json()["added_to_notebooks"],[notebook])

    @staticmethod
    def note(notebook):
        return {"notebook_ids":[notebook],"record_type":"question","title":"听力第一题",
                "summary":"未听出转折","user_query":"为什么选 D？","output":"but changes the meaning",
                "metadata":{"question":1,"paper":"cet4"}}

    def test_guest_notebook_writes_use_local_excerpt_and_no_inference(self):
        from deeptutor.api.routers import notebook
        policy=fixture.policy
        a,guest=self.visitor()
        b,_=self.visitor()
        own=a.post(policy.NOTES,json={"name":"听力错因"}).json()["notebook"]["id"]
        other=b.post(policy.NOTES,json={"name":"其他访客"}).json()["notebook"]["id"]
        principal={"X-Tingye-Principal":guest}
        payload=self.note(own)
        with patch.object(notebook,"NotebookSummarizeAgent",side_effect=AssertionError) as agent:
            response=a.post(policy.NOTE_ADD,json={**payload,"notebook_ids":[own,own]},headers=principal)
            self.assertEqual(response.status_code,200,response.text[:300])
            result=response.json()
            self.assertTrue(result["success"])
            self.assertTrue(result["record"]["id"])
            self.assertEqual(result["added_to_notebooks"],[own])
            self.assertEqual(result["record"]["summary"],payload["summary"])
            self.assertEqual(result["record"]["metadata"],payload["metadata"])
            empty={**payload,"summary":"","output":"First.\n  Second."}
            response=a.post(policy.NOTE_STREAM,json=empty)
            self.assertEqual(response.status_code,200,response.text[:300])
            self.assertIn("text/event-stream",response.headers["content-type"])
            events=[json.loads(line.removeprefix("data: ")) for line in response.text.splitlines() if line]
            self.assertEqual([event["type"] for event in events],["summary_chunk","result"])
            self.assertEqual(events[0]["content"],"摘录 · First. Second.")
            self.assertEqual(events[1]["record"]["summary"],events[0]["content"])
            self.assertEqual(events[1]["added_to_notebooks"],[own])
            for ids in ([other],[own,other]):
                self.assertEqual(a.post(policy.NOTE_ADD,json={**payload,"notebook_ids":ids}).status_code,409)
            self.assertEqual(b.post(policy.NOTE_ADD,json=self.note(other),headers=principal).status_code,409)
            self.assertEqual(a.post(policy.GUEST_SAVE,json=payload).status_code,404)
            self.assertEqual(a.post(policy.NOTE_ADD,json={"summary":"内容"}).status_code,422)
            self.assertEqual(a.post(policy.NOTE_ADD,json={**payload,"notebook_ids":list(map(str,range(65)))}).status_code,413)
            self.assertEqual(len(a.get(policy.NOTES+"/"+own).json()["records"]),2)
            self.assertEqual(b.get(policy.NOTES+"/"+other).json()["records"],[])
            agent.assert_not_called()

    def test_guest_can_use_own_library_but_not_admin_files(self):
        a,_ = self.visitor()
        b,_ = self.visitor()
        path = "/api/settings/workspace/files"
        file = {"file":("english-study.txt",b"listen carefully","text/plain")}
        self.assertEqual(a.post(path+"/upload",files=file).status_code,403)
        self.assertEqual(a.post(path+"/grant").status_code,403)
        self.assertEqual(b.get(path).status_code,403)
        lib = "/files/library/"
        response = a.post(lib,files=file,data={"filename":"english-study.txt"})
        self.assertEqual(response.status_code,200)
        self.assertIn("english-study.txt",a.get(lib).text)
        self.assertNotIn("english-study.txt",b.get(lib).text)
        self.assertEqual(b.get(lib+"search?q=english-study").json(),[])

    def test_guest_oauth_does_not_link_or_block_revocation(self):
        from deeptutor.api.routers import settings
        guest,_=self.visitor()
        owner=self.enterContext(fixture.client())
        owner.post("/api/auth/login",json={"username":"test-owner","password":fixture.owner_password}).raise_for_status()
        self.assertEqual(guest.get(fixture.policy.STATUS).headers["x-tingye-guest"],"1")
        self.assertNotIn("x-tingye-guest",owner.get(fixture.policy.STATUS).headers)
        public=guest.get("/api/settings").json()
        self.assertNotIn("catalog",public)
        self.assertNotIn("providers",public)
        api=fixture.policy.OAUTH
        # 只核对路由准入。替换整个个人授权服务，不生成、保存或请求任何账户授权。
        with patch.object(settings,"get_codex_oauth_service") as factory:
            service=factory.return_value
            service.start_login=AsyncMock(return_value={"ok":True})
            service.logout=AsyncMock(return_value={"ok":True})
            service.cancel_login=AsyncMock(return_value={"ok":True})
            for path in (api+"start",api+"complete"):
                response=guest.post(path)
                self.assertEqual(response.status_code,403)
                self.assertEqual(response.json()["detail"]["code"],"guest_oauth_disabled")
            factory.assert_not_called()
            with patch.object(fixture.policy,"MAX_WRITES_PER_MINUTE",0):
                self.assertEqual(guest.post(api+"cancel").status_code,200)
                self.assertEqual(guest.post(api+"logout").status_code,200)
                self.assertEqual(owner.post(api+"start").status_code,200)
            service.logout.assert_awaited_once()
            service.start_login.assert_awaited_once()

    def test_uploads_share_persistent_visitor_limit_without_counting_regular_reads(self):
        limits=fixture.policy.limits
        a,_=self.visitor()
        b,_=self.visitor()
        message=b"a"*limits.SMALL_MESSAGE
        with patch.object(limits,"DAILY_BYTES",len(message)),patch.object(limits,"REQUEST_BYTES",len(message)):
            self.assertEqual(a.post("/test-upload",content=message+b"a").status_code,413)
            self.assertEqual(a.post("/test-upload",content=message).status_code,200)
            self.assertEqual(a.get("/api/notebooks").status_code,200)
            self.assertEqual(a.post("/api/notebooks",json={"name":"短笔记"}).status_code,200)
            blocked=a.post("/test-upload",content=message)
            self.assertEqual(blocked.status_code,429)
            self.assertTrue(int(blocked.headers["Retry-After"])>0)
            self.assertEqual(b.post("/test-upload",content=message).status_code,200)
            self.assertEqual(a.post("/files/library/",files={"file":("a.txt",b"small")},data={"filename":"a.txt"}).status_code,429)
            self.assertEqual(a.get("/files/library/").json(),[])

    def test_unknown_length_chunks_are_billed_once_and_rejected_before_commit(self):
        limits=fixture.policy.limits
        a,uid=self.visitor()
        with patch.object(limits,"DAILY_BYTES",limits.MIB+16),patch.object(limits,"REQUEST_BYTES",limits.MIB+64):
            async def upload():
                frames=iter([b"x"*limits.MIB,b"x"*16,b""])
                async def receive():
                    part=next(frames)
                    return {"type":"http.request","body":part,"more_body":bool(part)}
                lease=limits.DiskLease()
                streamed=limits.metered_receive(receive,{},uid,lease)
                try:
                    while (await streamed())["more_body"]:
                        pass
                finally:
                    lease.release()
            asyncio.run(upload())
            self.assertEqual(a.post("/test-upload",content=b"1"*limits.SMALL_MESSAGE).status_code,429)
            large=iter([b"x"*limits.MIB,b"x"*65])
            self.assertEqual(a.post("/test-upload",content=large).status_code,413)

    def test_site_quota_is_global_atomic_and_persistent_across_midnight(self):
        limits=fixture.policy.limits
        db_path=limits.LEDGER.with_name("previous-usage.sqlite3")
        midnight=20000*limits.DAY-8*3600
        with closing(sqlite3.connect(db_path)) as db,db:
            db.execute("CREATE TABLE usage(user_id TEXT PRIMARY KEY,day INTEGER,used INTEGER)")
            db.executemany("INSERT INTO usage VALUES (?,?,?)",[("past",19998,10),("today",19999,10)])
        def take(number):
            try:
                limits._reserve("test-"+str(number),10)
                return 200
            except fixture.policy.HTTPException as exc:
                self.assertEqual(exc.headers["Retry-After"],"1")
                return exc.status_code
        with patch.object(limits,"LEDGER",db_path),patch.object(limits,"SITE_DAILY",50),patch.object(limits,"SITE_TOTAL",80):
            with patch.object(limits.time,"time",return_value=midnight-1):
                with ThreadPoolExecutor(max_workers=5) as workers:
                    results=list(workers.map(take,range(10)))
                self.assertEqual(results.count(200),4)
                self.assertEqual(results.count(429),6)
            with patch.object(limits.time,"time",return_value=midnight):
                limits._reserve("next",20)
                with self.assertRaises(fixture.policy.HTTPException) as blocked:
                    limits._reserve("next",1)
                self.assertEqual(blocked.exception.status_code,507)
            with closing(sqlite3.connect(db_path)) as db:
                self.assertEqual(db.execute("SELECT day,daily,total FROM site").fetchall(),[(20000,20,80)])
                self.assertEqual(db.execute("SELECT sum(used) FROM usage").fetchone(),(80,))

    def test_site_upload_pool_is_shared_by_http_and_websocket_guests_only(self):
        limits=fixture.policy.limits
        a,_=self.visitor()
        b,_=self.visitor()
        member=self.member()
        text="x"*limits.SMALL_MESSAGE
        with patch.object(limits,"LEDGER",limits.LEDGER.with_name("pool.sqlite3")),\
             patch.object(limits,"SITE_TOTAL",2*len(text)):
            self.assertEqual(a.post("/test-upload",content=text).status_code,200)
            with b.websocket_connect(fixture.policy.ORIGIN.replace("https://","wss://")+"/ws") as ws:
                ws.send_text(text)
                self.assertEqual(ws.receive_json()["length"],len(text))
                ws.send_text(text)
                self.assertIn("上传总量",ws.receive_json()["message"])
                ws.send_text("ok")
                self.assertEqual(ws.receive_json()["length"],2)
            self.assertEqual(a.post("/test-upload",content=text).status_code,507)
            self.assertEqual(a.post("/api/notebooks",json={"name":"仍可记笔记"}).status_code,200)
            self.assertEqual(member.post("/test-upload",content=text).status_code,200)
            with closing(sqlite3.connect(limits.LEDGER)) as db:
                self.assertEqual(db.execute("SELECT total FROM site").fetchone(),(2*len(text),))
        self.assertEqual(limits.DiskLease._pending,0)

    def test_low_disk_protects_large_writes_and_allows_short_text_and_logout(self):
        limits=fixture.policy.limits
        a,visitor=self.visitor()
        member=self.member()
        with patch.object(limits.shutil,"disk_usage",return_value=SimpleNamespace(free=limits.RESERVE-1)):
            with fixture.client() as new_guest:
                self.assertEqual(new_guest.post(fixture.policy.PATH).status_code,507)
                self.assertFalse(new_guest.cookies)
            a.cookies.delete(fixture.policy.AUTH_COOKIE_NAME)
            self.assertEqual(fixture.GuestTest().obtain(a),visitor)
            for client in (a,member):
                self.assertEqual(client.post("/test-upload",content="x"*limits.SMALL_MESSAGE).status_code,507)
                self.assertEqual(client.post("/test-upload",content="句子笔记").status_code,200)
                self.assertEqual(client.post("/files/library/",files={"file":("small.txt",b"x")},data={"filename":"small.txt"}).status_code,507)
                self.assertEqual(client.get("/api/notebooks").status_code,200)
                with client.websocket_connect(fixture.policy.ORIGIN.replace("https://","wss://")+"/ws") as ws:
                    ws.send_text("x"*limits.SMALL_MESSAGE)
                    self.assertIn("空间",ws.receive_json()["message"])
                    ws.send_text("ok")
                    self.assertEqual(ws.receive_json()["length"],2)
                self.assertEqual(client.post(fixture.policy.LOGOUT).status_code,200)
        self.assertEqual(limits.DiskLease._pending,0)

    def test_concurrent_pending_uploads_hold_space_until_complete(self):
        limits=fixture.policy.limits
        first,second=limits.DiskLease(),limits.DiskLease()
        with patch.object(limits.shutil,"disk_usage",return_value=SimpleNamespace(free=limits.RESERVE+limits.MIB)):
            try:
                first.take(limits.MIB)
                with self.assertRaises(fixture.policy.HTTPException) as blocked:
                    second.take(1)
                self.assertEqual(blocked.exception.status_code,507)
                first.release()
                second.take(limits.MIB)
            finally:
                first.release()
                second.release()
        self.assertEqual(limits.DiskLease._pending,0)

    def test_daily_limit_is_atomic_and_renews_at_local_midnight(self):
        limits=fixture.policy.limits
        _,uid=self.visitor()
        def reserve(_):
            try:
                limits._reserve(uid,limits.MIB)
                return 200
            except fixture.policy.HTTPException as exc:
                self.assertEqual(exc.headers["Retry-After"],"1")
                return exc.status_code
        midnight=20000*86400-8*3600
        with patch.object(limits,"DAILY_BYTES",2*limits.MIB):
            with patch.object(limits.time,"time",return_value=midnight-1):
                with ThreadPoolExecutor(max_workers=4) as workers:
                    results=list(workers.map(reserve,range(8)))
                self.assertEqual(results.count(200),2)
                self.assertEqual(results.count(429),6)
            with patch.object(limits.time,"time",return_value=midnight):
                limits._reserve(uid,2*limits.MIB)
                with closing(sqlite3.connect(limits.LEDGER)) as db:
                    self.assertEqual(db.execute("SELECT used FROM usage WHERE user_id=?",(uid,)).fetchall(),[(2*limits.MIB,)])

    def test_chat_quota_keeps_socket_authorized_and_does_not_bill_control_frames(self):
        limits=fixture.policy.limits
        a,_=self.visitor()
        with patch.object(limits,"DAILY_BYTES",limits.SMALL_MESSAGE),patch.object(fixture.policy,"MAX_WRITES_PER_MINUTE",1):
            with a.websocket_connect(fixture.policy.ORIGIN.replace("https://","wss://")+"/ws") as socket:
                socket.send_text("ping")
                self.assertEqual(socket.receive_json()["length"],4)
                socket.send_text("x"*limits.SMALL_MESSAGE)
                self.assertEqual(socket.receive_json()["length"],limits.SMALL_MESSAGE)
                socket.send_text("x"*limits.SMALL_MESSAGE)
                self.assertEqual(socket.receive_json()["error_code"],"start_turn_rejected")
                socket.send_text("ping")
                self.assertEqual(socket.receive_json()["length"],4)
            self.assertEqual(a.post(fixture.policy.LOGOUT).status_code,200)


if __name__ == "__main__":
    parser=argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--deps",type=Path)
    args=parser.parse_args()
    previous=Path.cwd()
    with TemporaryDirectory(prefix="tingye-resources-") as work:
        try:
            configure(Path(work).resolve(),args.deps.resolve() if args.deps else None)
            result=unittest.main(argv=[sys.argv[0],"-v"],exit=False).result
        finally:
            os.chdir(previous)
    sys.exit(0 if result.wasSuccessful() else 1)
