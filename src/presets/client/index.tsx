import * as React from "react";
import { Toast } from "@deepseek-ai/dsh-client-ui-primitives";
import type { TabProps } from "../../platform/client/tab-props.ts";
import { Banner, Toolbar, useActiveRefresh, useStoreState, type MenuItem } from "../../kit/index.ts";
import { presetsApi } from "./data.ts";
import { ApplyPromptDialog, PresetDialogHost, type PresetDialog } from "./dialogs.tsx";
import { PromptEditor } from "./prompt-editor.tsx";
import { PromptEditorStore } from "./prompt-editor-store.ts";
import { PresetList } from "./list.tsx";
import { PresetsClientStore, type PresetsState } from "./presets-store.ts";
import { injectPresetsStyles, styles } from "./styles.ts";
import type { PresetView } from "../contract/presets.ts";
import { t } from "./strings.ts";
import { failureText } from "./view-model.ts";

injectPresetsStyles();

class PresetsErrorBoundary extends React.Component<{ children: React.ReactNode }, { error?: string }> {
  constructor(props: { children: React.ReactNode }) {
    super(props);
    this.state = {};
  }

  static getDerivedStateFromError(error: unknown): { error: string } {
    return { error: error instanceof Error ? error.message : String(error) };
  }

  render(): React.ReactNode {
    if (this.state.error !== undefined) {
      return (
        <div className={styles.root} data-testid="presets-crash">
          <p>{t("presets.crash.title")}</p>
          <p>{t("presets.crash.hint", { message: this.state.error })}</p>
        </div>
      );
    }
    return this.props.children;
  }
}

function PresetsTabInner(props: TabProps): React.ReactElement {
  const store = React.useMemo(() => new PresetsClientStore(presetsApi), []);
  const state = useStoreState(store.state);
  const promptEditor = React.useMemo(() => createPromptEditor(store), [store]);
  const editorState = useStoreState(promptEditor.state);
  const [dialog, setDialog] = React.useState<PresetDialog | undefined>(undefined);
  const [pendingApply, setPendingApply] = React.useState<PresetView | undefined>(undefined);
  React.useEffect(() => void store.load(), [store]);
  useActiveRefresh(props.active, () => store.load());
  return (
    <section className={styles.root} data-testid="capability-hub-tab-panel-presets" data-dsh-part="presets-tab">
      <Toolbar
        testId="presets-toolbar"
        primary={{ label: t("presets.create"), onClick: () => setDialog({ kind: "create" }), testId: "presets-create" }}
        more={presetMenu(() => void store.load())}
      />
      <PresetBanners state={state} />
      <PresetList
        state={state}
        onCreate={() => setDialog({ kind: "create" })}
        onApply={(preset) => startApply(preset, store, setPendingApply)}
        onEditPrompt={(preset) => void promptEditor.open(preset)}
        onOverwrite={(preset) => void store.overwrite(preset.id, preset.name)}
        onRename={(preset) => setDialog({ kind: "rename", preset })}
        onDelete={(preset) => setDialog({ kind: "delete", preset })}
        onReload={() => void store.load()}
      />
      <PresetDialogHost dialog={dialog} store={store} onClose={() => setDialog(undefined)} />
      <PromptEditor store={promptEditor} state={editorState} />
      <ApplyPromptDialog
        preset={pendingApply}
        busy={pendingApply !== undefined && state.busy.has(pendingApply.id)}
        onConfirm={() => {
          if (pendingApply === undefined) return;
          void store.apply(pendingApply.id, pendingApply.name).then((result) => {
            if (result.ok) setPendingApply(undefined);
          });
        }}
        onCancel={() => setPendingApply(undefined)}
      />
      <PresetToast state={state} onDone={(seq) => store.dismiss(seq)} />
    </section>
  );
}

function createPromptEditor(store: PresetsClientStore): PromptEditorStore {
  return new PromptEditorStore(presetsApi, async () => {
    await store.load();
    store.notify(t("presets.prompt.saved"));
  });
}

function startApply(preset: PresetView, store: PresetsClientStore, confirm: (preset: PresetView) => void): void {
  if (preset.promptContentDiffers) confirm(preset);
  else void store.apply(preset.id, preset.name);
}

function presetMenu(reload: () => void): MenuItem[] {
  return [{ id: "refresh", label: t("presets.refresh"), onClick: reload, testId: "presets-refresh" }];
}

function PresetBanners(props: { state: PresetsState }): React.ReactElement {
  const { state } = props;
  return (
    <>
      {state.warnings.length === 0 ? null : <Banner tone="warn">{state.warnings.join("；")}</Banner>}
      {state.error === undefined || state.presets === undefined ? null : <Banner tone="warn">{state.error}</Banner>}
      {state.failures.length === 0 ? null : (
        <Banner tone="danger" testId="presets-apply-failures">
          {t("presets.failures", { details: failureText(state.failures) })}
        </Banner>
      )}
    </>
  );
}

function PresetToast(props: { state: PresetsState; onDone(seq: number): void }): React.ReactElement | null {
  const notice = props.state.notice;
  if (notice === undefined) return null;
  return (
    <Toast
      key={notice.seq}
      text={notice.text}
      tone={notice.tone}
      holdMs={5000}
      onDone={() => props.onDone(notice.seq)}
    />
  );
}

export function PresetsTab(props: TabProps): React.ReactElement {
  return (
    <PresetsErrorBoundary>
      <PresetsTabInner {...props} />
    </PresetsErrorBoundary>
  );
}
