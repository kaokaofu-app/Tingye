#!/usr/bin/env bash
# 在听页专用的普通用户服务中切换版本。词页与主站使用各自的目录和服务。
set -euo pipefail
umask 077
# prepare-release.py 在空目录逐项核验全量包或增量包，activate.py 负责加锁、健康检查和回滚。
# 保持原入口 bash activate.sh <版本名> <独立SHA256>，手动回退使用 --rollback <当前版本名>。
here=$(cd -- "$(dirname -- "${BASH_SOURCE[0]}")" && pwd -P)
exec python3 -B -I -X utf8 "$here/activate.py" "$@"
