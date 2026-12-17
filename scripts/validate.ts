import path from "node:path";
import { formatDiagnostics, validateRepo } from "./validate/index.ts";

export {
  DEFAULT_CLAUDE_TERMS_ALLOWLIST,
  DEFAULT_MAX_SKILL_LINES,
  formatDiagnostics,
  validateRepo,
} from "./validate/index.ts";
export type {
  Diagnostic,
  Severity,
  ValidateOptions,
  ValidateResult,
} from "./validate/types.ts";

if (import.meta.main) {
  const targetDir = process.argv[2]
    ? path.resolve(process.argv[2])
    : process.cwd();
  const result = validateRepo(targetDir);
  console.log(formatDiagnostics(result));
  if (result.errors.length > 0) {
    process.exit(1);
  }
}
