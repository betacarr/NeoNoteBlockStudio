#!/bin/bash
set -euo pipefail
cd "$(dirname "$0")/.."
if [[ "$(uname -s)" != Darwin ]]; then echo "Run this check on macOS." >&2; exit 1; fi
if [[ $# -gt 1 || ${1:-native} != native && ${1:-native} != both ]]; then
  echo "Usage: bash scripts/test-mac-candidate.sh [native|both]" >&2
  exit 2
fi
if [[ -n "$(git status --porcelain --untracked-files=normal)" ]]; then
  echo "Use a clean checkout so the report identifies the tested commit." >&2
  exit 1
fi
mkdir -p .local/mac-tests
logs=$(mktemp -d .local/mac-tests/run-XXXXXX)
echo "Logs: $logs"
run() {
  local name=$1
  shift
  echo ">>> $*"
  if "$@" 2>&1 | tee "$logs/$name.log"; then
    echo "PASS $name" | tee -a "$logs/status.txt"
  else
    echo "FAIL $name" | tee -a "$logs/status.txt"
    exit 1
  fi
}
git rev-parse HEAD | tee "$logs/status.txt"
run node node -e 'const major = Number(process.versions.node.split(".")[0]); console.log(process.version, process.arch); if (major !== 24 && major < 26) throw Error("Use Node.js 24 or 26+")'
run jdk javac --release 8 -version
run developer-tools xcrun --find otool
arch=$(node -p process.arch)
case "$(uname -m):$arch" in
  arm64:arm64|x86_64:x64) ;;
  *) echo "Use a native Node.js installation." >&2; exit 1 ;;
esac
if [[ "$(sysctl -in sysctl.proc_translated)" == 1 ]]; then
  echo "Run from a native terminal on Apple Silicon." >&2; exit 1
fi
targets=("$arch")
package="package:mac:$arch"
if [[ ${1:-native} == both ]]; then
  if [[ $arch != arm64 ]]; then echo "Dual-architecture tests require Apple Silicon and Rosetta." >&2; exit 1; fi
  run rosetta /usr/bin/arch -x86_64 /usr/bin/true
  targets=(arm64 x64)
  package=package:mac
fi
run audit npm run audit:publication
run install npm ci
run unit npm test
run package npm run "$package"
run mac npm run test:mac
run activity npm run test:activity
run installed node scripts/verify-mac-release.mjs "${targets[@]}"
