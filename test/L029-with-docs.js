// L029-with-docs: `with input as ...` and `with data.... as ...`: replaced documents, several modifiers, the merge error.

import assert from 'node:assert/strict';
import { test } from 'node:test';
import { rego } from '../src/index.js';

const run = (modules, query, extra = {}) => rego({ modules, query, ...extra });
const value = (modules, query, extra = {}) => JSON.parse(run(modules, query, extra))[0]?.bindings;

test('input is replaced as a whole or at a path', () => {
  const whole = ['package test\np := y if { y := input with input as {"x": 1} }'];
  assert.deepEqual(value(whole, 'data.test.p = x'), { x: { x: 1 } });

  const path = ['package test\np := y if { y := input.foo with input.foo as {"bar": "y"} }'];
  assert.deepEqual(value(path, 'data.test.p = x'), { x: { bar: 'y' } });
});

test('several input modifiers apply in order', () => {
  const modules = ['package test\np := y if { y := input.foo with input.foo as {"bar": "y"} with input.foo.baz as 1 }'];
  assert.deepEqual(value(modules, 'data.test.p = x'), { x: { bar: 'y', baz: 1 } });
});

test('an input path merge keeps sibling values', () => {
  const modules = ['package test\np := y if { y := input with input.a.b as 1 }'];
  assert.deepEqual(
    value(modules, 'data.test.p = x', { input: '{"a":{"d":3},"e":4}' }),
    { x: { a: { b: 1, d: 3 }, e: 4 } },
  );
});

test('data is replaced at a document path', () => {
  const modules = [
    'package ex\nvalue := {"old": 1}',
    'package test\np := y if { y := data.ex.value with data.ex.value as {"new": 2} }',
  ];
  assert.deepEqual(value(modules, 'data.test.p = x'), { x: { new: 2 } });

  const base = ['package test\np := y if { y := data.b with data.b.v2 as "world" }'];
  assert.deepEqual(
    value(base, 'data.test.p = x', { data: '{"b":{"v1":"hello","v2":"goodbye"}}' }),
    { x: { v1: 'hello', v2: 'world' } },
  );
});

test('a modifier value uses bindings from the surrounding body', () => {
  const modules = ['package test\np := y if { v := "ok"; y := input.x with input.x as v }'];
  assert.deepEqual(value(modules, 'data.test.p = x'), { x: 'ok' });
});

test('a replacement stays inside its literal and negation sees it', () => {
  const scoped = ['package test\np if { input == {"x": 1} with input as {"x": 1}; input == {"x": 2} }'];
  assert.equal(run(scoped, 'data.test.p', { input: '{"x":2}' }), '[{"expressions":[{"text":"data.test.p","value":true}]}]');

  const negated = [
    'package ex\nflag := true',
    'package test\np if { not data.ex.flag with data.ex.flag as false }',
  ];
  assert.equal(run(negated, 'data.test.p'), '[{"expressions":[{"text":"data.test.p","value":true}]}]');

  const falseValue = ['package test\np if { not false with input as {} }'];
  assert.equal(run(falseValue, 'data.test.p'), '[{"expressions":[{"text":"data.test.p","value":true}]}]');
});

test('invalid targets and paths fail like OPA', () => {
  const unsupported = ['package test\np if { true with foo.q as 1 }'];
  assert.throws(() => run(unsupported, 'data.test.p'), {
    code: 'rego_type_error',
    message: 'with keyword target must reference existing input, data, or a function',
  });

  const partialVirtual = [
    'package ex\nv := {"x": 1}',
    'package test\np if { data.ex.v.x == 2 with data.ex.v.x as 2 }',
  ];
  assert.throws(() => run(partialVirtual, 'data.test.p'), {
    code: 'rego_compile_error',
    message: 'with keyword cannot partially replace virtual document(s)',
  });

  const badPath = ['package test\np if { input[1] == 2 with input[1] as 2 }'];
  assert.throws(() => run(badPath, 'data.test.p'), {
    code: 'eval_conflict_error',
    message: 'bad document path',
  });
});

test('array indexes stay numeric', () => {
  const modules = ['package test\np if { input["0"] == 10 with input as [10] }'];
  assert.equal(run(modules, 'data.test.p'), '[]');
});
