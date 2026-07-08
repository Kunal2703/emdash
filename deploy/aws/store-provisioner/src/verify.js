'use strict';
const defaultSleep = (ms) => new Promise((r) => setTimeout(r, ms));

async function waitForHttp(url, { fetchFn = fetch, tries = 20, delayMs = 6000, sleep = defaultSleep } = {}) {
  let status = 0;
  for (let i = 1; i <= tries; i++) {
    try { ({ status } = await fetchFn(url, { redirect: 'manual' })); }
    catch { status = 0; }
    if (status === 200) return { ok: true, status, tries: i };
    if (i < tries) await sleep(delayMs);
  }
  return { ok: false, status, tries };
}
module.exports = { waitForHttp };
