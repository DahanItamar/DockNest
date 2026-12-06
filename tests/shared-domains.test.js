import assert from 'node:assert/strict';
import test from 'node:test';
import { normalizeDomain } from '../shared/domains.js';

test('normalizeDomain strips one trailing dot for plain names and pasted URLs', () => {
  assert.equal(normalizeDomain('Shop.Example.com.'), 'shop.example.com');
  assert.equal(normalizeDomain('https://Shop.Example.com./login'), 'shop.example.com');
  assert.equal(normalizeDomain('shop.example.com..'), 'shop.example.com.');
  assert.equal(normalizeDomain('intranet'), 'intranet');
});
