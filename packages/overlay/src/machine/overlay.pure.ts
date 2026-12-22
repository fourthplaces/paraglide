import {
  defineOverlayPure,
  type OverlayFlowData,
  type OverlayFlowState,
  type OverlayUi,
} from './overlay.gen.ts';

function cueMessageFor(state: OverlayFlowState, data: OverlayFlowData): string {
  if (data.lastError) return data.lastError;
  if (state.state === 'confirming') {
    return data.devMode
      ? 'Edit sent'
      : 'Thanks for the feedback! We\u2019ll get to this shortly.';
  }
  return 'Tap anything to leave feedback.';
}

export const overlayPure = defineOverlayPure({
  flow: {
    idle: {
      openClicked(_state, _ev, next, data) {
        data.lastError = '';
        if (data.strict) {
          return next.composing({ spot: null, comment: '' });
        }
        return next.tapping();
      },
    },
    tapping: {
      spotTapped(_state, ev, next, data) {
        data.lastError = '';
        return next.composing({ spot: data.strict ? null : ev.spot, comment: '' });
      },
    },
    composing: {
      submitClicked(state, _ev, next, data) {
        data.lastError = '';
        return next.submitting({ spot: state.spot, comment: state.comment });
      },
    },
    submitting: {
      'sendFeedback.ok'(_state, _ev, next, data) {
        data.submittedCount += 1;
        data.lastError = '';
        return next.confirming();
      },
      'sendFeedback.fail'(state, ev, next, data) {
        data.lastError = ev.message;
        return next.composing({ spot: state.spot, comment: state.comment });
      },
    },
    confirming: {
      openClicked(_state, _ev, next, data) {
        data.lastError = '';
        if (data.strict) {
          return next.composing({ spot: null, comment: '' });
        }
        return next.tapping();
      },
    },
    properties: {
      'exitClicked always returns to idle'(_before, after, ev) {
        if (ev.type !== 'exitClicked') return true;
        return after.flow.state === 'idle';
      },
      'empty comment never enters submitting'(_before, after, _ev) {
        if (after.flow.state !== 'submitting') return true;
        return after.flow.comment.trim().length > 0;
      },
      'submitting ok exits feedback mode and increments submittedCount'(before, after, ev) {
        if (ev.type !== 'sendFeedback.ok') return true;
        return (
          after.flow.state === 'confirming' &&
          after.flowData.submittedCount === before.flowData.submittedCount + 1
        );
      },
    },
  },
  views: {
    ui(state: OverlayFlowState, data: OverlayFlowData): OverlayUi {
      const isIdle = state.state === 'idle';
      const isTapping = state.state === 'tapping';
      const isSubmitting = state.state === 'submitting';
      const isComposing = state.state === 'composing' || isSubmitting;
      const isConfirming = state.state === 'confirming';
      const comment = (state.state === 'composing' || state.state === 'submitting') ? state.comment : '';
      const canSubmit = state.state === 'composing' && comment.trim().length > 0;

      return {
        isIdle,
        isTapping,
        isComposing,
        isSubmitting,
        isConfirming,
        showCue: isTapping || isConfirming,
        cueMessage: cueMessageFor(state, data),
        closableCue: isTapping,
        confirmationCue: isConfirming,
        comment,
        submitLabel: isSubmitting ? 'Sending…' : 'Send',
        hideSpots: true,
        requireComment: true,
        canSubmit,
        submittedCount: data.submittedCount,
        errorMessage: data.lastError,
      };
    },
  },
});
