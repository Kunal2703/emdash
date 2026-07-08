'use strict';

function randomSuffix() {
  // 6 base36 chars from crypto randomness.
  const bytes = require('node:crypto').randomBytes(6);
  let out = '';
  for (const b of bytes) out += (b % 36).toString(36);
  return out;
}

function slugifyName(name) {
  return String(name)
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '');
}

function makeSlug(name, rand = randomSuffix) {
  const base = slugifyName(name);
  if (!base) throw new Error('store name must contain at least one alphanumeric character');
  const suffix = rand();
  const maxBase = 40 - (suffix.length + 1);
  return `${base.slice(0, maxBase).replace(/-+$/g, '')}-${suffix}`;
}

function dbIdentifier(slug) {
  if (!/^[a-z0-9-]{1,40}$/.test(slug)) throw new Error(`invalid slug: ${slug}`);
  return `emdash_${slug.replace(/-/g, '_')}`;
}

module.exports = { makeSlug, dbIdentifier, randomSuffix, slugifyName };
