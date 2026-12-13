import * as React from "react";
import { Button } from "@deepseek-ai/dsh-client-ui-primitives";
import {
  Banner,
  EmptyState,
  ListFoot,
  ListGroup,
  ListRow,
  ListSurface,
  SkeletonRows,
  Toolbar,
  useStoreState,
} from "../../kit/index.ts";
import { api } from "../../platform/client/api.ts";
import type { RegistryItem, RegistryPage } from "../contract/registry.ts";
import { connect } from "./connectors.ts";
import { RegistryStore } from "./store.ts";
import { Details } from "./detail.tsx";
import { labels as t } from "./strings.ts";

function Row({ item, store }: { item: RegistryItem; store: RegistryStore }) {
  const kinds = [...new Set(item.options.map((o) => o.kind))];
  const open = () => void store.open(item);
  return (
    <ListRow
      title={item.title}
      subtitle={item.description || item.name}
      subtitleTitle={item.name + " · " + item.description}
      tag={{ text: item.version }}
      note={{ text: kinds.join(" · ") || t.unsupported, title: kinds.join(" · ") || t.unavailable }}
      onOpen={open}
      trailing={
        <Button variant="outline" size="sm" onClick={open}>
          {t.details}
        </Button>
      }
    />
  );
}

function Results({ store }: { store: RegistryStore }) {
  const { list, busy, failure } = useStoreState(store.state);
  if (!list && busy)
    return (
      <>
        <span role="status">{t.loading}</span>
        <SkeletonRows />
      </>
    );
  if (!list) return null;
  return (
    <ListSurface testId="registry-results">
      <ListGroup title={t.source} count={list.items.length}>
        {list.items.map((item) => (
          <Row key={item.name} item={item} store={store} />
        ))}
        {!list.items.length && <EmptyState title={t.empty} description={t.tip} />}
      </ListGroup>
      {list.nextCursor && !failure && (
        <ListFoot
          text={busy ? t.loading : t.total(list.items.length)}
          action={busy ? undefined : { label: t.more, onClick: () => void store.search(true) }}
        />
      )}
    </ListSurface>
  );
}

export function RegistryTab({ active, getRemote }: { active?: boolean; getRemote: () => unknown }) {
  const store = React.useMemo(
    () =>
      new RegistryStore({
        search: (q, cursor, signal) => api.get<RegistryPage>("mcp-registry/search", { q, cursor }, signal),
        target: (signal) => connect(getRemote, signal),
      }),
    [getRemote],
  );
  const s = useStoreState(store.state);
  React.useEffect(() => {
    if (!active) return;
    store.activate();
    return () => store.deactivate();
  }, [store, active]);
  const search = () => void store.search();
  return (
    <>
      <div
        onKeyDown={(e) => {
          if (e.key === "Enter" && !e.nativeEvent.isComposing && e.target instanceof HTMLInputElement) {
            e.preventDefault();
            search();
          }
        }}
      >
        <Toolbar
          testId="registry-tools"
          search={{ value: s.query, onChange: (query) => store.state.patch({ query }), placeholder: t.placeholder }}
          primary={{ label: t.search, onClick: search }}
        />
      </div>
      {s.installed && <Banner tone="accent">{t.success(s.installed)}</Banner>}
      {s.failure && (
        <Banner tone="danger" action={{ label: t.retry, onClick: () => void store.search(!!s.list) }}>
          {s.failure}
        </Banner>
      )}
      <Results store={store} />
      {active && s.form && <Details form={s.form} store={store} />}
    </>
  );
}
