import * as React from "react";
import { Button, Input } from "@deepseek-ai/dsh-client-ui-primitives";
import { Banner, Drawer, KeyValue, Section, kit } from "../../kit/index.ts";
import type { Field, RegistryItem, InstallOption } from "../contract/registry.ts";
import { inputs } from "../rules/draft.ts";
import { plan, type Form, type RegistryStore } from "./store.ts";
import { labels as t } from "./strings.ts";

type Props = { store: RegistryStore; form: Form };
const labelStyle: React.CSSProperties = { display: "grid", gap: "var(--chk-sp1)", overflowWrap: "anywhere" };

function Metadata({ item }: { item: RegistryItem }) {
  return (
    <Section title={t.metadata}>
      <KeyValue
        items={[
          { label: t.origin, value: item.name, mono: true },
          { label: t.version, value: item.version },
          { label: t.summary, value: item.description || "—" },
          ...(item.repository
            ? [
                {
                  label: t.repo,
                  value: (
                    <a href={item.repository} target="_blank" rel="noopener noreferrer">
                      {item.repository}
                    </a>
                  ),
                },
              ]
            : []),
        ]}
      />
    </Section>
  );
}

function Parameter({ form, store, field, index }: Props & { field: Field; index: number }) {
  const disabled = !form.target || form.saving;
  const value = form.values[index] ?? "";
  const change = (next: string) => {
    const values = form.values.slice();
    values[index] = next;
    store.edit({ values });
  };
  if (field.toggle)
    return (
      <input
        type="checkbox"
        disabled={disabled}
        checked={!!value}
        onChange={(e) => change(e.target.checked ? "true" : "")}
      />
    );
  return (
    <Input
      type={field.secret ? "password" : "text"}
      autoComplete={field.secret ? "new-password" : "off"}
      spellCheck={false}
      disabled={disabled}
      value={value}
      required={field.required}
      onChange={(e: React.ChangeEvent<HTMLInputElement>) => change(e.target.value)}
    />
  );
}

function Fields({ form, store, option }: Props & { option: InstallOption }) {
  const fields = inputs(option);
  const rows = option.kind === "HTTPS" ? t.header : t.env;
  return (
    <Section title={t.fields}>
      <label style={labelStyle}>
        {t.nameLabel}
        <Input
          value={form.name}
          autoComplete="off"
          maxLength={32}
          disabled={!form.target || form.saving}
          onChange={(e: React.ChangeEvent<HTMLInputElement>) => store.edit({ name: e.target.value })}
        />
      </label>
      {fields.map((f, i) => (
        <label key={`${form.choice}-${i}`} style={labelStyle}>
          <span>
            {i < option.fields.length ? rows : t.arg} · {f.name} · {f.required ? t.requiredLabel : t.optional}
            {f.secret ? " · " + t.secret : ""}
          </span>
          <Parameter form={form} store={store} field={f} index={i} />
          {f.bearer && <small>{t.bearer}</small>}
          {f.description && <small>{f.description}</small>}
        </label>
      ))}
    </Section>
  );
}

function Methods({ form, store }: Props) {
  return (
    <div style={{ display: "flex", gap: "var(--chk-sp2)", flexWrap: "wrap" }}>
      {form.item.options.map((o, i) => (
        <Button
          key={i}
          size="sm"
          variant={form.choice === i ? "primary" : "outline"}
          aria-pressed={form.choice === i}
          disabled={form.saving}
          onClick={() => {
            if (i !== form.choice) store.edit({ choice: i });
          }}
        >
          {o.kind === "HTTPS" ? t.remote : o.kind}
          {form.item.options.filter((x) => x.kind === o.kind).length > 1 ? " · " + (i + 1) : ""}
        </Button>
      ))}
    </div>
  );
}

function Review({ form, store }: Props) {
  const option = form.item.options[form.choice];
  const current = plan(form);
  if (!option || !current) return <Banner>{t.unavailable}</Banner>;
  const remote = option.kind === "HTTPS";
  return (
    <>
      <Section title={t.options}>
        <Methods form={form} store={store} />
        <KeyValue items={[{ label: remote ? t.address : t.command, value: current.preview, mono: true }]} />
        <Banner tone="warn">
          {remote ? t.remoteWarning : t.localWarning} {t.warning}
        </Banner>
      </Section>
      <Fields form={form} store={store} option={option} />
      {form.checking && <Banner>{t.checking}</Banner>}
      {form.error && (
        <Banner
          tone="danger"
          action={!form.target ? { label: t.reload, onClick: () => void store.open(form.item) } : undefined}
        >
          {t[form.error]}
        </Banner>
      )}
      {!form.checking && !form.target && !form.error && (
        <Banner action={{ label: t.reload, onClick: () => void store.open(form.item) }}>{t.offline}</Banner>
      )}
      {form.target &&
        (current.error ? (
          <Banner>{t[current.error]}</Banner>
        ) : (
          <label>
            <input
              type="checkbox"
              checked={form.confirmed}
              disabled={form.saving}
              onChange={(e) => store.edit({ confirmed: e.target.checked })}
            />{" "}
            {t.confirm}
          </label>
        ))}
    </>
  );
}

export function Details({ form, store }: Props) {
  const { item, saving } = form;
  const close = () => store.close();
  const footer = (
    <>
      <span className={kit.drawerFootSpacer} />
      <Button disabled={saving} onClick={close}>
        {form.target ? t.cancel : t.close}
      </Button>
      {form.target && (
        <Button
          data-testid="registry-install"
          variant="primary"
          disabled={saving || !form.confirmed || !!plan(form)?.error}
          onClick={() => void store.install()}
        >
          {saving ? t.saving : t.install}
        </Button>
      )}
    </>
  );
  return (
    <Drawer
      open
      width={720}
      title={item.title}
      subtitle={t.source}
      onClose={close}
      footer={footer}
      testId="registry-detail"
    >
      <Metadata item={item} />
      {item.unavailable.length > 0 && (
        <Banner>
          {t.skipped}
          {item.unavailable.join("、")}
        </Banner>
      )}
      <Review form={form} store={store} />
    </Drawer>
  );
}
