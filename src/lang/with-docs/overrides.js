// L029-with-docs helpers: document replacement and data-reference lookup under `with` modifiers.

import { CODES, regoError } from '../../core/errors.js';
import { evaluate } from '../../core/eval.js';
import { num } from '../../core/number.js';
import { equal, isArray, isNumber, isObject, isSet, isString, objectOf } from '../../core/value.js';
import { dataAt } from '../../eval/eval.js';

const NO_EXP = /[eE]/;

function numberArrayIndex(key, len) {
  if (!isNumber(key) || NO_EXP.test(key.text) || !Number.isInteger(Number(key))) return -1;
  const idx = Number(key);
  return idx >= 0 && idx < len ? idx : -1;
}

function valueStep(value, key) {
  if (isArray(value)) {
    const idx = numberArrayIndex(key, value.length);
    return idx >= 0 ? value[idx] : undefined;
  }
  if (isObject(value)) return value.get(key);
  if (isSet(value)) return value.has(key) ? key : undefined;
  return undefined;
}

function* entries(value) {
  if (isArray(value)) {
    for (let i = 0; i < value.length; i += 1) yield [num(i), value[i]];
  } else if (isObject(value)) {
    yield* value.entries();
  } else if (isSet(value)) {
    for (const item of value.values()) yield [item, item];
  }
}

function isPrefix(prefix, path) {
  if (prefix.length > path.length) return false;
  return prefix.every((part, index) => equal(part, path[index]));
}

function setAtPath(document, path, value) {
  if (path.length === 0) return value;
  const [head, ...rest] = path;
  const pairs = isObject(document) ? document.entries().filter(([key]) => !equal(key, head)) : [];
  const child = isObject(document) ? document.get(head) : undefined;
  const next = rest.length === 0 ? value : setAtPath(child, rest, value);
  pairs.push([head, next]);
  return objectOf(pairs);
}

function mergeDocument(document, pairs) {
  let result = document;
  for (const pair of pairs) result = setAtPath(result, pair.path, pair.value);
  return result;
}

export function groundPath(path) {
  const out = [];
  for (const part of path) {
    if (part.kind !== 'Scalar' || !isString(part.value)) {
      throw regoError(CODES.evalConflict, 'bad document path');
    }
    out.push(part.value);
  }
  return out;
}

function* walkValue(value, path, index, env) {
  if (value === undefined) return;
  if (index === path.length) {
    yield [value, env];
    return;
  }
  const part = path[index];
  if (part.kind === 'Var' && !env.isBound(part.name)) {
    for (const [key, child] of entries(value)) {
      yield* walkValue(child, path, index + 1, env.bind(part.name, key));
    }
    return;
  }
  for (const [key, nextEnv] of evaluate(part, env)) {
    const child = valueStep(value, key);
    if (child !== undefined) yield* walkValue(child, path, index + 1, nextEnv);
  }
}

function affected(pairs, prefix) {
  return pairs.some((pair) => isPrefix(pair.path, prefix) || isPrefix(prefix, pair.path));
}

function applyPairs(document, pairs, root, from) {
  let result = document;
  for (let index = from; index < pairs.length; index += 1) {
    const pair = pairs[index];
    if (isPrefix(root, pair.path)) result = setAtPath(result, pair.path.slice(root.length), pair.value);
  }
  return result;
}

/** Evaluates a data reference under document overrides. */
export function* evalDataRef(node, env, next) {
  const pairs = env.ctx.overrides?.data ?? [];
  if (pairs.length === 0 || node.head.kind !== 'Var' || node.head.name !== 'data') {
    yield* next();
    return;
  }
  const prefix = [];
  let index = 0;
  for (; index < node.path.length; index += 1) {
    const part = node.path[index];
    if (part.kind !== 'Scalar') break;
    prefix.push(part.value);
  }
  if (!affected(pairs, prefix)) {
    yield* next();
    return;
  }
  let root = null;
  let rootIndex = -1;
  for (let pairIndex = 0; pairIndex < pairs.length; pairIndex += 1) {
    const pair = pairs[pairIndex];
    if (isPrefix(pair.path, prefix)) {
      root = pair;
      rootIndex = pairIndex;
    }
  }
  if (root !== null) {
    const document = applyPairs(root.value, pairs, root.path, rootIndex + 1);
    yield* walkValue(document, node.path, root.path.length, env);
    return;
  }
  const base = dataAt(prefix, env);
  const document = applyPairs(base, pairs, prefix, 0);
  yield* walkValue(document, node.path, index, env);
}

export function makeInputOverride(base, pairs) {
  return mergeDocument(base, pairs);
}
