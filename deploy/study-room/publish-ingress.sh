#!/usr/bin/env bash
# 工作台独立入口；仅在前端已经能代理受保护的 API 后接通。
set -euo pipefail
umask 077
bin=/opt/ciye-approved/cloudflared
domain=study.kaokaofu.top
base="$HOME/tingye-study/tunnel"
mkdir -p "$base" "$HOME/.config/systemd/user"
exec 9>"$base/publish.lock"
flock -x 9
curl -fsS --max-time 10 http://127.0.0.1:18781/api/auth/status |
  python3 -c 'import json,sys; d=json.load(sys.stdin); assert d["enabled"] is True and d["authenticated"] is False'
if [[ ! -s "$base/connector.json" ]]; then
  "$bin" tunnel --credentials-file "$base/connector.json" create tingye-study-room
fi
identifier=$(python3 -c 'import json,sys,uuid; print(uuid.UUID(json.load(open(sys.argv[1]))["TunnelID"]))' "$base/connector.json")
cat > "$base/config.yml" <<EOF
tunnel: $identifier
credentials-file: $base/connector.json
ingress:
  - hostname: $domain
    service: http://127.0.0.1:18781
  - service: http_status:404
EOF
"$bin" tunnel --config "$base/config.yml" ingress validate
cat > "$HOME/.config/systemd/user/tingye-study-tunnel.service" <<EOF
[Unit]
Description=Tingye study room HTTPS connector
[Service]
ExecStart=$bin --no-autoupdate tunnel --config %h/tingye-study/tunnel/config.yml run
Restart=always
RestartSec=5
NoNewPrivileges=true
UMask=0077
[Install]
WantedBy=default.target
EOF
systemctl --user daemon-reload
systemctl --user enable --now tingye-study-tunnel.service
"$bin" tunnel route dns "$identifier" "$domain"
