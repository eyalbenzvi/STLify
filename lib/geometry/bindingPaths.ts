/**
 * Nested paths for expression bindings.
 *
 * A layer's `bindings` table maps a FIELD to an expression. Originally the
 * field had to be a top-level number of the layer (`extrudeMm`). A path with
 * dots reaches inside the layer as well:
 *
 *   "depthMm"                          a top-level field (unchanged)
 *   "modifiers.0.radiusMm"             an element of an array, by index
 *   "modifiers.mod_abc.radiusMm"       …or by the element's `id`
 *   "sketch.constraints.c12.value"     a sketch dimension
 *
 * Writing never mutates: every object and array on the way to the target is
 * copied, so a resolved layer shares the rest of its structure with the
 * stored one.
 */

const FORBIDDEN_SEGMENTS = new Set(["__proto__", "constructor", "prototype"]);

function splitPath(path: string): string[] | null {
  const segments = path.split(".");
  if (segments.some((s) => s.length === 0 || FORBIDDEN_SEGMENTS.has(s))) return null;
  return segments;
}

/** Position of `segment` in an array: a numeric index, or the element with that `id`. */
function arrayIndex(array: readonly unknown[], segment: string): number {
  const byId = array.findIndex(
    (item) => typeof item === "object" && item !== null && (item as { id?: unknown }).id === segment
  );
  if (byId >= 0) return byId;
  if (/^\d+$/.test(segment)) {
    const index = Number(segment);
    if (index < array.length) return index;
  }
  return -1;
}

function child(node: unknown, segment: string): unknown {
  if (Array.isArray(node)) {
    const index = arrayIndex(node, segment);
    return index >= 0 ? node[index] : undefined;
  }
  if (typeof node === "object" && node !== null && Object.prototype.hasOwnProperty.call(node, segment)) {
    return (node as Record<string, unknown>)[segment];
  }
  return undefined;
}

/** The value a binding path points at, or undefined when it does not resolve. */
export function readBindingPath(root: unknown, path: string): unknown {
  const segments = splitPath(path);
  if (!segments) return undefined;
  let node: unknown = root;
  for (const segment of segments) {
    node = child(node, segment);
    if (node === undefined) return undefined;
  }
  return node;
}

/**
 * A copy of `root` with the number at `path` replaced. Returns `root` itself
 * when the path does not resolve to a number — a binding can only drive a
 * field that exists and is numeric.
 */
export function writeBindingPath<T>(root: T, path: string, value: number): T {
  const segments = splitPath(path);
  if (!segments || typeof readBindingPath(root, path) !== "number") return root;
  const write = (node: unknown, depth: number): unknown => {
    if (depth === segments.length) return value;
    const segment = segments[depth];
    if (Array.isArray(node)) {
      const index = arrayIndex(node, segment);
      const copy = [...node];
      copy[index] = write(node[index], depth + 1);
      return copy;
    }
    const record = node as Record<string, unknown>;
    return { ...record, [segment]: write(record[segment], depth + 1) };
  };
  return write(root, 0) as T;
}
