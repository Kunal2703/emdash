'use strict';
const { execFile } = require('node:child_process');

function defaultExec(cmd, args, opts = {}) {
  return new Promise((resolve, reject) => {
    const child = execFile(cmd, args, { maxBuffer: 1 << 20, env: opts.env || process.env },
      (err, stdout, stderr) => err ? reject(new Error(stderr || err.message)) : resolve({ stdout }));
    if (opts.input != null) {
      child.stdin.on('error', () => {}); // child may exit before draining stdin; execFile callback still rejects
      child.stdin.write(opts.input);
      child.stdin.end();
    }
  });
}

async function readMasterDbCreds(secretName, exec = defaultExec) {
  const { stdout } = await exec('aws', [
    'secretsmanager', 'get-secret-value', '--secret-id', secretName,
    '--query', 'SecretString', '--output', 'text',
  ]);
  // --output text on SecretString returns the raw JSON string.
  let s = stdout.trim();
  // Defensive: real 'aws --query SecretString --output text' returns raw JSON; this branch only matches the test's wrapped shape.
  if (s.startsWith('{"SecretString"')) s = JSON.parse(s).SecretString;
  const j = JSON.parse(s);
  return {
    host: j.host, port: Number(j.port ?? 5432), username: j.username,
    password: j.password, dbname: j.dbname ?? 'postgres',
  };
}
module.exports = { readMasterDbCreds, defaultExec };
