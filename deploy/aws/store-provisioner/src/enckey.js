'use strict';
const crypto = require('node:crypto');

// 32 random bytes → base64url (no padding) = 43 chars. Matches emdash's
// `emdash secrets generate` output shape.
function generateEncryptionKey() {
  const body = crypto.randomBytes(32).toString('base64url');
  return `emdash_enc_v1_${body}`;
}

module.exports = { generateEncryptionKey };
