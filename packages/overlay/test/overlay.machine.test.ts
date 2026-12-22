import test from 'node:test';
import assert from 'node:assert/strict';
import { createMachineGroup } from '@fourthplaces/machine-runtime';
import { autoVerifyContext, createFakeClock } from '@fourthplaces/machine-runtime/testing';
import { createOverlayContext, defineOverlayIo, OverlaySpec } from '../src/machine/overlay.gen.ts';
import { overlayPure } from '../src/machine/overlay.pure.ts';

test('overlay.machine one-shot flow, idempotent retry (P1-4), visible error (P1-7), and chaos fuzzing', async () => {
  // 1. Schema-typed Tinker Tank chaos fuzzer with mutation-kill property checks
  await autoVerifyContext(OverlaySpec, overlayPure, {
    steps: 500,
    seed: 20261222,
  });

  // 2. Deterministic flow including failed send -> visible error -> idempotent retry with SAME draftSeq
  const clock = createFakeClock();
  const group = createMachineGroup({ clock });
  const attempts: Array<{ draftSeq: number; comment: string }> = [];
  let failOnce = true;

  const ctx = createOverlayContext({
    pure: overlayPure,
    io: defineOverlayIo({
      effects: {
        async sendFeedback(input, c) {
          attempts.push({ draftSeq: input.draftSeq, comment: input.comment });
          if (failOnce) {
            failOnce = false;
            return c.fail('HTTP 502 — daemon starting');
          }
          return c.ok(`case-${attempts.length}`);
        },
      },
    }),
    ports: { host: {} },
    group,
    enforceProperties: true,
  });

  assert.equal(ctx.views.ui().isIdle, true);

  ctx.in.openClicked();
  assert.equal(ctx.views.ui().isTapping, true);

  ctx.in.spotTapped({
    spot: {
      label: 'Compare',
      detail: 'src/comparePanel.js:12',
      pcId: 'ResearchPage.compareReady',
      srcHint: 'src/comparePanel.js:12',
      selector: 'button',
      x: 0.8,
      y: 0.2,
      width: 0.1,
      height: 0.05,
    },
  });
  assert.equal(ctx.views.ui().isComposing, true);
  assert.equal(ctx.views.ui().hideSpots, true);
  assert.equal(ctx.views.ui().canSubmit, false);

  ctx.in.commentEdited({ value: 'Disable Compare with 1 source' });
  assert.equal(ctx.views.ui().canSubmit, true);

  // Attempt 1 fails -> composer stays open with visible errorMessage (P1-7) and preserves draftSeq (P1-4)
  ctx.in.submitClicked();
  await Promise.resolve();
  await Promise.resolve();

  assert.equal(ctx.views.ui().isComposing, true);
  assert.equal(ctx.views.ui().hasError, true);
  assert.equal(ctx.views.ui().errorMessage, 'HTTP 502 — daemon starting');
  assert.equal(ctx.views.ui().comment, 'Disable Compare with 1 source');

  // Attempt 2 retries unchanged -> MUST reuse exact same draftSeq (idempotency key!)
  ctx.in.submitClicked();
  await Promise.resolve();
  await Promise.resolve();

  assert.equal(attempts.length, 2);
  assert.equal(attempts[0].draftSeq, attempts[1].draftSeq);

  // Exits feedback mode immediately -> brief confirmation -> after 3s returns to idle
  assert.equal(ctx.views.ui().isConfirming, true);
  assert.equal(ctx.views.ui().isTapping, false);
  assert.equal(ctx.views.ui().isIdle, false);
  assert.equal(ctx.views.ui().hasError, false);
  assert.equal(ctx.views.ui().cueMessage, 'Edit sent');
  assert.equal(ctx.views.ui().submittedCount, 1);

  clock.advance(3000);
  assert.equal(ctx.views.ui().isIdle, true);

  // Cancel exits feedback mode cleanly
  ctx.in.openClicked();
  ctx.in.spotTapped({
    spot: {
      label: 'Map',
      detail: '',
      pcId: '',
      srcHint: '',
      selector: 'div',
      x: 0.2,
      y: 0.3,
      width: 0.4,
      height: 0.2,
    },
  });
  ctx.in.cancelClicked();
  assert.equal(ctx.views.ui().isIdle, true);

  group.dispose();
});
