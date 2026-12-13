// L030-with-functions: `with` on functions and builtins: value, function, and builtin replacements.

import assert from 'node:assert/strict';
import { test } from 'node:test';
import { rego } from '../src/index.js';

const run = (modules, query, extra = {}) => rego({ modules, query, ...extra });
const value = (modules, query, extra = {}) => JSON.parse(run(modules, query, extra))[0]?.bindings;

test('a function is replaced by a value', () => {
  const direct = ['package test\nf(_) := 2\np := y if { y := f(true) with f as 1 }'];
  assert.deepEqual(value(direct, 'data.test.p = x'), { x: 1 });

  const captured = ['package test\nf(_) := 2\np if { f(true, 1) with f as 1 }'];
  assert.deepEqual(value(captured, 'data.test.p = x'), { x: true });
});

test('a function is replaced by another function', () => {
  const modules = ['package test\nf(_) := 2\ng(_) := 1\np := y if { y := f(true) with f as g }'];
  assert.deepEqual(value(modules, 'data.test.p = x'), { x: 1 });

  const captured = ['package test\nf(_) := 2\ng(_) := 1\np if { f(true, 1) with f as g }'];
  assert.deepEqual(value(captured, 'data.test.p = x'), { x: true });
});

test('a replacement function sees the original function', () => {
  const modules = ['package test\nf(x) := 2\ng(x) := f(x)\np := y if { y := f(1) with f as g }'];
  assert.deepEqual(value(modules, 'data.test.p = x'), { x: 2 });
});

test('a function is replaced by a builtin or a rule', () => {
  const builtin = ['package test\nf(_) := 2\np := y if { y := f([1]) with f as count }'];
  assert.deepEqual(value(builtin, 'data.test.p = x'), { x: 1 });

  const rule = ['package test\nf(_) := 2\nf0 := 1\np := y if { y := f(true) with f as f0 }'];
  assert.deepEqual(value(rule, 'data.test.p = x'), { x: 1 });
});

test('a builtin is replaced by a value', () => {
  const modules = ['package test\np := y if { y := count([1]) with count as 3 }'];
  assert.deepEqual(value(modules, 'data.test.p = x'), { x: 3 });

  const undefinedInput = ['package test\np if { count(input) == 1 with count as 1 }'];
  assert.equal(value(undefinedInput, 'data.test.p = x'), undefined);

  const captured = ['package test\np if { count([1], 1) with count as 1 }'];
  assert.deepEqual(value(captured, 'data.test.p = x'), { x: true });
});

test('a builtin is replaced by a function', () => {
  const modules = ['package test\nf(_) := 1\np := y if { y := count([1, 2, 3]) with count as f }'];
  assert.deepEqual(value(modules, 'data.test.p = x'), { x: 1 });
});

test('a compound builtin target is replaced', () => {
  const modules = [
    'package test\nh(_) := ["replaced"]\np if { x := [{}]; array.reverse(x) == ["replaced"] with array.reverse as h }',
  ];
  assert.deepEqual(value(modules, 'data.test.p = x'), { x: true });
});

test('function replacements reach indirect calls and nest', () => {
  const indirect = ['package test\nf(_) := 1\np if { q with f as 2 }\nq if { f(1) == 2 }'];
  assert.deepEqual(value(indirect, 'data.test.p = x'), { x: true });

  const nested = [
    'package test\nf(_) := 1\ng(_) := 0\np if { v := 3; m with f as v }\nm if { v := 300; g(10) == 0; n with g as v }\nn if { f(input) == 3; g(input) == 300 }',
  ];
  assert.deepEqual(value(nested, 'data.test.p = x', { input: '{}' }), { x: true });
});

test('a replacement function does not call another mock', () => {
  const modules = [
    'package test\nf(_) := plus(1, 1)\ng(_, _) := 9\np if { q with count as f with plus as g }\nq if { count([1]) == 2 }',
  ];
  assert.deepEqual(value(modules, 'data.test.p = x'), { x: true });
});

test('a function replacement has the target arity', () => {
  const target = ['package test\nf(_) := 1\ng(_, _) := 2\np := y if { y := f(1) with f as g }'];
  assert.throws(() => run(target, 'data.test.p = x'), {
    code: 'rego_type_error',
    message: 'data.test.f: arity mismatch',
  });

  const builtin = ['package test\nf(_, _) := 1\np := y if { y := count([1]) with count as f }'];
  assert.throws(() => run(builtin, 'data.test.p = x'), {
    code: 'rego_type_error',
    message: 'count: arity mismatch',
  });
});

test('function references outside a replacement still fail to compile', () => {
  const modules = ['package test\ng(_) := 1\np if { data.test.g == 1 }'];
  assert.throws(() => run(modules, 'data.test.p'), {
    code: 'rego_type_error',
    message: 'function data.test.g used as reference, not called',
  });
});
