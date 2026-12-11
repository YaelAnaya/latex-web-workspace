/**
 * Preamble scan of the active buffer (TRD §7): which packages are already
 * loaded, so builders can warn about missing ones. Deliberately simple — it
 * does not follow \input or class-provided packages.
 */

export interface PreambleInfo {
  /** A \documentclass was found: the buffer is a root file whose preamble we can trust. */
  known: boolean;
  packages: ReadonlySet<string>;
}

export interface PackageRequirement {
  /** Package the user should load. */
  package: string;
  /** Any of these loaded packages satisfies the requirement. */
  satisfiedBy: readonly string[];
}

export interface MissingPackage {
  package: string;
}

const COMMENT = /(?<!\\)%.*$/gm;
const USEPACKAGE = /\\(?:usepackage|RequirePackage)\s*(?:\[[^\]]*\])?\s*\{([^}]*)\}/g;

export function scanPreamble(source: string): PreambleInfo {
  const stripped = source.replace(COMMENT, '');
  const documentStart = stripped.search(/\\begin\s*\{document\}/);
  const preamble = documentStart === -1 ? stripped : stripped.slice(0, documentStart);
  const packages = new Set<string>();
  for (const match of preamble.matchAll(USEPACKAGE)) {
    for (const name of (match[1] ?? '').split(',')) {
      const trimmed = name.trim();
      if (trimmed) packages.add(trimmed);
    }
  }
  return { known: /\\documentclass\b/.test(preamble), packages };
}

export function isSatisfied(requirement: PackageRequirement, loaded: ReadonlySet<string>): boolean {
  return requirement.satisfiedBy.some((name) => loaded.has(name));
}

/** Requirements not met by the preamble. Empty when the preamble is unknown (nothing to compare against). */
export function missingPackages(requirements: readonly PackageRequirement[], preamble: PreambleInfo): MissingPackage[] {
  if (!preamble.known) return [];
  const seen = new Set<string>();
  const missing: MissingPackage[] = [];
  for (const requirement of requirements) {
    if (seen.has(requirement.package) || isSatisfied(requirement, preamble.packages)) continue;
    seen.add(requirement.package);
    missing.push({ package: requirement.package });
  }
  return missing;
}

export const BOOKTABS_REQUIREMENT: PackageRequirement = { package: 'booktabs', satisfiedBy: ['booktabs'] };
