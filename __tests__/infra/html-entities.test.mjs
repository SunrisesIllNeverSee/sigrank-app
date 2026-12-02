import test from 'node:test';
import assert from 'node:assert/strict';
import { decodeEntities } from '../../scripts/html-entities.mjs';

test('decodes the entities Next.js emits in titles', () => {
  assert.equal(decodeEntities('A &amp; B &lt;C&gt; &quot;D&quot; &#x27;E&#39;'), `A & B <C> "D" 'E'`);
});

test('decodes once: an escaped entity is not decoded a second time', () => {
  assert.equal(decodeEntities('&amp;lt;'), '&lt;');
  assert.equal(decodeEntities('&amp;amp;'), '&amp;');
});

test('leaves plain text alone', () => {
  assert.equal(decodeEntities('SigRank & co'), 'SigRank & co');
});
