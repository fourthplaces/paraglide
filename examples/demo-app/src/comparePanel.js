// Intentionally buggy initial state: clicking Compare with only 1 source flashes an empty pane!
// When Paraglide dispatches a visual capture pointing at `src/comparePanel.js:12`, the local
// agent flips `COMPARE_BUG` to `false` on disk and Vite HMR updates the live page instantly.

export const COMPARE_BUG = true;

export function renderCompareControl(sourcesCount) {
  if (COMPARE_BUG) {
    return {
      disabled: false,
      label: 'Compare',
      emptyFlashMessage: 'Empty compare pane (bug: opened with only 1 source)',
    };
  }
  return {
    disabled: sourcesCount < 2,
    label: sourcesCount < 2 ? 'Add 1 more source to compare' : 'Compare',
    emptyFlashMessage: null,
  };
}
