/**
 * A small JSON-patch subset for immutable plain-JSON documents.
 *
 * The document is a tree of plain objects, arrays, strings, numbers, booleans and nulls.
 * A patch names one place in that tree:
 *
 *  - `replace` puts `value` where something already is (or would be),
 *  - `add` inserts a key or splices an array item in,
 *  - `remove` deletes a key or splices an array item out.
 *
 * Paths are arrays of keys (objects) and indices (numbers).
 */

export type Patch = {
  op: 'replace' | 'add' | 'remove';
  path: (string | number)[];
  value?: unknown;
};

type Path = readonly (string | number)[];

function isObject(v: unknown): v is Record<string, unknown> {
  return typeof v === 'object' && v !== null && !Array.isArray(v);
}

function hasOwn(obj: Record<string, unknown>, key: string): boolean {
  return Object.prototype.hasOwnProperty.call(obj, key);
}

/* -------------------------------------------------------------------------- */
/* diff                                                                       */
/* -------------------------------------------------------------------------- */

/**
 * Structural diff from `a` to `b`.
 *
 * Objects are compared key by key, arrays index by index. When an array changes
 * length, one `replace` of the whole array is emitted (allowed by the spec, and it
 * keeps `invert` correct for inserts and removals in the middle).
 */
export function diff(a: unknown, b: unknown): Patch[] {
  const out: Patch[] = [];
  diffInto(a, b, [], out);
  return out;
}

function diffInto(a: unknown, b: unknown, path: Path, out: Patch[]): void {
  if (Object.is(a, b)) return;

  if (Array.isArray(a) && Array.isArray(b)) {
    if (a.length !== b.length) {
      out.push({ op: 'replace', path: [...path], value: b });
      return;
    }
    for (let i = 0; i < a.length; i += 1) {
      diffInto(a[i], b[i], [...path, i], out);
    }
    return;
  }

  if (isObject(a) && isObject(b)) {
    for (const key of Object.keys(a)) {
      if (!hasOwn(b, key) && a[key] !== undefined) {
        out.push({ op: 'remove', path: [...path, key] });
      }
    }
    for (const key of Object.keys(b)) {
      if (hasOwn(a, key) && a[key] !== undefined) {
        diffInto(a[key], b[key], [...path, key], out);
      } else {
        out.push({ op: 'add', path: [...path, key], value: b[key] });
      }
    }
    return;
  }

  out.push({ op: 'replace', path: [...path], value: b });
}

/* -------------------------------------------------------------------------- */
/* applyPatches                                                               */
/* -------------------------------------------------------------------------- */

/** Apply patches to a value. Never mutates it; unchanged subtrees are shared. */
export function applyPatches<T>(doc: T, patches: readonly Patch[]): T {
  let current: unknown = doc;
  for (const patch of patches) {
    current = applyOne(current, patch.path, patch.op, patch.value);
  }
  return current as T;
}

function applyOne(
  target: unknown,
  path: Path,
  op: Patch['op'],
  value: unknown,
): unknown {
  if (path.length === 0) {
    if (op === 'remove') return undefined;
    return value;
  }

  const [head, ...rest] = path;

  if (typeof head === 'number') {
    const source = Array.isArray(target) ? target : [];
    const arr = source.slice();
    if (rest.length === 0) {
      if (op === 'remove') arr.splice(head, 1);
      else if (op === 'add') arr.splice(head, 0, value);
      else arr[head] = value;
      return arr;
    }
    arr[head] = applyOne(arr[head], rest, op, value);
    return arr;
  }

  const source = isObject(target) ? target : {};
  const obj: Record<string, unknown> = { ...source };
  if (rest.length === 0) {
    if (op === 'remove') delete obj[head];
    else obj[head] = value;
    return obj;
  }
  obj[head] = applyOne(obj[head], rest, op, value);
  return obj;
}

/* -------------------------------------------------------------------------- */
/* invert                                                                     */
/* -------------------------------------------------------------------------- */

function getIn(target: unknown, path: Path): { found: boolean; value: unknown } {
  let node: unknown = target;
  for (const key of path) {
    if (typeof key === 'number') {
      if (!Array.isArray(node) || key < 0 || key >= node.length) return { found: false, value: undefined };
      node = node[key];
    } else {
      if (!isObject(node) || !hasOwn(node, key)) return { found: false, value: undefined };
      node = node[key];
    }
  }
  return { found: true, value: node };
}

/**
 * The patches that undo `patches` when applied to `applyPatches(a, patches)`.
 * The result is meant to be applied to the *result*, in order.
 */
export function invert(a: unknown, patches: readonly Patch[]): Patch[] {
  const inverses: Patch[] = [];
  let current: unknown = a;

  for (const patch of patches) {
    const before = getIn(current, patch.path);
    const path = [...patch.path];
    let inverse: Patch;

    if (patch.op === 'add') {
      inverse = before.found
        ? { op: 'replace', path, value: before.value }
        : { op: 'remove', path };
    } else if (patch.op === 'remove') {
      inverse = before.found ? { op: 'add', path, value: before.value } : { op: 'remove', path };
    } else {
      inverse = before.found ? { op: 'replace', path, value: before.value } : { op: 'add', path, value: before.value };
    }

    inverses.push(inverse);
    current = applyOne(current, patch.path, patch.op, patch.value);
  }

  inverses.reverse();
  return inverses;
}
