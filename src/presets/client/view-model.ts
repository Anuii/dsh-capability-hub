import type { PresetFailure, PresetView } from "../contract/presets.ts";
import { t } from "./strings.ts";

export function presetSubtitle(preset: PresetView): string {
  const text = t("presets.row.counts", {
    prompts: preset.counts.prompts.enabled,
    skills: preset.counts.skills.enabled,
    mcp: preset.counts.mcp.enabled,
  });
  const missing = preset.counts.prompts.missing + preset.counts.skills.missing + preset.counts.mcp.missing;
  return missing === 0 ? text : text + " · " + t("presets.row.missing", { count: missing });
}

export function failureText(failures: readonly PresetFailure[]): string {
  return failures.map((failure) => failure.label + "：" + failure.message).join("；");
}
