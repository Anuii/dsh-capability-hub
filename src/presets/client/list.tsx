import * as React from "react";
import { Button } from "@deepseek-ai/dsh-client-ui-primitives";
import { Badge, EmptyState, ListGroup, ListRow, ListSurface, SkeletonRows } from "../../kit/index.ts";
import type { PresetView } from "../contract/presets.ts";
import type { PresetsState } from "./presets-store.ts";
import { presetSubtitle } from "./view-model.ts";
import { t } from "./strings.ts";

export interface PresetListProps {
  state: PresetsState;
  onCreate(): void;
  onApply(preset: PresetView): void;
  onEditPrompt(preset: PresetView): void;
  onOverwrite(preset: PresetView): void;
  onRename(preset: PresetView): void;
  onDelete(preset: PresetView): void;
  onReload(): void;
}

export function PresetList(props: PresetListProps): React.ReactElement {
  const { state } = props;
  if (state.loading && state.presets === undefined) return <SkeletonRows rows={4} testId="presets-loading" />;
  if (state.presets === undefined) return <PresetLoadError error={state.error} onReload={props.onReload} />;
  if (state.presets.length === 0) return <PresetEmpty onCreate={props.onCreate} />;
  return (
    <ListSurface testId="presets-list">
      <ListGroup count={state.presets.length}>
        {state.presets.map((preset) => (
          <PresetRow key={preset.id} {...props} preset={preset} />
        ))}
      </ListGroup>
    </ListSurface>
  );
}

function PresetLoadError(props: { error?: string; onReload(): void }): React.ReactElement {
  return (
    <EmptyState
      title={t("presets.loadFailed")}
      description={props.error}
      action={{ label: t("presets.retry"), onClick: props.onReload, testId: "presets-retry" }}
      testId="presets-load-error"
    />
  );
}

function PresetEmpty(props: { onCreate(): void }): React.ReactElement {
  return (
    <EmptyState
      title={t("presets.empty.title")}
      description={t("presets.empty.description")}
      action={{ label: t("presets.create"), onClick: props.onCreate, testId: "presets-empty-create" }}
      testId="presets-empty"
    />
  );
}

function PresetRow(props: PresetListProps & { preset: PresetView }): React.ReactElement {
  const { preset, state } = props;
  return (
    <ListRow
      testId={"preset-row-" + preset.id}
      title={preset.name}
      subtitle={presetSubtitle(preset)}
      badges={
        preset.currentMatch
          ? [
              <Badge key="match" tone="neutral">
                {t("presets.row.match")}
              </Badge>,
            ]
          : []
      }
      trailing={<ApplyButton preset={preset} busy={state.busy.has(preset.id)} onApply={props.onApply} />}
      onOpen={() => props.onEditPrompt(preset)}
      hoverActions={[
        {
          label: t("presets.row.overwrite"),
          onClick: () => props.onOverwrite(preset),
          testId: "preset-overwrite-" + preset.id,
        },
        { label: t("presets.row.rename"), onClick: () => props.onRename(preset), testId: "preset-rename-" + preset.id },
        {
          label: t("presets.row.delete"),
          onClick: () => props.onDelete(preset),
          danger: true,
          testId: "preset-delete-" + preset.id,
        },
      ]}
    />
  );
}

function ApplyButton(props: {
  preset: PresetView;
  busy: boolean;
  onApply(preset: PresetView): void;
}): React.ReactElement {
  return (
    <Button
      size="sm"
      variant="outline"
      data-testid={"preset-apply-" + props.preset.id}
      disabled={props.busy}
      onClick={() => props.onApply(props.preset)}
    >
      {props.busy ? t("presets.row.applying") : t("presets.row.apply")}
    </Button>
  );
}
