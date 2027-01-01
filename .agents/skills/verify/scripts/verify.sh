#!/usr/bin/env bash
set -euo pipefail

SCRIPT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
DEFAULT_REPO_ROOT="$(cd "$SCRIPT_DIR/../../../.." && pwd)"
REPO_ROOT="${VERIFY_REPO_ROOT:-$DEFAULT_REPO_ROOT}"
REPO_ROOT="$(cd "$REPO_ROOT" && pwd)"

TMP_BASE="${TMPDIR:-/tmp}"
TMP_BASE="${TMP_BASE%/}"

CLEANUP_PATHS=()
EVIDENCE_DIR=""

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
  if [[ -n "$EVIDENCE_DIR" ]]; then
    echo "EVIDENCE_DIR=$EVIDENCE_DIR"
  fi
  exit "$rc"
}

on_sigint() {
  exit 130
}

on_sigterm() {
  exit 143
}

trap cleanup EXIT
trap on_sigint INT
trap on_sigterm TERM

ensure_evidence_dir() {
  local subcmd="${1:-run}"
  if [[ -n "$EVIDENCE_DIR" ]]; then
    return 0
  fi

  local evidence_base="${VERIFY_EVIDENCE_DIR:-$TMP_BASE/agent-skills-verify-evidence}"
  mkdir -p "$evidence_base"
  evidence_base="$(cd "$evidence_base" && pwd)"

  local run_id
  run_id="$(date +%Y%m%dT%H%M%S)-$$-${subcmd}"
  EVIDENCE_DIR="$evidence_base/$run_id"
  mkdir -p "$EVIDENCE_DIR"

  local summary_file="$EVIDENCE_DIR/summary.tsv"
  printf "timestamp\tsubcommand\tstep\texit_code\tlog_file\n" > "$summary_file"

  local meta_file="$EVIDENCE_DIR/meta.txt"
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
    echo "run_id=$run_id"
    echo "subcommand=$subcmd"
    echo "repo_root=$REPO_ROOT"
    echo "head_sha=$head_sha"
    echo "working_tree=$dirty_status"
  } > "$meta_file"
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
  local statuses=()
  local cmd_rc=0
  local tee_rc=0
  local effective_rc=0

  echo "==> [$subcmd:$step] $*"
  set +e
  "$@" 2>&1 | tee "$log_file"
  statuses=("${PIPESTATUS[@]}")
  set -e

  cmd_rc="${statuses[0]:-1}"
  tee_rc="${statuses[1]:-0}"
  if [[ $cmd_rc -ne 0 ]]; then
    effective_rc="$cmd_rc"
  elif [[ $tee_rc -ne 0 ]]; then
    effective_rc="$tee_rc"
  fi

  record_summary "$subcmd" "$step" "$effective_rc" "$log_file"
  if [[ $effective_rc -ne 0 ]]; then
    if [[ $cmd_rc -eq 0 && $tee_rc -ne 0 ]]; then
      echo "FAIL [$subcmd:$step] tee write failed exit=$tee_rc (log: $log_file)" >&2
    else
      echo "FAIL [$subcmd:$step] exit=$effective_rc (log: $log_file)" >&2
    fi
    return "$effective_rc"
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
    } > "$check_log"
    cat "$check_log" >&2
    record_summary "$subcmd" "$step" 1 "$check_log"
    return 1
  fi

  echo "OK: No internal skills exposed in skills --list output" > "$check_log"
  record_summary "$subcmd" "$step" 0 "$check_log"
  return 0
}

verify_bundled_scripts() {
  local work_dir="$1"
  local installed_dir="$2"
  local source_skill_dir="${3:-}"
  local vrc=0

  if [[ -n "$source_skill_dir" && -d "$source_skill_dir/scripts" ]]; then
    local src_files="" src_file rel
    if ! src_files="$(find "$source_skill_dir/scripts" -type f | sort)"; then
      echo "ERROR: failed to enumerate source scripts under $source_skill_dir/scripts"
      vrc=1
    elif [[ -n "$src_files" ]]; then
      while IFS= read -r src_file; do
        [[ -z "$src_file" ]] && continue
        rel="${src_file#"$source_skill_dir/"}"
        if [[ -f "$installed_dir/$rel" ]]; then
          if cmp -s "$src_file" "$installed_dir/$rel"; then
            echo "OK: bundled script matches source: $rel"
          else
            echo "ERROR: bundled script content mismatch: $rel"
            vrc=1
          fi
          if [[ -x "$src_file" && ! -x "$installed_dir/$rel" ]]; then
            echo "ERROR: executable bit lost on installed script: $rel"
            vrc=1
          fi
        else
          echo "ERROR: missing bundled script in installed skill: $rel"
          vrc=1
        fi
      done <<< "$src_files"
    fi
  fi

  if [[ -d "$installed_dir/scripts" ]]; then
    local inst_files="" inst_file rel_inst smoke_out
    local js_ts_count=0
    local js_ts_exec_count=0
    if ! inst_files="$(find "$installed_dir/scripts" -type f | sort)"; then
      echo "ERROR: failed to enumerate installed scripts under $installed_dir/scripts"
      vrc=1
    elif [[ -n "$inst_files" ]]; then
      while IFS= read -r inst_file; do
        [[ -z "$inst_file" ]] && continue
        rel_inst="${inst_file#"$installed_dir/"}"
        case "$inst_file" in
          *.d.ts)
            ;;
          *.ts|*.mts|*.mjs|*.js)
            js_ts_count=$((js_ts_count + 1))
            if [[ ! -x "$inst_file" ]]; then
              continue
            fi
            js_ts_exec_count=$((js_ts_exec_count + 1))
            if smoke_out="$(cd "$work_dir" && bun "$inst_file" --help 2>&1)"; then
              echo "OK: bun $rel_inst --help succeeded"
            else
              echo "ERROR: bun $rel_inst --help failed"
              [[ -n "$smoke_out" ]] && printf '%s\n' "$smoke_out"
              vrc=1
            fi
            if command -v node >/dev/null 2>&1; then
              if smoke_out="$(cd "$work_dir" && node "$inst_file" --help 2>&1)"; then
                echo "OK: node $rel_inst --help succeeded"
              else
                echo "ERROR: node $rel_inst --help failed"
                [[ -n "$smoke_out" ]] && printf '%s\n' "$smoke_out"
                vrc=1
              fi
            else
              echo "ERROR: node is required to verify bundled JS/TS entrypoint: $rel_inst"
              vrc=1
            fi
            ;;
          *.sh)
            if [[ ! -x "$inst_file" ]]; then
              echo "ERROR: shell script missing +x: $rel_inst"
              vrc=1
            elif smoke_out="$(bash -n "$inst_file" 2>&1)"; then
              echo "OK: bash -n $rel_inst succeeded (+x)"
            else
              echo "ERROR: bash -n $rel_inst failed"
              [[ -n "$smoke_out" ]] && printf '%s\n' "$smoke_out"
              vrc=1
            fi
            ;;
        esac
      done <<< "$inst_files"
    fi
    if [[ $js_ts_count -gt 0 && $js_ts_exec_count -eq 0 ]]; then
      echo "ERROR: scripts/ contains JS/TS file(s) but no executable (+x) JS/TS entrypoint was verified"
      vrc=1
    fi
  fi

  return "$vrc"
}

inspect_skills_placement() {
  local subcmd="$1"
  local step="$2"
  local work_dir="$3"
  local skill="$4"
  local source_skill_dir="${5:-}"
  local installed_dir="$work_dir/.agents/skills/$skill"
  local inspect_log="$EVIDENCE_DIR/${subcmd}__${step}.log"
  local rc=0

  {
    echo "work_dir=$work_dir"
    echo "skill=$skill"
    find "$work_dir" -maxdepth 5 | sort
    if [[ -f "$installed_dir/SKILL.md" ]]; then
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

    local forbidden_files=""
    if [[ -d "$installed_dir" ]]; then
      forbidden_files="$(find "$installed_dir" \( \
        -name 'node_modules' -o \
        -name 'tsconfig.json' -o \
        -name '*.test.*' -o \
        -name '*.spec.*' \
      \) 2>/dev/null | sort || true)"
    fi
    if [[ -n "$forbidden_files" ]]; then
      echo "ERROR: forbidden dev/test artifact(s) found in installed skill:"
      echo "$forbidden_files"
      rc=1
    else
      echo "OK: no forbidden dev/test artifacts in installed skill"
    fi

    if ! verify_bundled_scripts "$work_dir" "$installed_dir" "$source_skill_dir"; then
      rc=1
    fi
  } > "$inspect_log" 2>&1

  cat "$inspect_log"
  record_summary "$subcmd" "$step" "$rc" "$inspect_log"
  return "$rc"
}

assert_claude_plugin_details() {
  local subcmd="$1"
  local step="$2"
  local plugin="$3"
  local details_log="$4"
  local manifest_path="$5"
  local assert_log="$EVIDENCE_DIR/${subcmd}__${step}.log"
  local rc=0

  local details_clean
  details_clean="$(strip_ansi < "$details_log")"

  set +e
  DETAILS_CLEAN="$details_clean" bun -e '
    import { readFileSync } from "node:fs";
    import path from "node:path";

    const [pluginName, manifestPath] = process.argv.slice(1);
    const detailsRaw = process.env.DETAILS_CLEAN ?? "";
    const normalizedDetails = detailsRaw.replace(/\s+/g, " ").trim();
    if (!normalizedDetails) {
      console.error("ERROR: claude plugin details output is empty");
      process.exit(1);
    }

    const manifest = JSON.parse(readFileSync(manifestPath, "utf8"));
    const entry = (manifest.plugins ?? []).find((p) => p.name === pluginName);
    if (!entry) {
      console.error(`ERROR: plugin "${pluginName}" not found in ${manifestPath}`);
      process.exit(1);
    }

    const errors = [];
    if (!normalizedDetails.includes(pluginName)) {
      errors.push(`missing plugin name "${pluginName}"`);
    }

    const expectedDesc = String(entry.description ?? "").replace(/\s+/g, " ").trim();
    if (!expectedDesc) {
      errors.push(`manifest plugin "${pluginName}" has empty description`);
    } else if (!normalizedDetails.includes(expectedDesc)) {
      errors.push(`missing expected description "${expectedDesc}"`);
    }

    const expectedSkills = (entry.skills ?? []).map((s) => path.posix.basename(s));
    if (expectedSkills.length === 0) {
      errors.push(`manifest plugin "${pluginName}" defines no skills`);
    }
    for (const skillName of expectedSkills) {
      if (!normalizedDetails.includes(skillName)) {
        errors.push(`missing expected skill "${skillName}" in component inventory`);
      }
    }

    if (errors.length > 0) {
      for (const err of errors) {
        console.error(`ERROR: ${err}`);
      }
      process.exit(1);
    }

    console.log(
      `OK: claude plugin details verified plugin="${pluginName}", description, and skills=[${expectedSkills.join(", ")}]`,
    );
  ' "$plugin" "$manifest_path" > "$assert_log" 2>&1
  rc=$?
  set -e

  cat "$assert_log"
  record_summary "$subcmd" "$step" "$rc" "$assert_log"
  return "$rc"
}

usage() {
  cat <<'EOF'
Usage: bun run verify <subcommand> [options]

Subcommands:
  doctor
      Read-only environment, repository, CLI, and TMPDIR check.
  static
      Run cheap deterministic checks: bun run preflight, claude plugin validate .
  gh-dry-run
      Run gh skill publish --dry-run . (may require unsandboxed execution for gh config).
  local-skills [--skill <name>]
      Verify Vercel skills --list (no internal exposure) and isolated -p install (default: 1natsu-pr-steward).
  local-claude [--plugin <name>]
      Verify Claude Code plugin marketplace add/install/details in isolated CLAUDE_CONFIG_DIR (default: 1natsu-ship).
  remote <ref> [--skill <name>] [--plugin <name>] [--channel all|skills|claude|apm] [--allow-head-mismatch]
      Verify pushed branch/tag #<ref> across Vercel skills, Claude Code plugin, and apm (defaults: 1natsu-pr-steward / 1natsu-ship).
      Resolves remote ref SHA and enforces match with local HEAD unless --allow-head-mismatch is set.
  help
      Show this help message.

Environment variables:
  VERIFY_REPO_ROOT      Override target repository root (used for isolated fail tests).
  VERIFY_EVIDENCE_DIR   Override base evidence directory (each invocation writes to <dir>/<run-id>/).
EOF
}

cmd_doctor() {
  ensure_evidence_dir "doctor"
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
    for tool in bun node claude gh apm; do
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
    if command -v node >/dev/null 2>&1; then
      echo "INFO: node $(node --version 2>&1 || true)"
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
  } > "$log_file" 2>&1

  cat "$log_file"
  local rc=0
  if [[ $failures -ne 0 ]]; then
    rc=1
  fi
  record_summary "doctor" "check" "$rc" "$log_file"
  return "$rc"
}

cmd_static() {
  ensure_evidence_dir "static"
  local cfg_dir
  cfg_dir="$(mktemp -d "$TMP_BASE/agent-skills-verify-claude-cfg.XXXXXX")"
  register_cleanup "$cfg_dir"
  (
    cd "$REPO_ROOT"
    run_step "static" "preflight" bun run preflight
    run_step "static" "claude-plugin-validate" env CLAUDE_CONFIG_DIR="$cfg_dir" claude plugin validate .
  )
}

cmd_gh_dry_run() {
  ensure_evidence_dir "gh-dry-run"
  (
    cd "$REPO_ROOT"
    run_step "gh-dry-run" "publish-dry-run" gh skill publish --dry-run .
  )
}

cmd_local_skills() {
  local skill="1natsu-pr-steward"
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

  ensure_evidence_dir "local-skills"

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

  inspect_skills_placement "local-skills" "inspect" "$work_dir" "$skill" "$REPO_ROOT/skills/$skill"
}

cmd_local_claude() {
  local plugin="1natsu-ship"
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

  ensure_evidence_dir "local-claude"
  local cfg_dir
  cfg_dir="$(mktemp -d "$TMP_BASE/agent-skills-verify-claude-cfg.XXXXXX")"
  register_cleanup "$cfg_dir"

  run_step "local-claude" "marketplace-add" \
    env CLAUDE_CONFIG_DIR="$cfg_dir" claude plugin marketplace add "$REPO_ROOT"
  run_step "local-claude" "install" \
    env CLAUDE_CONFIG_DIR="$cfg_dir" claude plugin install "${plugin}@1natsu" --scope user
  run_step "local-claude" "details" \
    env CLAUDE_CONFIG_DIR="$cfg_dir" claude plugin details "${plugin}@1natsu"

  assert_claude_plugin_details "local-claude" "assert-details" "$plugin" \
    "$EVIDENCE_DIR/local-claude__details.log" "$REPO_ROOT/.claude-plugin/marketplace.json"
}

resolve_remote_ref_sha() {
  local ref="$1"
  local allow_head_mismatch="$2"
  local remote_url="https://github.com/1natsu-vacation/agent-skills.git"

  run_step "remote" "resolve-ref" \
    git ls-remote "$remote_url" "refs/heads/${ref}" "refs/tags/${ref}" "refs/tags/${ref}^{}"

  local check_log="$EVIDENCE_DIR/remote__assert-ref.log"
  local ls_log="$EVIDENCE_DIR/remote__resolve-ref.log"
  local resolved_pair=""
  local branch_sha=""
  local tag_sha=""
  local remote_sha=""

  resolved_pair="$(awk -v ref="$ref" '
    $2 == ("refs/tags/" ref "^{}") { peeled = $1 }
    $2 == ("refs/tags/" ref) { tag = $1 }
    $2 == ("refs/heads/" ref) { head = $1 }
    END {
      t = (peeled != "") ? peeled : tag
      printf "%s:%s\n", head, t
    }
  ' "$ls_log")"
  branch_sha="${resolved_pair%%:*}"
  tag_sha="${resolved_pair#*:}"

  if [[ -n "$branch_sha" && -z "$tag_sha" ]]; then
    remote_sha="$branch_sha"
  elif [[ -n "$tag_sha" && -z "$branch_sha" ]]; then
    remote_sha="$tag_sha"
  fi

  local local_head=""
  local_head="$(git -C "$REPO_ROOT" rev-parse HEAD 2>/dev/null || true)"

  local rc=0
  {
    echo "remote_ref=$ref"
    echo "branch_sha=${branch_sha:-none}"
    echo "tag_sha=${tag_sha:-none}"
    echo "remote_sha=${remote_sha:-missing}"
    echo "local_head=${local_head:-unavailable}"
    if [[ -n "$branch_sha" && -n "$tag_sha" ]]; then
      echo "ERROR: ambiguous ref '$ref' matches both branch ($branch_sha) and tag ($tag_sha)"
      rc=1
    elif [[ -z "$remote_sha" ]]; then
      echo "ERROR: ref '$ref' was not found on $remote_url"
      rc=1
    elif [[ -n "$local_head" && "$remote_sha" != "$local_head" ]]; then
      if [[ "$allow_head_mismatch" -eq 1 ]]; then
        echo "WARN: remote ref '$ref' ($remote_sha) differs from local HEAD ($local_head); continuing due to --allow-head-mismatch"
      else
        echo "ERROR: remote ref '$ref' ($remote_sha) does not match local HEAD ($local_head). Push local commits or pass --allow-head-mismatch."
        rc=1
      fi
    else
      echo "OK: remote ref '$ref' resolved to $remote_sha"
    fi
  } > "$check_log" 2>&1

  cat "$check_log"
  {
    echo "remote_ref=$ref"
    echo "remote_sha=${remote_sha:-missing}"
  } >> "$EVIDENCE_DIR/meta.txt"
  record_summary "remote" "assert-ref" "$rc" "$check_log"
  return "$rc"
}

cmd_remote() {
  local ref=""
  local skill="1natsu-pr-steward"
  local plugin="1natsu-ship"
  local channel="all"
  local allow_head_mismatch=0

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
      --allow-head-mismatch)
        allow_head_mismatch=1
        shift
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

  ensure_evidence_dir "remote"
  resolve_remote_ref_sha "$ref" "$allow_head_mismatch"

  if [[ "$channel" == "all" || "$channel" == "skills" ]]; then
    run_step "remote" "skills-list" bunx skills add "1natsu-vacation/agent-skills#${ref}" --list
    assert_no_internal_skills_in_list "$EVIDENCE_DIR/remote__skills-list.log" "remote" "skills-assert-no-internal"

    local skills_work_dir
    skills_work_dir="$(mktemp -d "$TMP_BASE/agent-skills-verify-remote-skills.XXXXXX")"
    register_cleanup "$skills_work_dir"

    (
      cd "$skills_work_dir"
      run_step "remote" "skills-install-project" \
        bunx skills add "1natsu-vacation/agent-skills#${ref}" -p -y -a claude-code antigravity --skill "$skill"
    )
    if [[ "$allow_head_mismatch" -eq 0 ]]; then
      inspect_skills_placement "remote" "skills-inspect" "$skills_work_dir" "$skill" "$REPO_ROOT/skills/$skill"
    else
      inspect_skills_placement "remote" "skills-inspect" "$skills_work_dir" "$skill"
    fi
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

    local remote_manifest
    remote_manifest="$(find "$cfg_dir" -path '*/.claude-plugin/marketplace.json' 2>/dev/null | head -n 1 || true)"
    if [[ -z "$remote_manifest" || ! -f "$remote_manifest" ]]; then
      local claude_assert_log="$EVIDENCE_DIR/remote__claude-assert-details.log"
      echo "ERROR: failed to locate fetched .claude-plugin/marketplace.json under $cfg_dir" > "$claude_assert_log"
      cat "$claude_assert_log" >&2
      record_summary "remote" "claude-assert-details" 1 "$claude_assert_log"
      return 1
    fi
    assert_claude_plugin_details "remote" "claude-assert-details" "$plugin" \
      "$EVIDENCE_DIR/remote__claude-details.log" "$remote_manifest"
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
      if [[ -f "$apm_dir/.claude/skills/$skill/SKILL.md" ]]; then
        echo "OK: apm installed SKILL.md for '$skill'"
      else
        echo "ERROR: apm did not install SKILL.md under .claude/skills/$skill"
        apm_rc=1
      fi
      if [[ -d "$apm_dir/.claude/skills/$skill" ]]; then
        local apm_forbidden=""
        apm_forbidden="$(find "$apm_dir/.claude/skills/$skill" \( \
          -name 'node_modules' -o \
          -name 'tsconfig.json' -o \
          -name '*.test.*' -o \
          -name '*.spec.*' \
        \) 2>/dev/null | sort || true)"
        if [[ -n "$apm_forbidden" ]]; then
          echo "ERROR: forbidden dev/test artifact(s) found in apm-installed skill:"
          echo "$apm_forbidden"
          apm_rc=1
        fi
        local apm_src=""
        if [[ "$allow_head_mismatch" -eq 0 ]]; then
          apm_src="$REPO_ROOT/skills/$skill"
        fi
        if ! verify_bundled_scripts "$apm_dir" "$apm_dir/.claude/skills/$skill" "$apm_src"; then
          apm_rc=1
        fi
      fi
    } > "$apm_inspect_log" 2>&1

    cat "$apm_inspect_log"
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
