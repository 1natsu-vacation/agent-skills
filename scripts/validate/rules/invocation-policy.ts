import { readFileSync } from "node:fs";
import path from "node:path";
import { parse } from "yaml";
import type { Diagnostic } from "../types.ts";

function isMapping(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

export function checkInvocationPolicy(
  rootDir: string,
  dirName: string,
  disabled: unknown = false,
): Diagnostic[] {
  const skill = `skills/${dirName}/SKILL.md`;
  const config = `skills/${dirName}/agents/openai.yaml`;
  const errors: Diagnostic[] = [];
  function error(file: string, rule: string, message: string) {
    errors.push({
      severity: "error",
      rule: `invocation-policy/${rule}`,
      file,
      message,
    });
  }

  if (typeof disabled !== "boolean") {
    error(
      skill,
      "invalid-type",
      `disable-model-invocation must be boolean (got ${disabled === null ? "null" : typeof disabled})`,
    );
  }

  let data: unknown = {};
  try {
    data = parse(readFileSync(path.join(rootDir, config), "utf8"), {
      uniqueKeys: true,
    });
  } catch (cause) {
    if ((cause as NodeJS.ErrnoException).code !== "ENOENT") {
      error(config, "invalid-yaml", `Cannot load YAML: ${String(cause)}`);
      return errors;
    }
  }

  if (!isMapping(data)) {
    error(
      config,
      "invalid-structure",
      "Expected a YAML mapping at the document root",
    );
    return errors;
  }
  const { policy = {} } = data;
  if (!isMapping(policy)) {
    error(config, "invalid-structure", "Expected policy to be a mapping");
    return errors;
  }
  const { allow_implicit_invocation: allowed = true } = policy;
  if (typeof allowed !== "boolean") {
    error(
      config,
      "invalid-type",
      `policy.allow_implicit_invocation must be boolean (got ${allowed === null ? "null" : typeof allowed})`,
    );
  } else if (disabled === allowed) {
    error(
      config,
      "mismatch",
      `${skill} has effective disable-model-invocation=${disabled} (default false). ` +
        `Effective policy.allow_implicit_invocation=${allowed} (default true), expected ${!disabled}.`,
    );
  }
  return errors;
}
