import * as React from "react";
import { Button, Input, Modal } from "@deepseek-ai/dsh-client-ui-primitives";
import type { FieldError } from "../../platform/contract/host.ts";
import type { PresetView } from "../contract/presets.ts";
import type { PresetActionResult, PresetsClientStore } from "./presets-store.ts";
import { styles } from "./styles.ts";
import { t } from "./strings.ts";

export type PresetDialog =
  | { kind: "create" }
  | { kind: "rename"; preset: PresetView }
  | { kind: "delete"; preset: PresetView };

export interface PresetDialogHostProps {
  dialog?: PresetDialog;
  store: PresetsClientStore;
  onClose(): void;
}

export function PresetDialogHost(props: PresetDialogHostProps): React.ReactElement {
  const [name, setName] = React.useState("");
  const [busy, setBusy] = React.useState(false);
  const [error, setError] = React.useState<string | undefined>(undefined);
  const [fieldErrors, setFieldErrors] = React.useState<readonly FieldError[]>([]);
  React.useEffect(() => {
    setName(props.dialog?.kind === "rename" ? props.dialog.preset.name : "");
    setError(undefined);
    setFieldErrors([]);
  }, [props.dialog]);
  const finish = (result: PresetActionResult): void => {
    setBusy(false);
    setError(result.ok ? undefined : result.message);
    setFieldErrors(result.fieldErrors);
    if (result.ok) props.onClose();
  };
  const submit = (): void => {
    const dialog = props.dialog;
    if (dialog === undefined) return;
    setBusy(true);
    if (dialog.kind === "create") void props.store.create(name).then(finish);
    else if (dialog.kind === "rename") void props.store.rename(dialog.preset.id, name).then(finish);
    else void props.store.remove(dialog.preset.id, dialog.preset.name).then(finish);
  };
  const naming = props.dialog?.kind === "create" || props.dialog?.kind === "rename";
  return (
    <>
      <PresetNameDialog
        open={naming}
        rename={props.dialog?.kind === "rename"}
        name={name}
        busy={busy}
        error={error}
        fieldErrors={fieldErrors}
        onNameChange={setName}
        onConfirm={submit}
        onCancel={props.onClose}
      />
      <DeletePresetDialog
        preset={props.dialog?.kind === "delete" ? props.dialog.preset : undefined}
        busy={busy}
        error={error}
        onConfirm={submit}
        onCancel={props.onClose}
      />
    </>
  );
}

interface NameDialogProps {
  open: boolean;
  rename: boolean;
  name: string;
  busy: boolean;
  error?: string;
  fieldErrors: readonly FieldError[];
  onNameChange(name: string): void;
  onConfirm(): void;
  onCancel(): void;
}

function PresetNameDialog(props: NameDialogProps): React.ReactElement | null {
  if (!props.open) return null;
  const title = props.rename ? t("presets.dialog.renameTitle") : t("presets.dialog.createTitle");
  return (
    <Modal
      open
      title={title}
      closeLabel={t("presets.dialog.close")}
      onClose={props.onCancel}
      footer={[
        <Button key="cancel" variant="outline" onClick={props.onCancel}>
          {t("presets.dialog.cancel")}
        </Button>,
        <Button
          key="ok"
          variant="primary"
          data-testid="preset-name-confirm"
          disabled={props.busy || props.name.trim() === ""}
          onClick={props.onConfirm}
        >
          {props.rename ? t("presets.dialog.renameConfirm") : t("presets.dialog.createConfirm")}
        </Button>,
      ]}
    >
      <div className={styles.dialogBody} data-testid="preset-name-dialog">
        <label className={styles.fieldLabel} htmlFor="preset-name-input">
          {t("presets.dialog.nameLabel")}
        </label>
        <Input
          id="preset-name-input"
          data-testid="preset-name-input"
          value={props.name}
          maxLength={40}
          disabled={props.busy}
          onChange={(event: React.ChangeEvent<HTMLInputElement>) => props.onNameChange(event.target.value)}
        />
        <DialogErrors error={props.error} fieldErrors={props.fieldErrors} />
      </div>
    </Modal>
  );
}

function DeletePresetDialog(props: {
  preset?: PresetView;
  busy: boolean;
  error?: string;
  onConfirm(): void;
  onCancel(): void;
}): React.ReactElement | null {
  if (props.preset === undefined) return null;
  return (
    <Modal
      open
      title={t("presets.dialog.deleteTitle")}
      closeLabel={t("presets.dialog.close")}
      onClose={props.onCancel}
      footer={[
        <Button key="cancel" variant="outline" onClick={props.onCancel}>
          {t("presets.dialog.cancel")}
        </Button>,
        <Button
          key="ok"
          variant="primary"
          data-testid="preset-delete-confirm"
          disabled={props.busy}
          onClick={props.onConfirm}
        >
          {t("presets.dialog.deleteConfirm")}
        </Button>,
      ]}
    >
      <div className={styles.dialogBody}>
        <p className={styles.dialogText}>{t("presets.dialog.deleteBody", { name: props.preset.name })}</p>
        <DialogErrors error={props.error} fieldErrors={[]} />
      </div>
    </Modal>
  );
}

export function ApplyPromptDialog(props: {
  preset?: PresetView;
  busy: boolean;
  onConfirm(): void;
  onCancel(): void;
}): React.ReactElement | null {
  if (props.preset === undefined) return null;
  return (
    <Modal
      open
      title={t("presets.prompt.applyTitle")}
      closeLabel={t("presets.dialog.close")}
      onClose={props.onCancel}
      footer={[
        <Button key="cancel" variant="outline" onClick={props.onCancel}>
          {t("presets.dialog.cancel")}
        </Button>,
        <Button
          key="ok"
          variant="primary"
          data-testid="preset-apply-confirm"
          disabled={props.busy}
          onClick={props.onConfirm}
        >
          {t("presets.prompt.applyConfirm")}
        </Button>,
      ]}
    >
      <div className={styles.dialogBody} data-testid="preset-apply-dialog">
        <p className={styles.dialogText}>{t("presets.prompt.applyBody", { name: props.preset.name })}</p>
      </div>
    </Modal>
  );
}

function DialogErrors(props: { error?: string; fieldErrors: readonly FieldError[] }): React.ReactElement | null {
  if (props.error === undefined && props.fieldErrors.length === 0) return null;
  return (
    <div data-testid="preset-dialog-errors">
      {props.error === undefined ? null : <p className={styles.fieldError}>{props.error}</p>}
      {props.fieldErrors.map((error) => (
        <p key={error.path + error.message} className={styles.fieldError}>
          {error.message}
        </p>
      ))}
    </div>
  );
}
