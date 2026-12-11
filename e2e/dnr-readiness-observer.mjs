import assert from 'node:assert/strict';
import { setTimeout as delay } from 'node:timers/promises';
import { readDnrDocument } from './dnr-document-observation.mjs';
import { assertDnrReadiness, assertFirstDnrNavigationBlocked, dnrReadinessReport } from './dnr-readiness.mjs';

// A tabs.update fallback can replace an allowed HTTP document before its own
// 50 ms continuation runs. That blocked page is not proof of native DNR. Keep
// its wire receipt, then resume the ordinary main-frame producer before UI.
export async function observeDnrReadiness({ probe, extensionOrigin, observationFloorAt,
  readDocument, navigateControl, postHttpBlocks, requireFirst = false, now = Date.now, wait = delay }) {
  const deadline = now() + 15000;
  const continuedDocuments = new Set();
  if (!requireFirst) assert.equal(typeof navigateControl, 'function', 'measurement needs a control navigation');
  await navigateControl?.();
  while (now() < deadline) {
    const document = await readDnrDocument(readDocument);
    const at = now();
    const { attempts, allowedRequests } = probe.snapshot();
    if (requireFirst) assert.equal(allowedRequests.length, 0, 'first startup navigation reached HTTP');
    if (at >= deadline) break;
    if (document) {
      const url = new URL(document.url);
      const origin = url.origin === 'null' ? `${url.protocol}//${url.host}` : url.origin;
      const last = attempts.at(-1);
      if (origin === extensionOrigin && url.pathname === '/blocked.html' &&
          url.searchParams.get('url') === probe.host && url.searchParams.get('reason') === 'always' &&
          last && Number.isFinite(document.documentOrigin) && document.documentOrigin >= last.documentOrigin &&
          at >= Math.max(last.at, observationFloorAt)) {
        const received = allowedRequests.find(request => request.attemptId === last.id);
        if (received) {
          if (!continuedDocuments.has(document.documentOrigin)) {
            continuedDocuments.add(document.documentOrigin);
            postHttpBlocks.push({ attemptId: last.id, receivedAt: received.at, ...document, at });
            await navigateControl();
          }
        } else {
          const report = dnrReadinessReport(probe, { ...document, at }, { extensionOrigin, observationFloorAt });
          if (requireFirst) assertFirstDnrNavigationBlocked(report);
          else assertDnrReadiness(report);
          return report;
        }
      }
    }
    await wait(Math.min(250, Math.max(0, deadline - now())));
  }
  throw new Error('Timeout waiting for actual DNR main-frame redirect before extension probe (15000 ms; ' +
    postHttpBlocks.length + ' post-HTTP blocks observed)');
}
