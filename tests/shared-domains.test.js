import test from 'node:test';
import assert from 'node:assert/strict';
import { normalizeDomain } from '../shared/domains.js';

test('normalizeDomain removes a single trailing dot from names and website URLs',()=>{
 assert.equal(normalizeDomain('Shop.Example.com.'),'shop.example.com');
 assert.equal(normalizeDomain(' Shop.Example.com./ '),'shop.example.com');
 assert.equal(normalizeDomain('https://Shop.Example.com.:8443/login'),'shop.example.com');
});

test('normalizeDomain preserves repeated trailing dots for validation',()=>{
 assert.equal(normalizeDomain('shop.example.com..'),'shop.example.com..');
 assert.equal(normalizeDomain('https://shop.example.com../login'),'shop.example.com..');
 assert.equal(normalizeDomain('.'),'.');
});
