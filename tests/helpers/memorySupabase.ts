export type MemoryRow = Record<string, any>;
export type MemoryTables = Record<string, MemoryRow[]>;

type MemoryError = { message: string; code?: string };

export class MemoryQuery implements PromiseLike<{ data: MemoryRow[]; error: MemoryError | null }> {
  private filters: Array<(row: MemoryRow) => boolean> = [];
  private operation: "select" | "update" | "insert" | "upsert" | "delete" = "select";
  private patch: MemoryRow | MemoryRow[] = {};
  private orderBy: { column: string; ascending: boolean } | null = null;
  private rowLimit: number | null = null;
  private rowRange: [number, number] | null = null;
  private conflictColumns: string[] = ["id"];

  constructor(
    private readonly tables: MemoryTables,
    private readonly table: string,
    private readonly errors: Record<string, MemoryError> = {},
  ) {}

  select() { return this; }
  eq(column: string, value: unknown) { this.filters.push((row) => row[column] === value); return this; }
  in(column: string, values: unknown[]) { this.filters.push((row) => values.includes(row[column])); return this; }
  is(column: string, value: unknown) { this.filters.push((row) => (row[column] ?? null) === value); return this; }
  like(column: string, pattern: string) {
    const prefix = pattern.replace(/%$/, "");
    this.filters.push((row) => String(row[column] ?? "").startsWith(prefix));
    return this;
  }
  gte(column: string, value: string) { this.filters.push((row) => String(row[column] ?? "") >= value); return this; }
  lt(column: string, value: string) { this.filters.push((row) => row[column] != null && String(row[column]) < value); return this; }
  not(column: string, _operator: "is", value: unknown) {
    this.filters.push((row) => (column.split("->").reduce<any>((current, key) => current?.[key], row) ?? null) !== value);
    return this;
  }
  /** metadata 안의 배열에서 같은 id가 있는 행만 고른다. */
  contains(column: string, value: Record<string, Array<Record<string, unknown>>>) {
    this.filters.push((row) => Object.entries(value).every(([key, items]) => items.every((item) => (
      (row[column]?.[key] ?? []) as MemoryRow[]).some((stored) => Object.entries(item).every(([name, expected]) => stored[name] === expected)))));
    return this;
  }
  order(column: string, options?: { ascending?: boolean; nullsFirst?: boolean }) {
    this.orderBy = { column, ascending: options?.ascending ?? true };
    return this;
  }
  range(from: number, to: number) { this.rowRange = [from, to]; return this; }
  limit(value: number) { this.rowLimit = value; return this; }
  update(patch: MemoryRow) { this.operation = "update"; this.patch = patch; return this; }
  insert(row: MemoryRow | MemoryRow[]) { this.operation = "insert"; this.patch = row; return this; }
  upsert(row: MemoryRow | MemoryRow[], options?: { onConflict?: string }) {
    this.operation = "upsert"; this.patch = row; this.conflictColumns = (options?.onConflict ?? "id").split(","); return this;
  }
  delete() { this.operation = "delete"; return this; }

  private matchingRows() {
    let rows = [...(this.tables[this.table] ?? [])].filter((row) => this.filters.every((filter) => filter(row)));
    if (this.orderBy) {
      const { column, ascending } = this.orderBy;
      rows.sort((left, right) => {
        const comparison = String(left[column] ?? "").localeCompare(String(right[column] ?? ""));
        return ascending ? comparison : -comparison;
      });
    }
    if (this.rowRange) rows = rows.slice(this.rowRange[0], this.rowRange[1] + 1);
    if (this.rowLimit !== null) rows = rows.slice(0, this.rowLimit);
    return rows;
  }

  private executeMany() {
    if (this.errors[this.table]) return { data: [] as MemoryRow[], error: this.errors[this.table] };
    if (this.operation === "upsert") {
      const target = (this.tables[this.table] ??= []);
      const rows = (Array.isArray(this.patch) ? this.patch : [this.patch]).map((patch) => {
        const existing = target.find((row) => this.conflictColumns.every((column) => row[column] === patch[column]));
        if (existing) return Object.assign(existing, patch);
        const created = { id: `${this.table}-${target.length + 1}`, ...patch };
        target.push(created);
        return created;
      });
      return { data: rows.map((row) => ({ ...row })), error: null };
    }
    if (this.operation === "insert") {
      const target = (this.tables[this.table] ??= []);
      const rows = (Array.isArray(this.patch) ? this.patch : [this.patch]).map((patch, index) => ({ id: `${this.table}-${target.length + index + 1}`, ...patch }));
      target.push(...rows);
      return { data: rows.map((row) => ({ ...row })), error: null };
    }
    const matches = this.matchingRows();
    if (this.operation === "delete") {
      this.tables[this.table] = (this.tables[this.table] ?? []).filter((candidate) => !matches.includes(candidate));
      return { data: matches.map((row) => ({ ...row })), error: null };
    }
    if (this.operation === "update") {
      matches.forEach((row) => Object.assign(row, this.patch));
    }
    return { data: matches.map((row) => ({ ...row })), error: null };
  }

  async maybeSingle() {
    const result = this.executeMany();
    return { data: result.data[0] ?? null, error: result.error };
  }

  async single() {
    const result = this.executeMany();
    return { data: result.data[0] ?? null, error: result.error };
  }

  then<TResult1 = { data: MemoryRow[]; error: MemoryError | null }, TResult2 = never>(
    onfulfilled?: ((value: { data: MemoryRow[]; error: MemoryError | null }) => TResult1 | PromiseLike<TResult1>) | null,
    onrejected?: ((reason: any) => TResult2 | PromiseLike<TResult2>) | null,
  ): PromiseLike<TResult1 | TResult2> {
    return Promise.resolve(this.executeMany()).then(onfulfilled, onrejected);
  }
}

export function memorySupabase(tables: MemoryTables, errors: Record<string, MemoryError> = {}) {
  return {
    tables,
    from(table: string) { return new MemoryQuery(tables, table, errors); },
  };
}
