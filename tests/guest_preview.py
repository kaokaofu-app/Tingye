"""只为本地联测启动的访客后端。使用空数据目录、真实 API、禁止对外联网，关闭后台定时任务。"""
from __future__ import annotations

import argparse
import asyncio
import logging
import os
from pathlib import Path
import sys
from tempfile import TemporaryDirectory

sys.path.insert(0,str(Path(__file__).resolve().parent))
import guest_access_offline as fixture


async def serve(app, port, stop_file):
    import uvicorn
    server=uvicorn.Server(uvicorn.Config(app,host='127.0.0.1',port=port,lifespan='off',access_log=False,log_level='error'))
    task=asyncio.create_task(server.serve())
    while not task.done() and not server.started:
        await asyncio.sleep(.15)
    if not server.started:
        raise RuntimeError('未能启动隔离服务')
    print('本机研习室测试库已就绪，端口',port,flush=True)
    while not task.done() and not stop_file.is_file():
        await asyncio.sleep(.5)
    server.should_exit=True
    await task


def run():
    parser=argparse.ArgumentParser(description=__doc__)
    parser.add_argument('deps',type=Path)
    parser.add_argument('stop_file',type=Path)
    parser.add_argument('--port',type=int,default=18821)
    args=parser.parse_args()
    deps,stop=args.deps.resolve(),args.stop_file.resolve()
    if not deps.is_dir() or not stop.parent.is_dir() or stop.exists():
        parser.error('请指定已经解压好的测试依赖目录和一个新的停止标记路径')
    cwd=Path.cwd()
    with TemporaryDirectory(prefix='ty-room-',dir=stop.parent,ignore_cleanup_errors=True) as tmp:
        root=Path(tmp).resolve()
        try:
            fixture.configure(root,deps)
            for name in ('main','agents'):
                (root/'data/user/settings'/(name+'.yaml')).write_text('{}',encoding='utf-8')
            os.environ.update(CORS_ORIGINS='https://study.kaokaofu.top',DISABLE_TELEMETRY='1')
            # 从和部署包相同的入口加载，禁用 lifespan 后只响应测试浏览器的请求。
            from guest_access import app
            if not fixture.policy.CLOSED.is_relative_to(root):
                raise RuntimeError('访客数据库未隔离')
            asyncio.run(serve(app,args.port,stop))
        finally:
            logging.shutdown()
            os.chdir(cwd)


if __name__=='__main__':
    run()
