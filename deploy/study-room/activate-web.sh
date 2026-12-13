#!/usr/bin/env bash
# 使用同版本官方 Linux wheel 的 Node 模块，保留已有账号和学习记录。
set -euo pipefail
umask 077
base="$HOME/tingye-study"
digest=${1:?sha256}
[[ $digest =~ ^[a-f0-9]{64}$ ]]
cd "$base"
printf '%s  %s\n' "$digest" tingye-room-web-final.tgz | sha256sum -c --status
modules=$("$base/venv/bin/python" -c 'import pathlib,deeptutor_web; print(pathlib.Path(deeptutor_web.__file__).parent / "node_modules")')
test -d "$modules/next"
release="web-${digest:0:16}"
if [[ ! -d "$release" ]]; then
  stage=$(mktemp -d "$base/.web-XXXXXX")
  tar -xzf tingye-room-web-final.tgz -C "$stage" --no-same-owner
  test -s "$stage/.next/BUILD_ID" && test -s "$stage/public/legal/LICENSE"
  ln -s "$modules" "$stage/node_modules"
  mv -T "$stage" "$release"
fi
previous=$(readlink web || true)
switch_web() { ln -sfn "$1" .web-next; mv -Tf .web-next web; }
switch_web "$release"
systemctl --user enable tingye-study-web.service
systemctl --user restart tingye-study-web.service
for i in {1..20}; do
  if curl -fsS --max-time 3 http://127.0.0.1:18781/api/auth/status 2>/dev/null |
    python3 -c 'import json,sys; d=json.load(sys.stdin); assert d["enabled"] and not d["authenticated"]' 2>/dev/null; then
    echo "Study room ready: $release"
    exit 0
  fi
  sleep 1
done
journalctl --user -u tingye-study-web.service --no-pager -n 6
if [[ -n "$previous" ]]; then switch_web "$previous"; systemctl --user restart tingye-study-web.service; fi
exit 1
