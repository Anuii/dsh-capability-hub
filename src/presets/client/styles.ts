import { defineSheet, injectStyleTag } from "../../kit/index.ts";

const sheet = defineSheet(
  "chps_",
  ["root", "dialogBody", "fieldLabel", "fieldError", "dialogText", "editorWrap", "editor", "enabledRow"],
  [
    ".chps_root{display:flex;flex-direction:column;gap:12px;min-width:0}",
    ".chps_dialogBody{display:flex;flex-direction:column;gap:10px}",
    ".chps_fieldLabel{margin:0;font-size:12.5px;line-height:18px;color:var(--chk-fg-sub)}",
    ".chps_fieldError{margin:0;font-size:12px;line-height:18px;color:var(--dsw-alias-state-error-primary,var(--dsw-alias-label-primary));overflow-wrap:anywhere}",
    ".chps_dialogText{margin:0;font-size:13px;line-height:20px;color:var(--dsw-alias-label-primary)}",
    ".chps_editorWrap{display:flex;flex-direction:column;gap:12px;min-width:0}",
    ".chps_enabledRow{display:flex;align-items:center;gap:8px}",
    ".chps_editor{width:100%;min-height:340px;box-sizing:border-box;resize:vertical;padding:10px;border:1px solid var(--dsw-alias-border-l2);border-radius:6px;background:var(--dsw-alias-bg-layer-2);color:var(--dsw-alias-label-primary);font-family:var(--ds-font-family-code);font-size:12px;line-height:18px}",
  ],
);

export const styles = sheet.classes;

export function injectPresetsStyles(): void {
  injectStyleTag("dsh-capability-hub/presets-styles", sheet.css);
}
