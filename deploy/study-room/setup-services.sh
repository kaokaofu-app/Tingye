#!/usr/bin/env bash
# 在部署账号下运行。前端与 API 分开监听回环地址，学员须经工作台登录。
set -euo pipefail
umask 077
base="$HOME/tingye-study"
node_bin=${TINGYE_NODE_BIN:-/opt/kaokaofu/runtime/node/bin/node}
if [[ ! -x $node_bin && -z ${TINGYE_NODE_BIN:-} ]]; then node_bin=$(command -v node || true); fi
[[ $node_bin == /* && -x $node_bin ]] || { echo "缺少可用的 Node.js，请用 TINGYE_NODE_BIN 指定绝对路径。" >&2; exit 1; }
"$node_bin" -e 'const [m,n]=process.versions.node.split(".").map(Number);if(m<20||(m===20&&n<9)){console.error("需要 Node.js 20.9 或更新版本");process.exit(1)}'
settings="$base/runtime/data/user/settings"
mkdir -p "$settings" "$base/isolated-home" "$HOME/.config/systemd/user"
cd "$base"
exec 9>activate.lock
flock -x 9
if [[ -e .guest-activation || -L .guest-activation ]]; then
  echo "上次切换尚未完成，请先核对 .guest-activation 并回退原操作。" >&2
  exit 1
fi
if [ ! -x venv/bin/python ]; then
  python3 -I -c 'import sys; sys.exit(0 if (3,11)<=sys.version_info[:2]<(3,15) else "需要 Python 3.11 至 3.14")'
  python3 -m venv venv
fi
# 访客桥接复用发行版的 Web 依赖，前后端须匹配上游同一版本。
matching_versions() {
  venv/bin/python -I -c 'from importlib.metadata import version; import sys; sys.exit(any(version(n)!="1.7.5" for n in ("deeptutor","deeptutor-server","deeptutor-web","deeptutor-notebook")))'
}
if ! matching_versions 2>/dev/null; then
  venv/bin/pip install --no-cache-dir uv
  venv/bin/uv pip install --python venv/bin/python --no-cache --torch-backend=cpu 'deeptutor[full]==1.7.5'
  matching_versions
fi
venv/bin/python -I - "$settings" <<'PY'
import json, pathlib, sys
settings = pathlib.Path(sys.argv[1])
def set_config(name, values):
    path = settings / (name + ".json")
    config = json.loads(path.read_text()) if path.exists() else {}
    config.update(values)
    temp = path.with_suffix(".tmp")
    temp.write_text(json.dumps(config, ensure_ascii=False))
    temp.replace(path)
set_config("auth", {"enabled": True, "cookie_secure": True})
set_config("system", {"backend_port": 18782, "frontend_port": 18781,
                      "cors_origins": ["https://study.kaokaofu.top"],
                      "sandbox_allow_subprocess": False})
if not (settings/"interface.json").exists():
    set_config("interface", {"language": "zh", "response_language": "zh"})
# 独立账号首次进入工作台时，也要使用本地化默认值。已有账号的个人选择优先。
import sysconfig
module = pathlib.Path(sysconfig.get_paths()["purelib"]) / "deeptutor/services/settings/interface_settings.py"
source = module.read_text()
for key in ("language", "response_language"):
    old, new = f'"{key}": "en",', f'"{key}": "zh",'
    if old in source:
        source = source.replace(old, new, 1)
    elif new not in source:
        raise RuntimeError(f"请核实上游语言字段 {key}")
if module.read_text() != source:
    temp = module.with_suffix(".tmp")
    temp.write_text(source)
    temp.replace(module)
PY
units="$HOME/.config/systemd/user"
cat > "$units/tingye-study-api.service" <<EOF
[Unit]
Description=Tingye study room API
[Service]
UMask=0077
NoNewPrivileges=true
WorkingDirectory=$base/runtime
Environment=HOME=$base/isolated-home
Environment=DEEPTUTOR_HOME=$base/runtime
Environment=DEEPTUTOR_SANDBOX_ALLOW_SUBPROCESS=false
Environment=DEEPTUTOR_LANGUAGE=zh
Environment=DISABLE_TELEMETRY=1
Environment=OMP_NUM_THREADS=1
Environment=OPENBLAS_NUM_THREADS=1
ExecStart=$base/venv/bin/python -m uvicorn deeptutor.api.main:app --host 127.0.0.1 --port 18782 --workers 1 --no-access-log --no-proxy-headers --ws-max-size 41943040 --timeout-keep-alive 65
Restart=on-failure
RestartSec=5
[Install]
WantedBy=default.target
EOF
cat > "$units/tingye-study-web.service" <<EOF
[Unit]
Description=Tingye study room web
After=tingye-study-api.service
[Service]
UMask=0077
NoNewPrivileges=true
WorkingDirectory=$base/web
Environment=HOME=$base/isolated-home
Environment=HOSTNAME=127.0.0.1
Environment=PORT=18781
Environment=NODE_ENV=production
Environment=NEXT_TELEMETRY_DISABLED=1
Environment=DEEPTUTOR_AUTH_ENABLED=true
Environment=DEEPTUTOR_API_BASE_URL=http://127.0.0.1:18782
ExecStart="$node_bin" "$base/web/server.js"
Restart=on-failure
RestartSec=5
[Install]
WantedBy=default.target
EOF
systemctl --user daemon-reload
systemctl --user enable --now tingye-study-api.service
if [ -f "$base/web/server.js" ]; then systemctl --user enable --now tingye-study-web.service; fi
