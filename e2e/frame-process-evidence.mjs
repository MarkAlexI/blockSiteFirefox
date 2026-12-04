import assert from 'node:assert/strict';
import { requireFrameRequestEvidence } from './frame-request-evidence.mjs';

// Browser chrome reads the actual WindowGlobalParent process for each loaded
// document. Different origins or a requested preference alone do not prove OOPIF.
export function readNativeFrameProcesses(url) {
  const matches = [];
  for (const win of Services.wm.getEnumerator('navigator:browser')) {
    for (const browser of win.gBrowser.browsers) if (browser.currentURI.spec === url) matches.push(browser);
  }
  if (matches.length !== 1) throw new Error(`Expected one owned native tab: ${matches.length}`);
  const frames = [];
  const visit = context => {
    const global = context.currentWindowGlobal;
    frames.push({ contextId: context.id, parentContextId: context.parent?.id ?? null,
      url: global?.documentURI.spec, processId: global?.osPid,
      remoteType: global?.domProcess?.remoteType, innerWindowId: global?.innerWindowId });
    for (const child of context.children) visit(child);
  };
  visit(matches[0].browsingContext);
  return { fissionAutostart: Services.appinfo.fissionAutostart, frames };
}

export function requireIsolatedFrameTree(tree, snapshot) {
  assert.equal(tree.fissionAutostart, true, 'Fission must actually be running');
  assert.equal(tree.frames.length, snapshot.frames.length, 'native and extension frame counts match');
  assert.equal(new Set(tree.frames.map(frame => frame.contextId)).size, tree.frames.length);
  assert.equal(new Set(tree.frames.map(frame => frame.processId)).size, tree.frames.length,
    'every different-site frame must actually have its own content process');
  const byUrl = new Map(tree.frames.map(frame => [frame.url, frame]));
  assert.equal(byUrl.size, tree.frames.length);
  for (const frame of snapshot.frames) {
    const native = byUrl.get(frame.url);
    assert.ok(native, 'native process belongs to the exact loaded URL and fragment');
    for (const key of ['contextId', 'processId', 'innerWindowId']) assert.ok(Number.isSafeInteger(native[key]) && native[key] > 0, key);
    assert.ok(typeof native.remoteType === 'string' && native.remoteType.startsWith('webIsolated='),
      'isolated web content process');
    if (frame.top) assert.equal(native.parentContextId, null);
    for (const childUrl of frame.children) {
      const child = byUrl.get(childUrl);
      assert.ok(child, 'native child present');
      assert.equal(child.parentContextId, native.contextId, 'native process tree agrees with DOM nesting');
      assert.notEqual(new URL(child.url).hostname, new URL(frame.url).hostname, 'cross-site loopback fixture');
    }
  }
}

export function requireFrameProcessEvidence(evidence) {
  requireFrameRequestEvidence(evidence);
  for (const item of evidence.cases) if (item.snapshot) requireIsolatedFrameTree(item.processTree, item.snapshot);
  requireIsolatedFrameTree(evidence.protectedParentProcessAfter, evidence.protectedParentAfter);
  const before = evidence.cases.find(item => item.entry.label === 'embedded-protected').processTree;
  assert.deepEqual(evidence.protectedParentProcessAfter, before,
    'top-level block controls preserve the existing parent, frame documents and native processes');
}
