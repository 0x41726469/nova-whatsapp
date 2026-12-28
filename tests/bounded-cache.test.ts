import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { BoundedCache } from '../src/utils/bounded-cache.js';

describe('BoundedCache', () => {
  it('throws on non-positive or non-integer maxSize', () => {
    assert.throws(() => new BoundedCache<string, number>(0));
    assert.throws(() => new BoundedCache<string, number>(-3));
    assert.throws(() => new BoundedCache<string, number>(1.5));
  });

  it('stores entries up to maxSize and evicts oldest in FIFO order', () => {
    const cache = new BoundedCache<string, number>(3);
    cache.set('a', 1);
    cache.set('b', 2);
    cache.set('c', 3);

    assert.equal(cache.size, 3);
    assert.equal(cache.get('a'), 1);

    cache.set('d', 4);
    assert.equal(cache.size, 3);
    assert.equal(cache.has('a'), false);
    assert.equal(cache.get('b'), 2);
    assert.equal(cache.get('c'), 3);
    assert.equal(cache.get('d'), 4);
  });

  it('refreshes insertion order when updating an existing key', () => {
    const cache = new BoundedCache<string, number>(2);
    cache.set('a', 1);
    cache.set('b', 2);
    cache.set('a', 10); // 'a' becomes newest, 'b' becomes oldest
    cache.set('c', 3); // 'b' should be evicted

    assert.equal(cache.has('b'), false);
    assert.equal(cache.get('a'), 10);
    assert.equal(cache.get('c'), 3);
  });
});
