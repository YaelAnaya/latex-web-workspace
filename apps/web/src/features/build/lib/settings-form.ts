import type { Engine, ProjectSettings, ProjectSettingsPatch } from '@/lib/api-contract';

/** Server limits (ProjectSettingsPatch in openapi.json). */
export const SETTINGS_LIMITS = {
  debounceMs: { min: 300, max: 3000 },
  timeoutSeconds: { min: 30, max: 600 },
} as const;

export interface SettingsDraft {
  rootTex: string | null;
  engine: Engine;
  autoBuild: boolean;
  autoSave: boolean;
  debounceMs: string;
  timeoutSeconds: string;
}

export const toDraft = (s: ProjectSettings): SettingsDraft => ({
  rootTex: s.rootTex,
  engine: s.engine,
  autoBuild: s.autoBuild,
  autoSave: s.autoSave,
  debounceMs: String(s.debounceMs),
  timeoutSeconds: String(s.timeoutSeconds),
});

export function parseBounded(value: string, { min, max }: { min: number; max: number }): number | null {
  if (!/^\d+$/.test(value.trim())) return null;
  const n = Number(value);
  return n >= min && n <= max ? n : null;
}

/** Only the fields that changed (PATCH semantics); null when a number is invalid. */
export function settingsPatch(saved: ProjectSettings, draft: SettingsDraft): ProjectSettingsPatch | null {
  const debounceMs = parseBounded(draft.debounceMs, SETTINGS_LIMITS.debounceMs);
  const timeoutSeconds = parseBounded(draft.timeoutSeconds, SETTINGS_LIMITS.timeoutSeconds);
  if (debounceMs === null || timeoutSeconds === null) return null;
  const patch: ProjectSettingsPatch = {};
  if (draft.rootTex !== saved.rootTex && draft.rootTex) patch.rootTex = draft.rootTex;
  if (draft.engine !== saved.engine) patch.engine = draft.engine;
  if (draft.autoBuild !== saved.autoBuild) patch.autoBuild = draft.autoBuild;
  if (draft.autoSave !== saved.autoSave) patch.autoSave = draft.autoSave;
  if (debounceMs !== saved.debounceMs) patch.debounceMs = debounceMs;
  if (timeoutSeconds !== saved.timeoutSeconds) patch.timeoutSeconds = timeoutSeconds;
  return patch;
}
