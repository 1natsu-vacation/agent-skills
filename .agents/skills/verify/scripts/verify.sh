#!/usr/bin/env bash
set -euo pipefail

SCRIPT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
DEFAULT_REPO_ROOT="$(cd "$SCRIPT_DIR/../../../.." && pwd)"
REPO_ROOT="${VERIFY_REPO_ROOT:-$DEFAULT_REPO_ROOT}"
REPO_ROOT="$(cd "$REPO_ROOT" && pwd)"

TMP_BASE="${TMPDIR:-/tmp}"
TMP_BASE="${TMP_BASE%/}"

RUN_ID="$(date +%Y%m%dT%H%M%S)-$$"
EVIDENCE_DIR="${VERIFY_EVIDENCE_DIR:-$TMP_BASE/agent-skills-verify-evidence/$RUN_ID}"

CLEANUP_PATHS=()

cleanup() {
  local rc=$?
  local p
  if [[ ${#CLEANUP_PATHS[@]} -gt 0 ]]; then
    for p in "${CLEANUP_PATHS[@]}"; do
      if [[ -n "$p" && -e "$p" ]]; then
        rm -rf -- "$p"
      fi
    done
  fi
  echo "EVIDENCE_DIR=$EVIDENCE_DIR"
  exit "$rc"
}

trap cleanup EXIT INT TERM

ensure_evidence_dir() {
  mkdir -p "$EVIDENCE_DIR"
  local summary_file="$EVIDENCE_DIR/summary.tsv"
  if [[ ! -f "$summary_file" ]]; then
    printf "timestamp\tsubcommand\tstep\texit_code\tlog_file\n" > "$summary_file"
  fi
  local meta_file="$EVIDENCE_DIR/meta.txt"
  if [[ ! -f "$meta_file" ]]; then
    local head_sha dirty_status
    head_sha="$(git -C "$REPO_ROOT" rev-parse HEAD 2>/dev/null || echo "unavailable")"
    if dirty_status="$(git -C "$REPO_ROOT" status --short 2>/dev/null)"; then
      if [[ -z "$dirty_status" ]]; then
        dirty_status="clean"
      else
        dirty_status="dirty"
      fi
    else
      dirty_status="unavailable"
    fi
    {
      echo "created_at=$(date -u +%Y-%m-%dT%H:%M:%SZ)"
      echo "repo_root=$REPO_ROOT"
      echo "head_sha=$head_sha"
      echo "working_tree=$dirty_status"
    } > "$meta_file"
  fi
}

register_cleanup() {
  CLEANUP_PATHS+=("$1")
}

record_summary() {
  local subcmd="$1"
  local step="$2"
  local rc="$3"
  local log_file="$4"
  printf "%s\t%s\t%s\t%s\t%s\n" \
    "$(date -u +%Y-%m-%dT%H:%M:%SZ)" \
    "$subcmd" \
    "$step" \
    "$rc" \
    "$log_file" >> "$EVIDENCE_DIR/summary.tsv"
}

run_step() {
  local subcmd="$1"
  local step="$2"
  shift 2
  local log_file="$EVIDENCE_DIR/${subcmd}__${step}.log"
  local rc=0

  echo "==> [$subcmd:$step] $*"
  set +e
  "$@" 2>&1 | tee "$log_file"
  rc=${PIPESTATUS[0]}
  set -e

  record_summary "$subcmd" "$step" "$rc" "$log_file"
  if [[ $rc -ne 0 ]]; then
    echo "FAIL [$subcmd:$step] exit=$rc (log: $log_file)" >&2
    return "$rc"
  fi
  return 0
}

strip_ansi() {
  sed -E $'s/\x1B\\[[0-9;?]*[ -/]*[@-~]//g'
}

assert_no_internal_skills_in_list() {
  local log_file="$1"
  local subcmd="$2"
  local step="$3"
  local check_log="$EVIDENCE_DIR/${subcmd}__${step}.log"
  local leaked=""

  leaked="$(
    strip_ansi < "$log_file" \
      | awk '
          {
            line = $0
            gsub(/^[│[:space:]]+/, "", line)
            gsub(/[[:space:]]+$/, "", line)
            if (line == "publish-this-repo" || line == "verify" || line == "skill-creator") {
              print line
            }
          }
        '
  )"

  if [[ -n "$leaked" ]]; then
    {
      echo "ERROR: Internal skill(s) exposed in skills --list output:"
      echo "$leaked"
    } | tee "$check_log" >&2
    record_summary "$subcmd" "$step" 1 "$check_log"
    return 1
  fi

  echo "OK: No internal skills exposed in skills --list output" > "$check_log"
  record_summary "$subcmd" "$step" 0 "$check_log"
  return 0
}

usage() {
  cat <<'EOF'
Usage: verify.sh <subcommand> [options]

Subcommands:
  doctor
      Read-only environment, repository, CLI, and TMPDIR check.
  static
      Run cheap deterministic checks: bun run check, bun test, claude plugin validate .
  gh-dry-run
      Run gh skill publish --dry-run . (may require unsandboxed execution for gh config).
  local-skills [--skill <name>]
      Verify Vercel skills --list (no internal exposure) and isolated -p install (default: 1natsu-hunk).
  local-claude [--plugin <name>]
      Verify Claude Code plugin marketplace add/install/details in isolated CLAUDE_CONFIG_DIR (default: 1natsu-hunk).
  remote <ref> [--skill <name>] [--plugin <name>] [--channel all|skills|claude|apm]
      Verify pushed branch/tag #<ref> across Vercel skills, Claude Code plugin, and apm.
  help
      Show this help message.

Environment variables:
  VERIFY_REPO_ROOT      Override target repository root (used for isolated fail tests).
  VERIFY_EVIDENCE_DIR   Override evidence output directory (preserved after cleanup).
EOF
}

cmd_doctor() {
  ensure_evidence_dir
  local log_file="$EVIDENCE_DIR/doctor__check.log"
  local failures=0

  {
    echo "=== verify doctor ==="
    echo "repo_root=$REPO_ROOT"
    echo "tmp_base=$TMP_BASE"
    echo "evidence_dir=$EVIDENCE_DIR"

    local req_path
    for req_path in "package.json" ".claude-plugin/marketplace.json" "skills"; do
      if [[ -e "$REPO_ROOT/$req_path" ]]; then
        echo "OK: found $req_path"
      else
        echo "ERROR: missing $req_path in $REPO_ROOT"
        failures=$((failures + 1))
      fi
    done

    if [[ -d "$REPO_ROOT/node_modules" ]]; then
      echo "OK: found node_modules"
    else
      echo "ERROR: missing node_modules (run: bun install --frozen-lockfile && bun run setup:skills)"
      failures=$((failures + 1))
    fi

    local probe_dir
    if probe_dir="$(mktemp -d "$TMP_BASE/agent-skills-verify-doctor.XXXXXX" 2>/dev/null)"; then
      rmdir "$probe_dir"
      echo "OK: mktemp -d in $TMP_BASE succeeded"
    else
      echo "ERROR: mktemp -d failed in $TMP_BASE"
      failures=$((failures + 1))
    fi

    local tool
    for tool in bun claude gh apm; do
      if command -v "$tool" >/dev/null 2>&1; then
        echo "OK: $tool -> $(command -v "$tool")"
      else
        echo "ERROR: missing required tool '$tool' in PATH"
        failures=$((failures + 1))
      fi
    done

    if command -v bun >/dev/null 2>&1; then
      echo "INFO: bun $(bun --version 2>&1 || true)"
    fi
    if command -v claude >/dev/null 2>&1; then
      echo "INFO: claude $(claude --version 2>&1 || true)"
    fi
    if command -v apm >/dev/null 2>&1; then
      echo "INFO: $(apm --version 2>&1 || true)"
    fi
    if command -v gh >/dev/null 2>&1; then
      local gh_out
      if gh_out="$(gh --version 2>&1)"; then
        echo "INFO: $(echo "$gh_out" | head -n 1)"
      else
        echo "WARN: gh --version failed in current environment (gh-dry-run may require unsandboxed execution): $gh_out"
      fi
    fi

    local git_head
    if git_head="$(git -C "$REPO_ROOT" rev-parse HEAD 2>/dev/null)"; then
      echo "INFO: git HEAD=$git_head"
      local git_branch
      git_branch="$(git -C "$REPO_ROOT" rev-parse --abbrev-ref HEAD 2>/dev/null || echo "unknown")"
      echo "INFO: git branch=$git_branch"
    else
      echo "WARN: git rev-parse HEAD failed (worktree .git target may be outside sandbox)"
    fi

    if [[ $failures -eq 0 ]]; then
      echo "DOCTOR_STATUS=OK"
    else
      echo "DOCTOR_STATUS=FAIL ($failures issue(s))"
    fi
  } 2>&1 | tee "$log_file"

  local rc=0
  if [[ $failures -ne 0 ]]; then
    rc=1
  fi
  record_summary "doctor" "check" "$rc" "$log_file"
  return "$rc"
}

cmd_static() {
  ensure_evidence_dir
  (
    cd "$REPO_ROOT"
    run_step "static" "bun-check" bun run check
    run_step "static" "bun-test" bun test
    run_step "static" "claude-plugin-validate" claude plugin validate .
  )
}

cmd_gh_dry_run() {
  ensure_evidence_dir
  (
    cd "$REPO_ROOT"
    run_step "gh-dry-run" "publish-dry-run" gh skill publish --dry-run .
  )
}

cmd_local_skills() {
  local skill="1natsu-hunk"
  while [[ $# -gt 0 ]]; do
    case "$1" in
      --skill)
        skill="${2:?missing value for --skill}"
        shift 2
        ;;
      *)
        echo "Unknown option for local-skills: $1" >&2
        return 2
        ;;
    esac
  done

  ensure_evidence_dir

  (
    cd "$REPO_ROOT"
    run_step "local-skills" "list" bunx skills add . --list
  )
  assert_no_internal_skills_in_list "$EVIDENCE_DIR/local-skills__list.log" "local-skills" "assert-no-internal"

  local work_dir
  work_dir="$(mktemp -d "$TMP_BASE/agent-skills-verify-skills.XXXXXX")"
  register_cleanup "$work_dir"

  (
    cd "$work_dir"
    run_step "local-skills" "install-project" bunx skills add "$REPO_ROOT" -p -y -a claude-code antigravity --skill "$skill"
  )

  local inspect_log="$EVIDENCE_DIR/local-skills__inspect.log"
  local rc=0
  {
    echo "work_dir=$work_dir"
    echo "skill=$skill"
    find "$work_dir" -maxdepth 4 | sort
    if [[ -f "$work_dir/.agents/skills/$skill/SKILL.md" ]]; then
      echo "OK: canonical SKILL.md present at .agents/skills/$skill/SKILL.md"
    else
      echo "ERROR: missing .agents/skills/$skill/SKILL.md"
      rc=1
    fi
    if [[ -L "$work_dir/.claude/skills/$skill" && -f "$work_dir/.claude/skills/$skill/SKILL.md" ]]; then
      echo "OK: Claude Code symlink valid at .claude/skills/$skill"
    else
      echo "ERROR: missing or broken symlink .claude/skills/$skill"
      rc=1
    fi
  } 2>&1 | tee "$inspect_log"
  record_summary "local-skills" "inspect" "$rc" "$inspect_log"
  return "$rc"
}

cmd_local_claude() {
  local plugin="1natsu-hunk"
  while [[ $# -gt 0 ]]; do
    case "$1" in
      --plugin)
        plugin="${2:?missing value for --plugin}"
        shift 2
        ;;
      *)
        echo "Unknown option for local-claude: $1" >&2
        return 2
        ;;
    esac
  done

  ensure_evidence_dir
  local cfg_dir
  cfg_dir="$(mktemp -d "$TMP_BASE/agent-skills-verify-claude-cfg.XXXXXX")"
  register_cleanup "$cfg_dir"

  run_step "local-claude" "marketplace-add" \
    env CLAUDE_CONFIG_DIR="$cfg_dir" claude plugin marketplace add "$REPO_ROOT"
  run_step "local-claude" "install" \
    env CLAUDE_CONFIG_DIR="$cfg_dir" claude plugin install "${plugin}@1natsu" --scope user
  run_step "local-claude" "details" \
    env CLAUDE_CONFIG_DIR="$cfg_dir" claude plugin details "${plugin}@1natsu"

  local assert_log="$EVIDENCE_DIR/local-claude__assert-details.log"
  local details_clean
  details_clean="$(strip_ansi < "$EVIDENCE_DIR/local-claude__details.log")"
  if [[ -n "$details_clean" ]] && grep -Fq "$plugin" <<< "$details_clean"; then
    echo "OK: claude plugin details contains '$plugin'" > "$assert_log"
    record_summary "local-claude" "assert-details" 0 "$assert_log"
  else
    echo "ERROR: claude plugin details output missing '$plugin'" | tee "$assert_log" >&2
    record_summary "local-claude" "assert-details" 1 "$assert_log"
    return 1
  fi
}

cmd_remote() {
  local ref=""
  local skill="1natsu-hunk"
  local plugin="1natsu-hunk"
  local channel="all"

  while [[ $# -gt 0 ]]; do
    case "$1" in
      --skill)
        skill="${2:?missing value for --skill}"
        shift 2
        ;;
      --plugin)
        plugin="${2:?missing value for --plugin}"
        shift 2
        ;;
      --channel)
        channel="${2:?missing value for --channel}"
        shift 2
        ;;
      -*)
        echo "Unknown option for remote: $1" >&2
        return 2
        ;;
      *)
        if [[ -z "$ref" ]]; then
          ref="$1"
          shift
        else
          echo "Unexpected positional argument for remote: $1" >&2
          return 2
        fi
        ;;
    esac
  done

  if [[ -z "$ref" ]]; then
    echo "ERROR: remote requires <ref> (e.g. main or feat/my-branch)" >&2
    return 2
  fi

  case "$channel" in
    all|skills|claude|apm) ;;
    *)
      echo "ERROR: invalid --channel '$channel' (expected: all|skills|claude|apm)" >&2
      return 2
      ;;
  esac

  ensure_evidence_dir

  if [[ "$channel" == "all" || "$channel" == "skills" ]]; then
    run_step "remote" "skills-list" bunx skills add "1natsu-vacation/agent-skills#${ref}" --list
    assert_no_internal_skills_in_list "$EVIDENCE_DIR/remote__skills-list.log" "remote" "skills-assert-no-internal"
  fi

  if [[ "$channel" == "all" || "$channel" == "claude" ]]; then
    local cfg_dir
    cfg_dir="$(mktemp -d "$TMP_BASE/agent-skills-verify-remote-claude-cfg.XXXXXX")"
    register_cleanup "$cfg_dir"

    run_step "remote" "claude-marketplace-add" \
      env CLAUDE_CONFIG_DIR="$cfg_dir" claude plugin marketplace add "https://github.com/1natsu-vacation/agent-skills.git#${ref}"
    run_step "remote" "claude-install" \
      env CLAUDE_CONFIG_DIR="$cfg_dir" claude plugin install "${plugin}@1natsu" --scope user
    run_step "remote" "claude-details" \
      env CLAUDE_CONFIG_DIR="$cfg_dir" claude plugin details "${plugin}@1natsu"

    local claude_assert_log="$EVIDENCE_DIR/remote__claude-assert-details.log"
    local details_clean
    details_clean="$(strip_ansi < "$EVIDENCE_DIR/remote__claude-details.log")"
    if [[ -n "$details_clean" ]] && grep -Fq "$plugin" <<< "$details_clean"; then
      echo "OK: remote claude plugin details contains '$plugin'" > "$claude_assert_log"
      record_summary "remote" "claude-assert-details" 0 "$claude_assert_log"
    else
      echo "ERROR: remote claude plugin details output missing '$plugin'" | tee "$claude_assert_log" >&2
      record_summary "remote" "claude-assert-details" 1 "$claude_assert_log"
      return 1
    fi
  fi

  if [[ "$channel" == "all" || "$channel" == "apm" ]]; then
    local apm_dir
    apm_dir="$(mktemp -d "$TMP_BASE/agent-skills-verify-remote-apm.XXXXXX")"
    register_cleanup "$apm_dir"

    (
      cd "$apm_dir"
      run_step "remote" "apm-install" apm install "1natsu-vacation/agent-skills#${ref}" --skill "$skill" --target claude
    )

    local apm_inspect_log="$EVIDENCE_DIR/remote__apm-inspect.log"
    local apm_rc=0
    {
      echo "apm_dir=$apm_dir"
      echo "skill=$skill"
      find "$apm_dir" -maxdepth 4 | sort
      if [[ -f "$apm_dir/.claude/skills/$skill/SKILL.md" || -f "$apm_dir/.agents/skills/$skill/SKILL.md" ]]; then
        echo "OK: apm installed SKILL.md for '$skill'"
      else
        echo "ERROR: apm did not install SKILL.md under .claude/skills/$skill or .agents/skills/$skill"
        apm_rc=1
      fi
    } 2>&1 | tee "$apm_inspect_log"
    record_summary "remote" "apm-inspect" "$apm_rc" "$apm_inspect_log"
    if [[ $apm_rc -ne 0 ]]; then
      return "$apm_rc"
    fi
  fi
}

main() {
  local subcmd="${1:-help}"
  shift || true

  case "$subcmd" in
    doctor)
      cmd_doctor "$@"
      ;;
    static)
      cmd_static "$@"
      ;;
    gh-dry-run)
      cmd_gh_dry_run "$@"
      ;;
    local-skills)
      cmd_local_skills "$@"
      ;;
    local-claude)
      cmd_local_claude "$@"
      ;;
    remote)
      cmd_remote "$@"
      ;;
    help|-h|--help)
      usage
      ;;
    *)
      echo "Unknown subcommand: $subcmd" >&2
      usage >&2
      return 2
      ;;
  esac
}

main "$@"
