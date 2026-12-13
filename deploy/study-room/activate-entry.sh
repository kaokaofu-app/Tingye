#!/usr/bin/env bash
# 真题资源沿用原版硬链接，只有本次接入的文件在新版本中替换。
set -euo pipefail
umask 077
cd "$HOME/tingye"
exec 9>activate.lock
flock -x 9
archive=incoming/tingye-study-entry-r1.tgz
digest=${1:?sha256}
[[ $digest =~ ^[0-9a-f]{64}$ ]]
printf '%s  %s\n' "$digest" "$archive" | sha256sum --check --status
curl -fsS --max-time 12 https://study.kaokaofu.top/api/auth/status |
  python3 -c 'import json,sys; d=json.load(sys.stdin); assert d["enabled"] and not d["authenticated"]'
previous=$(readlink -f current)
next="$PWD/releases/cet-study-${digest:0:12}"
if [[ ! -d "$next" ]]; then
  stage=$(mktemp -d "$PWD/releases/.entry-XXXXXX")
  cp -al "$previous/." "$stage/"
  tar --no-same-owner --unlink-first -xzf "$archive" -C "$stage"
  mv -T "$stage" "$next"
fi
switch_to() { ln -sfn "$1" .entry-next; mv -Tf .entry-next current; }
switch_to "$next"
systemctl --user restart tingye.service
for i in {1..20}; do
  if curl -fsSI --max-time 3 http://127.0.0.1:18778/study-room/ 2>/dev/null |
    grep -iFq 'location: /?view=study-room' &&
    curl -fsS http://127.0.0.1:18778/api/papers | python3 -c 'import json,sys; assert len(json.load(sys.stdin))==72'; then
    echo 'Study room entry ready'
    exit 0
  fi
  sleep 1
done
switch_to "$previous"
systemctl --user restart tingye.service
exit 1
