// L030-with-functions: `with` on functions and builtins: replaced by a value or by another function.

import { treeNodeAt } from '../compiler/modules.js';
import { catalogueEntry } from '../core/catalogue.js';
import { onStageError } from '../core/compile.js';
import { CODES, regoError } from '../core/errors.js';
import { evaluate, intercept, match } from '../core/eval.js';
import { defineHook, hookOf } from '../core/registry.js';
import { isString } from '../core/value.js';
import { callFunction } from './functions.js';
import { evalWith } from './with-docs.js';

function dottedName(term) {
  if (term?.kind !== 'Ref' || term.head?.kind !== 'Var') return null;
  const path = [term.head.name];
  for (const part of term.path) {
    if (part.kind !== 'Scalar' || !isString(part.value)) return null;
    path.push(part.value);
  }
  return path.join('.');
}

function scalarPath(ref) {
  if (ref?.kind !== 'Ref' || ref.head?.kind !== 'Var' || ref.head.name !== 'data') return null;
  const path = [];
  for (const part of ref.path) {
    if (part.kind !== 'Scalar' || !isString(part.value)) return null;
    path.push(part.value);
  }
  return path;
}

function functionAt(tree, path) {
  const rules = treeNodeAt(tree, path)?.rules;
  return rules?.kind === 'function' ? rules : null;
}

function targetOf(modifier, tree) {
  const head = modifier.target.head;
  if (head?.kind !== 'Var' || head.name === 'input') return null;
  const builtin = dottedName(modifier.target);
  if (builtin !== null && catalogueEntry(builtin) !== undefined) {
    return { kind: 'builtin', name: builtin, key: `builtin:${builtin}` };
  }
  const path = scalarPath(modifier.target);
  if (path === null || functionAt(tree, path) === null) return null;
  return { kind: 'function', path, name: `data.${path.join('.')}`, key: `function:${path.join('.')}` };
}

function replacementOf(term, tree) {
  if (term.kind === 'Var' && catalogueEntry(term.name) !== undefined) {
    return { kind: 'builtin', name: term.name };
  }
  const builtin = dottedName(term);
  if (builtin !== null && catalogueEntry(builtin) !== undefined) {
    return { kind: 'builtin', name: builtin };
  }
  const path = term.kind === 'Ref' ? scalarPath(term) : null;
  if (path === null) return null;
  const rules = functionAt(tree, path);
  return rules === null ? null : { kind: 'function', path, rules };
}

function functionArity(rules) {
  return rules.rules[0]?.args?.length ?? rules.default?.args?.length ?? 0;
}

function targetArity(target, tree) {
  if (target.kind === 'builtin') return catalogueEntry(target.name)?.arity ?? null;
  return functionArity(functionAt(tree, target.path));
}

function replacementArity(replacement) {
  if (replacement.kind === 'builtin') return catalogueEntry(replacement.name)?.arity ?? null;
  if (replacement.kind === 'function') return functionArity(replacement.rules);
  return null;
}

function withFunction(target, value, ctx) {
  const replacement = replacementOf(value, ctx.program.tree);
  return replacement === null ? { kind: 'value' } : replacement;
}

defineHook('with-function', withFunction);

function* argumentValues(terms, env, index = 0, values = []) {
  if (index === terms.length) {
    yield [values, env];
    return;
  }
  for (const [value, next] of evaluate(terms[index], env)) {
    yield* argumentValues(terms, next, index + 1, [...values, value]);
  }
}

function overrideOf(env, key) {
  const overrides = env.ctx.overrides?.functions ?? [];
  for (let index = overrides.length - 1; index >= 0; index -= 1) {
    if (overrides[index].key === key) return overrides[index];
  }
  return null;
}

function withoutFunctionOverrides(ctx) {
  const overrides = ctx.overrides ?? {};
  return ctx.derive({ overrides: { ...overrides, functions: [] } });
}

function originalArity(call, env) {
  if (call.target?.kind === 'function') {
    const rules = treeNodeAt(env.ctx.program.tree, call.target.path)?.rules;
    if (rules === undefined) return null;
    return rules.rules[0]?.args?.length ?? rules.default?.args?.length ?? 0;
  }
  if (call.target?.kind === 'builtin') return catalogueEntry(call.target.name)?.arity ?? null;
  return null;
}

function* yieldResult(value, output, env) {
  if (output === null) {
    yield [value, env];
    return;
  }
  for (const bound of match(output, value, env)) yield [true, bound];
}

function* callWithOverride(call, env, override) {
  const arity = originalArity(call, env);
  if (arity === null || (call.args.length !== arity && call.args.length !== arity + 1)) return;
  const output = call.args.length === arity + 1 ? call.args[arity] : null;
  const inputs = call.args.slice(0, arity);
  if (override.replacement.kind === 'value') {
    for (const [, next] of argumentValues(inputs, env)) {
      yield* yieldResult(override.value, output, next);
    }
    return;
  }

  const ctx = withoutFunctionOverrides(env.ctx);
  if (override.replacement.kind === 'function') {
    for (const [args, next] of argumentValues(inputs, env)) {
      for (const value of callFunction(override.replacement.rules, args, next.withContext(ctx))) {
        yield* yieldResult(value, output, next);
      }
    }
    return;
  }

  const builtinCall = { ...call, args: inputs, target: { kind: 'builtin', name: override.replacement.name } };
  for (const [value, next] of evaluate(builtinCall, env.withContext(ctx))) {
    yield* yieldResult(value, output, next);
  }
}

function* applyFunctionModifiers(modifiers, env, index = 0, overrides = env.ctx.overrides?.functions ?? []) {
  if (index === modifiers.length) {
    const ctx = env.ctx.derive({
      overrides: { ...(env.ctx.overrides ?? {}), functions: overrides },
    });
    yield env.withContext(ctx);
    return;
  }
  const modifier = modifiers[index];
  const target = targetOf(modifier, env.ctx.program.tree);
  const replacement = hookOf('with-function')(target, modifier.value, env.ctx);
  const targetArityValue = targetArity(target, env.ctx.program.tree);
  const replacementArityValue = replacementArity(replacement);
  if (targetArityValue !== null && replacementArityValue !== null && targetArityValue !== replacementArityValue) {
    throw regoError(CODES.type, `${target.name}: arity mismatch`);
  }
  if (replacement.kind === 'value') {
    for (const [value, next] of evaluate(modifier.value, env)) {
      yield* applyFunctionModifiers(modifiers, next, index + 1, [...overrides, { ...target, replacement, value }]);
    }
    return;
  }
  yield* applyFunctionModifiers(modifiers, env, index + 1, [...overrides, { ...target, replacement }]);
}

intercept('literal', 'With', function* (literal, env, next) {
  const functions = [];
  const documents = [];
  for (const modifier of literal.with) {
    if (targetOf(modifier, env.ctx.program.tree) === null) documents.push(modifier);
    else functions.push(modifier);
  }
  if (functions.length === 0) {
    yield* next();
    return;
  }
  for (const scoped of applyFunctionModifiers(functions, env)) {
    for (const result of evalWith({ ...literal, with: documents }, scoped)) yield result.withContext(env.ctx);
  }
});

intercept('node', 'Call', function* (call, env, next) {
  const key = call.target?.kind === 'function'
    ? `function:${call.target.path.join('.')}`
    : call.target?.kind === 'builtin' ? `builtin:${call.target.name}` : null;
  const override = key === null ? null : overrideOf(env, key);
  if (override === null) {
    yield* next();
    return;
  }
  yield* callWithOverride(call, env, override);
});

function collectModifiers(value, out) {
  if (Array.isArray(value)) {
    for (const item of value) collectModifiers(item, out);
    return;
  }
  if (value === null || typeof value !== 'object') return;
  if (value.target?.kind !== undefined && value.value?.kind !== undefined) out.push(value);
  for (const [key, child] of Object.entries(value)) {
    if (key !== 'target') collectModifiers(child, out);
  }
}

function modifierNames(modifiers, tree) {
  const unsafe = new Set();
  const functions = new Set();
  for (const modifier of modifiers) {
    const target = targetOf(modifier, tree);
    if (target === null) continue;
    const replacement = replacementOf(modifier.value, tree);
    if (replacement?.kind === 'builtin') unsafe.add(replacement.name.split('.')[0]);
    if (replacement?.kind === 'function') {
      functions.add(`data.${replacement.path.join('.')}`);
    }
  }
  return { unsafe, functions };
}

function usesOutsideModifiers(value, excluded, out) {
  if (excluded.has(value) || value === null || typeof value !== 'object') return;
  if (Array.isArray(value)) {
    for (const item of value) usesOutsideModifiers(item, excluded, out);
    return;
  }
  if (value.kind === 'Var') out.vars.add(value.name);
  if (value.kind === 'Ref') {
    const path = scalarPath(value);
    if (path !== null) out.refs.add(`data.${path.join('.')}`);
  }
  if (value.kind === 'Call') {
    for (const argument of value.args) usesOutsideModifiers(argument, excluded, out);
    return;
  }
  for (const [key, child] of Object.entries(value)) {
    if (key !== 'target') usesOutsideModifiers(child, excluded, out);
  }
}

function allowedCompilerError(item, names, outside) {
  const unsafe = /^var ([A-Za-z_][A-Za-z0-9_]*) is unsafe$/.exec(item.message);
  if (unsafe !== null) {
    return item.code === 'rego_unsafe_var_error' && names.unsafe.has(unsafe[1]) && !outside.vars.has(unsafe[1]);
  }
  const used = /^function (.+) used as reference, not called$/.exec(item.message);
  return used !== null && item.code === 'rego_type_error' && names.functions.has(used[1]) && !outside.refs.has(used[1]);
}

onStageError((stage, error, program) => {
  if (error?.name !== 'RegoError') return false;
  const modifiers = [];
  collectModifiers(program.modules, modifiers);
  collectModifiers(program.query, modifiers);
  if (modifiers.length === 0) return false;
  const names = modifierNames(modifiers, program.tree);
  const excluded = new Set(modifiers.flatMap((modifier) => [modifier.target, modifier.value]));
  const outside = { vars: new Set(), refs: new Set() };
  usesOutsideModifiers(program.modules, excluded, outside);
  usesOutsideModifiers(program.query, excluded, outside);
  return error.errors.every((item) => allowedCompilerError(item, names, outside));
});
