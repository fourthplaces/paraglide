import {
  defineOverlayPure,
  type OverlayFlowData,
  type OverlayFlowState,
  type OverlayUi,
} from './overlay.gen.ts';

function cueMessageFor(state: OverlayFlowState, data: OverlayFlowData): string {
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
          data.draftSeq += 1;
          return next.composing({ draftSeq: data.draftSeq, spot: null, comment: '' });
        }
        return next.tapping();
      },
    },
    tapping: {
      spotTapped(_state, ev, next, data) {
        data.lastError = '';
        data.draftSeq += 1;
        return next.composing({
          draftSeq: data.draftSeq,
          spot: data.strict ? null : ev.spot,
          comment: '',
        });
      },
    },
    composing: {
      commentEdited(state, ev, next, data) {
        data.lastError = '';
        // Rotate draftSeq only when comment text actually changes so retries reuse the same key.
        const nextSeq = ev.value !== state.comment ? (data.draftSeq += 1, data.draftSeq) : state.draftSeq;
        return next.composing({
          draftSeq: nextSeq,
          spot: state.spot,
          comment: ev.value,
        });
      },
      submitClicked(state, _ev, next, data) {
        data.lastError = '';
        return next.submitting({
          draftSeq: state.draftSeq,
          spot: state.spot,
          comment: state.comment,
        });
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
        // Preserve exact draftSeq + spot + comment so clicking Send again is idempotent!
        return next.composing({
          draftSeq: state.draftSeq,
          spot: state.spot,
          comment: state.comment,
        });
      },
    },
    confirming: {
      openClicked(_state, _ev, next, data) {
        data.lastError = '';
        if (data.strict) {
          data.draftSeq += 1;
          return next.composing({ draftSeq: data.draftSeq, spot: null, comment: '' });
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
      'active draft always carries positive draftSeq'(_before, after, _ev) {
        if (after.flow.state === 'composing' || after.flow.state === 'submitting') {
          return after.flow.draftSeq > 0;
        }
        return true;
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
      const hasError = isComposing && data.lastError.length > 0;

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
        hasError,
        errorMessage: data.lastError,
        submittedCount: data.submittedCount,
      };
    },
  },
});
