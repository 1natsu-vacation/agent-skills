# agent-skills

A personal collection of agent skills for coding agents. Compatible with agents that support the [skills](https://github.com/vercel-labs/skills) ecosystem (Claude Code, Cursor, Cline, and OpenAI Codex).

## Development setup

Use Git, Bun, and Node.js with network access to the npm registry and GitHub. The project's Bun and Node.js versions are in [mise.toml](./mise.toml).

If you use mise, run `mise install` from the checkout root. If your shell does not activate mise, start a shell with the installed tools using `mise exec -- bash`.

After cloning the repository or creating a worktree, run the following from the root of that checkout:

```bash
bun install --frozen-lockfile &&
  bun run setup:skills &&
  test -f .agents/skills/skill-creator/SKILL.md &&
  test -e .claude/skills/skill-creator/SKILL.md &&
  bun run preflight
```

If Flatt returns `401` and installation completes without hitting the rate limit, you can continue. If you hit the rate limit, contact the code owner.

The first command installs development dependencies from `bun.lock`. `bun run setup:skills` restores the external `skill-creator` used for evals from `skills-lock.json`. Git ignores the installed dependencies and skills, so run setup in each new worktree even if the original checkout is already set up.

The file checks verify that `skill-creator` is available in `.agents/skills/` and through the Claude Code link. After the commands pass, start your agent from that checkout root. If an existing session does not discover the restored skill, start a new session from the same directory. See [AGENTS.md](./AGENTS.md) for repository conventions and test commands.

## Skills

| Skill                                                                            | Description                                                                                                                                |
| -------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------ |
| [1natsu-auto-resolve-conflicts](./skills/1natsu-auto-resolve-conflicts/SKILL.md) | Autonomous git conflict resolution guided by commit history, intent preservation, and project validation                                   |
| [1natsu-commit](./skills/1natsu-commit/SKILL.md)                                 | Git commit best practices built around Conventional Commits                                                                                |
| [1natsu-create-pr](./skills/1natsu-create-pr/SKILL.md)                           | GitHub pull request creation with local create-pr skill delegation, PR.md rule injection, draft defaults, and evidence-backed descriptions |
| [1natsu-create-verify](./skills/1natsu-create-verify/SKILL.md)                   | Generates, proves, and delivers a project-local verification skill tailored to the repository's real surfaces                              |
| [1natsu-document-harness](./skills/1natsu-document-harness/SKILL.md)             | Agent-agnostic harness documentation generation, sync, and audit (including read-only memory audit)                                        |
| [1natsu-hunk](./skills/1natsu-hunk/SKILL.md)                                     | (experimental) Connects an agent to a live Hunk review session for local diff review                                                       |
| [1natsu-maintain-verify](./skills/1natsu-maintain-verify/SKILL.md)               | Audits and maintains a project-local verification skill via source checks and live drives without editing product code                     |
| [1natsu-pair-debug](./skills/1natsu-pair-debug/SKILL.md)                         | Collaborative debugging with human-in-the-loop observation                                                                                 |
| [1natsu-pair-resolve-conflicts](./skills/1natsu-pair-resolve-conflicts/SKILL.md) | Collaborative git conflict resolution guided by commit history analysis                                                                    |
| [1natsu-pr-steward](./skills/1natsu-pr-steward/SKILL.md)                         | Autonomous Open PR / Draft PR stewardship covering conflict resolution, review triage, CI fixing, and status reporting                     |
| [1natsu-refactor-prose](./skills/1natsu-refactor-prose/SKILL.md)                 | Zero-base refactoring and restructuring for prose documents and document sets                                                              |
| [1natsu-rethink](./skills/1natsu-rethink/SKILL.md)                               | Reconsider an existing result or plan from its goals, constraints, and current evidence                                                    |
| [1natsu-review](./skills/1natsu-review/SKILL.md)                                 | Read-only fresh-context adversarial code review with base-branch REVIEW.md tamper resistance                                               |
| [1natsu-ship](./skills/1natsu-ship/SKILL.md)                                     | Explicit-only shipping orchestrator chaining verification, review, commit, PR creation, stewardship, and optional auto-merge               |
| [1natsu-verify](./skills/1natsu-verify/SKILL.md)                                 | Evidence-backed change verification prioritizing project-local verify skills and cheap-to-heavy checks                                     |

## Installation

All four installers pull from this repository. They differ mainly in the **default source** they fetch from and how skills are grouped.

| Installer          | Default source            | Notes                                        |
| ------------------ | ------------------------- | -------------------------------------------- |
| `gh skill install` | Latest GitHub Release tag | Requires gh CLI v2.90.0+                     |
| Vercel `skills`    | `main` branch             | Uses `npx` or `bunx`                         |
| `apm`              | `main` branch             | Supports `#vX.Y.Z` tag pinning and `--skill` |
| Claude Code plugin | `main` branch             | Installs by plugin group (namespaced)        |

### gh CLI (`gh skill install`)

Fetches from the latest GitHub Release tag published with `gh skill publish` (requires gh CLI v2.90.0+):

```bash
gh skill install 1natsu-vacation/agent-skills
```

### Vercel `skills`

Fetches from the default branch (`main`):

```bash
npx skills add 1natsu-vacation/agent-skills -g
# or
bunx skills add 1natsu-vacation/agent-skills -g
```

### apm

Fetches from `main` by default, and supports tag pinning via `#vX.Y.Z`. Add `-g` to install in global/user scope.

Install the entire collection:

```bash
apm install 1natsu-vacation/agent-skills
```

Install a single skill:

```bash
apm install 1natsu-vacation/agent-skills --skill 1natsu-<skill-name>
```

Pin a skill to a release tag:

```bash
apm install 1natsu-vacation/agent-skills#v0.1.0 --skill 1natsu-<skill-name>
```

### Claude Code plugin

Fetches from `main`. Skills are grouped into plugins so you can install only what you need:

```bash
/plugin marketplace add 1natsu-vacation/agent-skills
/plugin install 1natsu-commit@1natsu
```

Plugin skills are namespaced by their plugin name. For example, `1natsu-commit` is invoked as `/1natsu-commit:1natsu-commit`, while the other channels keep the plain `/1natsu-commit` form.

| Plugin                    | Skills                                                                                                                                     |
| ------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------ |
| `1natsu-commit`           | `1natsu-commit`                                                                                                                            |
| `1natsu-conflicts`        | `1natsu-auto-resolve-conflicts`, `1natsu-pair-resolve-conflicts`                                                                           |
| `1natsu-document-harness` | `1natsu-document-harness`                                                                                                                  |
| `1natsu-debug`            | `1natsu-pair-debug`                                                                                                                        |
| `1natsu-refactor`         | `1natsu-refactor-prose`, `1natsu-rethink`                                                                                                  |
| `1natsu-hunk`             | `1natsu-hunk` (experimental)                                                                                                               |
| `1natsu-ship`             | `1natsu-ship`, `1natsu-review`, `1natsu-verify`, `1natsu-create-verify`, `1natsu-maintain-verify`, `1natsu-create-pr`, `1natsu-pr-steward` |

## Structure

```text
skills/
└── 1natsu-<skill-name>/
    ├── SKILL.md
    └── references/   # optional supporting references
```

Every skill uses the `1natsu-` prefix to prevent naming collisions with other skill packages.

## License

[MIT](./LICENSE)
