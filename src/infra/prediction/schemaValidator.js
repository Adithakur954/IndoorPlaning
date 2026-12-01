// A small JSON Schema (2020-12 subset) validator for the prediction contract
// (contracts/prediction/*.schema.json): type (incl. "integer" and unions),
// enum, const, required, properties, additionalProperties, items,
// minItems/maxItems, minimum/maximum/exclusiveMinimum, minLength, pattern,
// minProperties and $ref (local "#/$defs/..." and sibling "x.schema.json").
// It covers exactly the keywords the contract uses; an unknown keyword is an
// error so the contract cannot silently drift past what is checked.

const KNOWN = new Set([
  "$schema", "$id", "$ref", "$defs", "title", "description", "type", "enum", "const", "required",
  "properties", "additionalProperties", "items", "minItems", "maxItems", "minimum", "maximum",
  "exclusiveMinimum", "minLength", "pattern", "minProperties",
]);

const typeOf = (v) =>
  v === null ? "null" : Array.isArray(v) ? "array" : Number.isInteger(v) ? "integer" : typeof v;
const matchesType = (v, t) => {
  const actual = typeOf(v);
  if (t === "number") return actual === "number" || actual === "integer";
  return actual === t;
};
const equal = (a, b) => JSON.stringify(a) === JSON.stringify(b);

/**
 * Validate `value` against `schema`. `schemas`: { "x.schema.json": schema }
 * for cross-file $ref. Returns a list of { path, message } (empty = valid).
 */
export function validate(schema, value, schemas = {}) {
  const errors = [];
  const root = schema;
  const resolve = (ref, base) => {
    const [file, pointer] = ref.split("#");
    const doc = file ? schemas[file.split("/").pop()] : base;
    if (!doc) throw new Error(`Unresolved $ref ${ref}`);
    if (!pointer) return { node: doc, base: doc };
    let node = doc;
    for (const part of pointer.split("/").filter(Boolean)) node = node?.[part];
    if (!node) throw new Error(`Unresolved $ref ${ref}`);
    return { node, base: doc };
  };
  const walk = (s, v, path, base) => {
    for (const k of Object.keys(s)) if (!KNOWN.has(k)) throw new Error(`Unsupported schema keyword "${k}" at ${path}`);
    if (s.$ref) {
      const r = resolve(s.$ref, base);
      walk(r.node, v, path, r.base);
      return;
    }
    const fail = (message) => errors.push({ path: path || "/", message });
    if (s.type) {
      const types = Array.isArray(s.type) ? s.type : [s.type];
      if (!types.some((t) => matchesType(v, t))) return fail(`must be ${types.join(" or ")}`);
    }
    if (s.const !== undefined && !equal(s.const, v)) fail(`must be ${JSON.stringify(s.const)}`);
    if (s.enum && !s.enum.some((e) => equal(e, v))) fail(`must be one of ${s.enum.map((e) => JSON.stringify(e)).join(", ")}`);
    if (typeof v === "number") {
      if (s.minimum !== undefined && v < s.minimum) fail(`must be >= ${s.minimum}`);
      if (s.maximum !== undefined && v > s.maximum) fail(`must be <= ${s.maximum}`);
      if (s.exclusiveMinimum !== undefined && v <= s.exclusiveMinimum) fail(`must be > ${s.exclusiveMinimum}`);
      if (!Number.isFinite(v)) fail("must be a finite number");
    }
    if (typeof v === "string") {
      if (s.minLength !== undefined && v.length < s.minLength) fail(`must have at least ${s.minLength} characters`);
      if (s.pattern && !new RegExp(s.pattern).test(v)) fail(`must match ${s.pattern}`);
    }
    if (Array.isArray(v)) {
      if (s.minItems !== undefined && v.length < s.minItems) fail(`must have at least ${s.minItems} items`);
      if (s.maxItems !== undefined && v.length > s.maxItems) fail(`must have at most ${s.maxItems} items`);
      if (s.items) v.forEach((item, i) => walk(s.items, item, `${path}/${i}`, base));
    }
    if (v && typeof v === "object" && !Array.isArray(v)) {
      for (const k of s.required || []) if (!(k in v)) fail(`is missing "${k}"`);
      if (s.minProperties !== undefined && Object.keys(v).length < s.minProperties)
        fail(`must have at least ${s.minProperties} properties`);
      for (const [k, item] of Object.entries(v)) {
        if (s.properties && k in s.properties) walk(s.properties[k], item, `${path}/${k}`, base);
        else if (s.additionalProperties === false) fail(`has unknown property "${k}"`);
        else if (s.additionalProperties && typeof s.additionalProperties === "object")
          walk(s.additionalProperties, item, `${path}/${k}`, base);
      }
    }
  };
  walk(root, value, "", root);
  return errors;
}

/** Throw a readable error when `value` does not satisfy `schema`. */
export function assertValid(schema, value, schemas = {}, label = "value") {
  const errors = validate(schema, value, schemas);
  if (errors.length)
    throw new Error(`${label} does not match ${schema.title || "the schema"}: ${errors.slice(0, 5).map((e) => `${e.path} ${e.message}`).join("; ")}`);
  return value;
}
