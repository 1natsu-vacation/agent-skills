import { afterEach, describe, expect, it } from "bun:test";
import {
  copyFileSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from "node:fs";
import os from "node:os";
import path from "node:path";

const REPO_ROOT = path.resolve(import.meta.dir, "..");
const tempDirs: string[] = [];

afterEach(() => {
  while (tempDirs.length > 0) {
    const dir = tempDirs.pop();
    if (dir) {
      rmSync(dir, { recursive: true, force: true });
    }
  }
});

interface PackageJsonShape {
  scripts: Record<string, string>;
}

interface BunfigShape {
  fmt?: {
    ignorePatterns?: string[];
  };
  test?: {
    pathIgnorePatterns?: string[];
  };
}

interface OxlintShape {
  ignorePatterns?: string[];
}

interface TsconfigShape {
  include?: string[];
  exclude?: string[];
}

function readJson<T>(relPath: string): T {
  const raw = readFileSync(path.join(REPO_ROOT, relPath), "utf8");
  return JSON.parse(raw) as T;
}

function createTempProjectWithRealConfigs(
  files: Record<string, string>,
): string {
  const dir = mkdtempSync(
    path.join(os.tmpdir(), "agent-skills-quality-contract-"),
  );
  tempDirs.push(dir);

  const configFiles = [
    "package.json",
    "bunfig.toml",
    ".oxlintrc.json",
    "tsconfig.json",
    "tsconfig.scripts.json",
    ".textlintignore",
    ".textlintrc.json",
  ];
  for (const rel of configFiles) {
    copyFileSync(path.join(REPO_ROOT, rel), path.join(dir, rel));
  }

  symlinkSync(
    path.join(REPO_ROOT, "node_modules"),
    path.join(dir, "node_modules"),
    process.platform === "win32" ? "junction" : "dir",
  );

  for (const [relPath, content] of Object.entries(files)) {
    const absPath = path.join(dir, relPath);
    mkdirSync(path.dirname(absPath), { recursive: true });
    writeFileSync(absPath, content, "utf8");
  }

  return dir;
}

function runCmd(
  cmd: string[],
  cwd: string,
): { exitCode: number | null; output: string } {
  const proc = Bun.spawnSync({
    cmd,
    cwd,
    stdout: "pipe",
    stderr: "pipe",
  });
  const stdout = new TextDecoder().decode(proc.stdout);
  const stderr = new TextDecoder().decode(proc.stderr);
  return {
    exitCode: proc.exitCode,
    output: `${stdout}\n${stderr}`.trim(),
  };
}

describe("repo quality architecture contract", () => {
  it("avoids per-skill hardcoding and Bun built-in shadowing in package.json and tsconfigs", () => {
    const pkg = readJson<PackageJsonShape>("package.json");
    const rootTs = readJson<TsconfigShape>("tsconfig.json");
    const scriptsTs = readJson<TsconfigShape>("tsconfig.scripts.json");

    expect(pkg.scripts).not.toHaveProperty("check");
    expect(pkg.scripts).not.toHaveProperty("fmt");

    for (const [name, cmd] of Object.entries(pkg.scripts)) {
      expect(cmd, `script ${name} must not require --no-script`).not.toContain(
        "--no-script",
      );
      expect(cmd, `script ${name} must not hardcode watch-pr`).not.toContain(
        "watch-pr",
      );
      expect(
        cmd,
        `script ${name} must not hardcode 1natsu-pr-steward`,
      ).not.toContain("1natsu-pr-steward");
    }

    const serializedTsconfigs = JSON.stringify([rootTs, scriptsTs]);
    expect(serializedTsconfigs).not.toContain("watch-pr");
    expect(serializedTsconfigs).not.toContain("1natsu-pr-steward");
    expect(scriptsTs.include).toContain("skills/*/scripts/**/*.ts");
    expect(scriptsTs.include).toContain("skills/*/scripts/**/*.mts");
  });

  it("unifies exclusion boundaries across bunfig.toml, .oxlintrc.json, and .textlintignore", () => {
    const bunfigRaw = readFileSync(path.join(REPO_ROOT, "bunfig.toml"), "utf8");
    const bunfig = Bun.TOML.parse(bunfigRaw) as BunfigShape;
    const oxlint = readJson<OxlintShape>(".oxlintrc.json");
    const textlintIgnore = readFileSync(
      path.join(REPO_ROOT, ".textlintignore"),
      "utf8",
    );

    const fmtIgnores = bunfig.fmt?.ignorePatterns ?? [];
    const testIgnores = bunfig.test?.pathIgnorePatterns ?? [];
    const oxlintIgnores = oxlint.ignorePatterns ?? [];

    for (const requiredPrefix of [
      "eval-fixtures/",
      "skills/*-workspace/",
      ".claude/",
    ]) {
      expect(
        fmtIgnores.some((p) => p.startsWith(requiredPrefix)),
        `bunfig [fmt] missing ${requiredPrefix}`,
      ).toBe(true);
      expect(
        testIgnores.some((p) => p.startsWith(requiredPrefix)),
        `bunfig [test] missing ${requiredPrefix}`,
      ).toBe(true);
      expect(
        oxlintIgnores.some((p) => p.startsWith(requiredPrefix)),
        `.oxlintrc.json missing ${requiredPrefix}`,
      ).toBe(true);
    }

    expect(textlintIgnore).toContain("eval-fixtures/**");
    expect(textlintIgnore).toContain("skills/*-workspace/**");
    expect(textlintIgnore).toContain(".claude/**");
  });

  it("automatically checks new skill scripts and enforces Node-only portability", () => {
    const validDir = createTempProjectWithRealConfigs({
      "skills/1natsu-dummy/scripts/ok.mts":
        'export const greeting: string = "hello";\n',
      "tests/ok.test.ts":
        'import { expect, it } from "bun:test";\nit("passes", () => {\n  expect(1).toBe(1);\n});\n',
    });

    const tsScriptsOk = runCmd(
      ["bun", "check", "-p", "tsconfig.scripts.json"],
      validDir,
    );
    expect(tsScriptsOk.exitCode, tsScriptsOk.output).toBe(0);

    const oxlintBin = path.join(REPO_ROOT, "node_modules/.bin/oxlint");
    const lintOk = runCmd([oxlintBin], validDir);
    expect(lintOk.exitCode, lintOk.output).toBe(0);

    const fmtOk = runCmd(["bun", "fmt", "--check"], validDir);
    expect(fmtOk.exitCode, fmtOk.output).toBe(0);

    const bunOnlyDir = createTempProjectWithRealConfigs({
      "skills/1natsu-dummy/scripts/bun-only.mts":
        "export const runtimeVersion = Bun.version;\n",
    });

    const tsScriptsFail = runCmd(
      ["bun", "check", "-p", "tsconfig.scripts.json"],
      bunOnlyDir,
    );
    expect(tsScriptsFail.exitCode, tsScriptsFail.output).not.toBeNull();
    expect(tsScriptsFail.exitCode, tsScriptsFail.output).not.toBe(0);
  });

  it("ignores tests in *-workspace and lint/fmt failures inside excluded regions", () => {
    const dir = createTempProjectWithRealConfigs({
      "tests/ok.test.ts":
        'import { expect, it } from "bun:test";\nit("passes", () => {\n  expect(1).toBe(1);\n});\n',
      "skills/1natsu-dummy-workspace/broken.test.ts":
        'import { expect, it } from "bun:test";\nit("fails", () => { expect(1).toBe(2); });\n',
      "eval-fixtures/bad.ts": "var unused=1;if(unused){console.log(unused)}\n",
      ".claude/bad.ts": "var unused=2;if(unused){console.log(unused)}\n",
    });

    const testResult = runCmd(["bun", "test"], dir);
    expect(testResult.exitCode, testResult.output).toBe(0);
    expect(testResult.output).toContain("1 pass");

    const oxlintBin = path.join(REPO_ROOT, "node_modules/.bin/oxlint");
    const lintResult = runCmd([oxlintBin], dir);
    expect(lintResult.exitCode, lintResult.output).toBe(0);

    const fmtResult = runCmd(["bun", "fmt", "--check"], dir);
    expect(fmtResult.exitCode, fmtResult.output).toBe(0);
  });
});
