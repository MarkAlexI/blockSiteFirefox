import test from 'node:test';
import assert from 'node:assert/strict';
import { startNavigationRestartFixture } from '../e2e/navigation-restart-fixture.mjs';

test('restart fixture holds the identical target, sends real 301/302 and bounds a repeated target with 508', async () => {
  const fixture = await startNavigationRestartFixture();
  try {
    const pending = [];
    for (let index=0;index<2;index++) {
      pending.push(fetch(`${fixture.origin}/restart/shared`, {redirect:'manual'}));
      const deadline = Date.now()+5000;
      while (fixture.pending!==index+1 && Date.now()<deadline) await new Promise(resolve=>setTimeout(resolve,10));
      assert.equal(fixture.pending,index+1);
    }
    assert.equal(fixture.pending,2);assert.ok(fixture.requests.every(request=>request.status===undefined));
    for (let index=0;index<2;index++) {
      fixture.release(index);
      const first=await pending[index];assert.equal(first.status,301);
      assert.equal(first.headers.get('cache-control'),'no-store');
      const second=await fetch(first.headers.get('location'),{redirect:'manual'});assert.equal(second.status,302);
      assert.equal(second.headers.get('location'),`${fixture.origin}/restart/protected/${index}`);
    }
    const repeated=await fetch(`${fixture.origin}/restart/shared`,{redirect:'manual'});
    assert.equal(repeated.status,508);await repeated.text();
    assert.throws(()=>fixture.release(0),/live unreleased/);
    assert.equal(fixture.owns(new URL(fixture.origin)),true);
    assert.equal(fixture.owns(new URL('https://external.example/')),false);
  } finally { await fixture.close(); }
});
