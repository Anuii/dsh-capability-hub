import * as React from "react";
import { Button, Switch } from "@deepseek-ai/dsh-client-ui-primitives";
import { Banner, Drawer, SkeletonRows, kit } from "../../kit/index.ts";
import type { PromptEditorStore, PromptEditorState } from "./prompt-editor-store.ts";
import { styles } from "./styles.ts";
import { t } from "./strings.ts";

export function PromptEditor(props: { store: PromptEditorStore; state: PromptEditorState }): React.ReactElement {
  const { store, state } = props;
  return (
    <Drawer
      open={state.open}
      title={t("presets.prompt.title", { name: state.presetName ?? "" })}
      testId="preset-prompt"
      onClose={() => store.close()}
      footer={state.draft === undefined ? undefined : <EditorFooter store={store} state={state} />}
    >
      {state.loading ? (
        <SkeletonRows rows={5} testId="preset-prompt-loading" />
      ) : (
        <EditorBody store={store} state={state} />
      )}
    </Drawer>
  );
}

function EditorBody(props: { store: PromptEditorStore; state: PromptEditorState }): React.ReactElement | null {
  const { store, state } = props;
  if (state.draft === undefined) {
    return (
      <Banner tone="danger" testId="preset-prompt-error">
        {state.error ?? t("presets.prompt.loadFailed")}
      </Banner>
    );
  }
  return (
    <div className={styles.editorWrap}>
      {state.managed ? null : <Banner tone="neutral">{t("presets.prompt.legacyHint")}</Banner>}
      {state.error === undefined ? null : <Banner tone="danger">{state.error}</Banner>}
      <div className={styles.enabledRow}>
        <Switch
          checked={state.draft.enabled}
          label={t("presets.prompt.enabled")}
          disabled={state.saving}
          onChange={(next: boolean) => store.setEnabled(next)}
        />
        <span className={styles.fieldLabel} aria-hidden="true">
          {t("presets.prompt.enabled")}
        </span>
      </div>
      <textarea
        className={styles.editor}
        data-testid="preset-prompt-editor"
        aria-label={t("presets.prompt.title", { name: state.presetName ?? "" })}
        value={state.draft.content}
        disabled={state.saving}
        onChange={(event) => store.setContent(event.target.value)}
      />
    </div>
  );
}

function EditorFooter(props: { store: PromptEditorStore; state: PromptEditorState }): React.ReactElement {
  const { store, state } = props;
  return (
    <>
      <Button variant="ghost" size="sm" disabled={!state.dirty || state.saving} onClick={() => store.revert()}>
        {t("presets.prompt.revert")}
      </Button>
      <span className={kit.drawerFootSpacer} />
      <Button
        variant="primary"
        size="sm"
        data-testid="preset-prompt-save"
        disabled={!state.dirty || state.saving}
        onClick={() => void store.save()}
      >
        {state.saving ? t("presets.prompt.saving") : t("presets.prompt.save")}
      </Button>
    </>
  );
}
