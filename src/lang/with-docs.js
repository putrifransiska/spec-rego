// L029-with-docs: `with input as …` and `with data.… as …`: replaced documents, several modifiers, the merge error.

import { treeNodeAt } from '../compiler/modules.js';
import { catalogueEntry } from '../core/catalogue.js';
import { CODES, regoError } from '../core/errors.js';
import { evalLiteral, evaluate, intercept } from '../core/eval.js';
import { defineNode } from '../core/registry.js';
import { equal, isString } from '../core/value.js';
import { evalDataRef, groundPath, makeInputOverride } from './with-docs/overrides.js';

function hasFunction(tree, name) {
  for (const node of tree.children.values()) {
    if (node.rules?.kind === 'function' && equal(node.key, name)) return true;
    if (hasFunction(node, name)) return true;
  }
  return false;
}

function functionAt(tree, ref) {
  if (ref?.kind !== 'Ref' || ref.head?.kind !== 'Var' || ref.head.name !== 'data') return false;
  const path = [];
  for (const part of ref.path) {
    if (part.kind !== 'Scalar' || !isString(part.value)) return false;
    path.push(part.value);
  }
  return treeNodeAt(tree, path)?.rules?.kind === 'function';
}

function partialVirtual(tree, path) {
  let node = tree;
  for (let index = 0; index < path.length - 1; index += 1) {
    const child = [...node.children.values()].find((candidate) => equal(candidate.key, path[index]));
    if (child === undefined) return false;
    if (child.rules !== null) return true;
    node = child;
  }
  return false;
}

function modifierOf(modifier, env) {
  const name = modifier.target.head?.name;
  if (name === 'input' || name === 'data') {
    if (functionAt(env.ctx.program.tree, modifier.target)) return null;
    const path = groundPath(modifier.target.path);
    if (name === 'data' && partialVirtual(env.ctx.program.tree, path)) {
      throw regoError(CODES.compile, 'with keyword cannot partially replace virtual document(s)');
    }
    return { kind: name, path, value: modifier.value };
  }
  if (catalogueEntry(modifier.target.text) !== undefined || hasFunction(env.ctx.program.tree, name)) {
    return null;
  }
  throw regoError(CODES.type, 'with keyword target must reference existing input, data, or a function');
}

function* applyModifiers(literal, modifiers, index, env, pairs) {
  if (index === modifiers.length) {
    const inputPairs = pairs.filter((pair) => pair.kind === 'input');
    const dataPairs = pairs.filter((pair) => pair.kind === 'data');
    const oldData = env.ctx.overrides?.data ?? [];
    const overrides = { ...env.ctx.overrides, data: [...oldData, ...dataPairs] };
    const ctx = env.ctx.derive({
      input: makeInputOverride(env.ctx.input, inputPairs),
      overrides,
    });
    const inner = { ...literal, with: [], negated: false };
    const innerEnv = env.withContext(ctx);
    if (literal.negated && inner.kind === 'Expr') {
      let defined = false;
      for (const [value, result] of evaluate(inner.term, innerEnv)) {
        defined = true;
        if (value === false) yield result.withContext(env.ctx);
      }
      if (!defined) yield env;
    } else if (literal.negated) {
      const it = evalLiteral(inner, innerEnv)[Symbol.iterator]();
      const found = !it.next().done;
      it.return?.();
      if (!found) yield env;
    } else {
      for (const result of evalLiteral(inner, innerEnv)) yield result.withContext(env.ctx);
    }
    return;
  }
  const modifier = modifierOf(modifiers[index], env);
  if (modifier === null) {
    yield* applyModifiers(literal, modifiers, index + 1, env, pairs);
    return;
  }
  for (const [value, nextEnv] of evaluate(modifier.value, env)) {
    yield* applyModifiers(literal, modifiers, index + 1, nextEnv, [...pairs, { ...modifier, value }]);
  }
}

export function* evalWith(literal, env) {
  yield* applyModifiers(literal, literal.with, 0, env, []);
}

defineNode('With', evalWith);
intercept('literal', 'With', evalWith);
intercept('node', 'Ref', (node, env, next) => evalDataRef(node, env, next));
