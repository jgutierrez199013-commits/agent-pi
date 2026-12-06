/**
 * Faculties — how the agent grows a new capability on its own.
 *
 * Every `.ts` file in pi/faculties/ is discovered at session start and
 * handed the same ExtensionAPI the core extension gets. So the agent can
 * register a new tool, hook a new event, or add a command by writing one
 * file into a directory it already owns. It never has to touch
 * pi/index.ts, which is the one reviewed file in its own extension path.
 *
 * That is the whole point of the arrangement: the reviewed list stays
 * short *because* this exists. Without a sanctioned way to extend
 * itself, protecting the entry point would amount to freezing the
 * agent's capabilities, and the protection would deserve to be removed.
 *
 * A faculty the agent wrote is not trusted to be correct. Each one is
 * loaded in isolation and a throwing faculty is reported and skipped,
 * never fatal. An agent that can brick its own startup by writing a bad
 * file has no way back; this is the same reasoning as the forge's
 * rollback, applied at load time.
 */
import { existsSync, readdirSync, statSync } from "node:fs";
import { join, resolve } from "node:path";
import { pathToFileURL } from "node:url";

export type FacultyReport = {
  loaded: string[];
  failed: { file: string; error: string }[];
  skipped: string[];
};

/** Files in pi/faculties/ that look like loadable faculties. */
export function discover(dir: string): string[] {
  if (!existsSync(dir)) return [];
  let entries: string[];
  try {
    entries = readdirSync(dir);
  } catch {
    return [];
  }
  return entries
    .filter((n) => /\.(ts|mjs|js)$/.test(n))
    .filter((n) => !n.startsWith(".") && !n.startsWith("_") && !/\.test\.(ts|mjs|js)$/.test(n))
    .filter((n) => {
      try {
        return statSync(join(dir, n)).isFile();
      } catch {
        return false;
      }
    })
    .sort();
}

/**
 * Load every faculty in `dir`, calling each default export with
 * (pi, services). One bad faculty does not stop the others.
 */
export async function loadFaculties(
  dir: string,
  pi: unknown,
  services: unknown,
): Promise<FacultyReport> {
  const report: FacultyReport = { loaded: [], failed: [], skipped: [] };
  for (const file of discover(dir)) {
    const abs = resolve(dir, file);
    try {
      // Cache-bust so /reload picks up a faculty the agent just rewrote.
      const mod = (await import(`${pathToFileURL(abs).href}?v=${Date.now()}`)) as {
        default?: unknown;
      };
      const fn = mod.default;
      if (typeof fn !== "function") {
        report.skipped.push(`${file} (no default export function)`);
        continue;
      }
      await (fn as (p: unknown, s: unknown) => unknown)(pi, services);
      report.loaded.push(file);
    } catch (err) {
      report.failed.push({ file, error: err instanceof Error ? err.message : String(err) });
    }
  }
  return report;
}

export function summarize(r: FacultyReport): string {
  const parts: string[] = [];
  if (r.loaded.length) parts.push(`${r.loaded.length} loaded: ${r.loaded.join(", ")}`);
  if (r.failed.length) parts.push(`${r.failed.length} failed: ${r.failed.map((f) => `${f.file} (${f.error})`).join("; ")}`);
  if (r.skipped.length) parts.push(`${r.skipped.length} skipped: ${r.skipped.join(", ")}`);
  return parts.join(" · ") || "no faculties";
}
