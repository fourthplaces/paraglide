import test from 'node:test';
import assert from 'node:assert/strict';
import { createMachineGroup } from '@fourthplaces/machine-runtime';
import { autoVerifyContext, createFakeClock } from '@fourthplaces/machine-runtime/testing';
import { createOverlayContext, defineOverlayIo, OverlaySpec } from '../src/machine/overlay.gen.ts';
import { overlayPure } from '../src/machine/overlay.pure.ts';

test('overlay.machine one-shot feedback lifecycle and chaos fuzzing', async () => {
  // 1. Schema-typed Tinker Tank chaos fuzzer with mutation-kill property checks
  await autoVerifyContext(OverlaySpec, overlayPure, {
    steps: 400,
    seed: 20261222,
  });

  // 2. One-shot flow: Feedback -> tap element -> write comment -> Send -> brief confirmation -> done (idle)
  const clock = createFakeClock();
  const group = createMachineGroup({ clock });
  const submitted: string[] = [];

  const ctx = createOverlayContext({
    pure: overlayPure,
    io: defineOverlayIo({
      effects: {
        async sendFeedback(input, c) {
          submitted.push(input.comment);
          return c.ok(`case-${submitted.length}`);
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
  assert.equal(ctx.views.ui().isIdle, false);
  assert.equal(ctx.views.ui().showCue, true);
  assert.equal(ctx.views.ui().closableCue, true);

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

  ctx.in.submitClicked();
  await Promise.resolve();
  await Promise.resolve();

  // Immediately exits feedback mode (not tapping, not showing corner Feedback pill during confirmation)
  assert.equal(ctx.views.ui().isConfirming, true);
  assert.equal(ctx.views.ui().isTapping, false);
  assert.equal(ctx.views.ui().isIdle, false);
  assert.equal(ctx.views.ui().confirmationCue, true);
  assert.equal(ctx.views.ui().cueMessage, 'Edit sent');
  assert.equal(ctx.views.ui().submittedCount, 1);

  // Scoped 3s timer finishes -> returns cleanly to idle corner pill
  clock.advance(3000);
  assert.equal(ctx.views.ui().isIdle, true);
  assert.equal(ctx.views.ui().showCue, false);

  // Cancel during composing exits feedback mode cleanly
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
