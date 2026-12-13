import { createStore } from "../../kit/store.ts";
import type { RegistryItem, RegistryPage } from "../contract/registry.ts";
import { inputs, prepare, suggestName } from "../rules/draft.ts";
import type { Target } from "./connectors.ts";

interface Data {
  search(q: string, cursor: string | undefined, signal: AbortSignal): Promise<RegistryPage>;
  target(signal: AbortSignal): Promise<Target | undefined>;
}

export interface Form {
  item: RegistryItem;
  checking: boolean;
  target?: Target;
  name: string;
  choice: number;
  values: string[];
  confirmed: boolean;
  saving: boolean;
  error?: "conflict" | "refused" | "unknown";
}

interface State {
  query: string;
  submitted: string;
  list?: RegistryPage;
  busy: boolean;
  failure?: string;
  form?: Form;
  installed?: string;
}

export function plan(form: Form) {
  const option = form.item.options[form.choice];
  return option && prepare(option, form.name, form.values, form.target?.names ?? []);
}

export class RegistryStore {
  readonly state = createStore<State>({ query: "", submitted: "", busy: false });
  readonly #data: Data;
  #search?: AbortController;
  #lookup?: AbortController;

  constructor(data: Data) {
    this.#data = data;
  }

  activate() {
    const { list, busy, failure } = this.state.get();
    if (!list && !busy && !failure) void this.search();
  }

  async search(more = false) {
    const { list, submitted, query } = this.state.get();
    const cursor = more ? list?.nextCursor : undefined;
    if (more && (!cursor || this.state.get().busy)) return;
    const q = more ? submitted : query.trim();
    this.#search?.abort();
    const ctl = (this.#search = new AbortController());
    this.state.patch({
      busy: true,
      submitted: q,
      failure: undefined,
      list: more ? list : undefined,
      installed: undefined,
    });
    try {
      const page = await this.#data.search(q, cursor, ctl.signal);
      if (ctl.signal.aborted) return;
      const items = new Map((more ? list?.items : undefined)?.map((item) => [item.name, item]));
      for (const row of page.items) items.set(row.name, row);
      this.state.patch({
        list: { items: [...items.values()], nextCursor: page.nextCursor === cursor ? undefined : page.nextCursor },
      });
    } catch (error) {
      if (!ctl.signal.aborted) this.state.patch({ failure: error instanceof Error ? error.message : "Registry" });
    } finally {
      if (!ctl.signal.aborted) this.state.patch({ busy: false });
    }
  }

  async open(item: RegistryItem) {
    if (this.state.get().form?.saving) return;
    this.#lookup?.abort();
    const ctl = (this.#lookup = new AbortController());
    const option = item.options[0];
    this.state.patch({
      installed: undefined,
      form: {
        item,
        name: suggestName(item.name, []),
        choice: 0,
        values: option ? inputs(option).map((f) => f.initial) : [],
        confirmed: false,
        saving: false,
        checking: !!option,
      },
    });
    if (!option) return;
    const target = await this.#data
      .target(AbortSignal.any([ctl.signal, AbortSignal.timeout(10_000)]))
      .catch(() => undefined);
    if (!ctl.signal.aborted)
      this.#patch({ target, name: suggestName(item.name, target?.names ?? []), checking: false });
  }

  #patch(changes: Partial<Form>) {
    const { form } = this.state.get();
    if (form) this.state.patch({ form: { ...form, ...changes } });
  }

  edit(change: Partial<Pick<Form, "name" | "values" | "confirmed" | "choice">>) {
    const { form } = this.state.get();
    if (!form || form.saving) return;
    const option = change.choice === undefined ? undefined : form.item.options[change.choice];
    this.#patch({
      confirmed: false,
      error: undefined,
      ...change,
      ...(option ? { values: inputs(option).map((f) => f.initial) } : {}),
    });
  }

  close() {
    if (this.state.get().form?.saving) return;
    this.#lookup?.abort();
    this.state.patch({ form: undefined });
  }

  async install() {
    const { form } = this.state.get();
    if (!form?.target || !form.confirmed || form.saving || form.checking) return;
    const current = plan(form);
    if (!current || current.error) return;
    this.#patch({ saving: true });
    const request = this.#lookup;
    const outcome = await form.target.add(current.draft).catch(() => "unknown" as const);
    if (request?.signal.aborted) return;
    if (outcome === "saved") this.state.patch({ form: undefined, installed: form.name });
    else
      this.#patch({
        saving: false,
        error: outcome,
        confirmed: false,
        target: outcome === "refused" ? form.target : undefined,
        values: outcome === "refused" ? inputs(form.item.options[form.choice]).map((f) => f.initial) : [],
      });
  }

  deactivate() {
    this.#search?.abort();
    this.#lookup?.abort();
    this.state.patch({ busy: false, form: undefined });
  }
}
