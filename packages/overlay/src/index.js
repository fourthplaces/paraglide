// @fourthplaces/paraglide — Pure Paperclip (.pc) + Tinker Tank (.machine) + Air Rail (.pcm) Direct-DOM overlay.
// Zero React, zero hand-written CSS, zero hand-written HTML, zero ad-hoc state soup.
//
// One-shot feedback UX:
//   1. Corner pill ("Feedback") rests in the bottom-right (`idle`).
//   2. Tap Feedback -> "Tap anything to leave feedback. ×" enters tap mode (`tapping`).
//   3. One tap anywhere (or drag to doodle, Shift+drag to solid-redact) opens `FeedbackComposer` (`composing`).
//   4. Send -> exits feedback mode immediately (`confirming`), shows brief "Edit sent" / thank-you cue
//      for 3s via Tinker Tank's scoped timer, then returns cleanly to the resting corner pill (`idle`).
//   5. Cancel / × / Escape -> exits cleanly back to the resting corner pill (`idle`).

import { createPcmDomRuntime } from '@dotwork/pc-dom';
import { createMachineGroup, realClock } from '@fourthplaces/machine-runtime';

import tokensCss from './pc/tokens.pc.css?raw';
import surfacesCss from './pc/surfaces.pc.css?raw';
import paraglideCss from './pc/paraglide.pc.css?raw';
import runtimeCss from './pc/runtime.pc.css?raw';

import { createCornerTrigger, createPointCue } from './pc/paraglide.pc.dom.mjs';
import { createFeedbackComposer } from './pc/surfaces.pc.dom.mjs';
import {
  createCaptureShield,
  createComposerScrim,
  createCornerDock,
  createCueDock,
  createDoodleLayer,
  createHoverHighlight,
  createOverlayRoot,
  createRedactionBox,
} from './pc/runtime.pc.dom.mjs';

import { canonicalConsentSha256, clamp01, truncateCodePoints } from './consent.js';
import { createOverlayContext, defineOverlayIo } from './machine/overlay.gen.ts';
import { overlayPure } from './machine/overlay.pure.ts';
import { mountOverlayRootDom } from './mounts/overlay.mount.dom.ts';

const SVG_NS = 'http://www.w3.org/2000/svg';
const COMPILED_SHADOW_CSS = [
  tokensCss.replace(':root {', ':root, :host {'),
  surfacesCss,
  paraglideCss,
  runtimeCss,
].join('\n');

let cachedShadowSheet = null;
function getShadowStyleSheet() {
  if (!cachedShadowSheet && typeof CSSStyleSheet !== 'undefined') {
    const sheet = new CSSStyleSheet();
    sheet.replaceSync(COMPILED_SHADOW_CSS);
    cachedShadowSheet = sheet;
  }
  return cachedShadowSheet;
}

function rectsOverlap(a, b) {
  return a.x < b.x + b.w && a.x + a.w > b.x && a.y < b.y + b.h && a.y + a.h > b.y;
}

function buildCssSelector(el) {
  if (!el || el.nodeType !== 1) return '';
  if (el.id) return `#${el.id}`;
  const parts = [];
  let cur = el;
  for (let depth = 0; cur && cur.nodeType === 1 && depth < 4; depth += 1) {
    let seg = cur.tagName.toLowerCase();
    const pcId = cur.getAttribute?.('data-pc-id');
    if (pcId) {
      parts.unshift(`${seg}[data-pc-id="${pcId}"]`);
      break;
    }
    const cls = typeof cur.className === 'string'
      ? cur.className.trim().split(/\s+/).filter(Boolean).slice(0, 2)
      : [];
    if (cls.length) seg += `.${cls.join('.')}`;
    parts.unshift(seg);
    cur = cur.parentElement;
  }
  return parts.join(' > ');
}

export function inspectElementAtPoint(clientX, clientY, ignoreHost) {
  const els = document.elementsFromPoint(clientX, clientY);
  const el = els.find((node) => node && node !== ignoreHost && !ignoreHost?.contains(node));
  if (!el || el === document.documentElement || el === document.body) return null;

  let cur = el;
  let pcId = '';
  let dwSrc = '';
  const breadcrumbs = [];
  for (let i = 0; cur && i < 6; i += 1) {
    if (!pcId && cur.getAttribute?.('data-pc-id')) pcId = cur.getAttribute('data-pc-id');
    if (!dwSrc && cur.getAttribute?.('data-dw-src')) dwSrc = cur.getAttribute('data-dw-src');
    const tag = cur.tagName?.toLowerCase();
    if (tag && tag !== 'html' && tag !== 'body') breadcrumbs.push(tag);
    cur = cur.parentElement;
  }

  const r = el.getBoundingClientRect();
  const vw = Math.max(window.innerWidth, 1);
  const vh = Math.max(window.innerHeight, 1);
  const rawLabel = (el.getAttribute?.('aria-label') || el.textContent || el.tagName || '')
    .trim()
    .replace(/\s+/g, ' ');
  const label = truncateCodePoints(rawLabel, 48);

  return {
    rect: r,
    breadcrumbs,
    spot: {
      label: label || pcId || el.tagName.toLowerCase(),
      detail: dwSrc || pcId || '',
      pcId,
      srcHint: dwSrc,
      selector: buildCssSelector(el),
      x: clamp01(r.left / vw),
      y: clamp01(r.top / vh),
      width: clamp01(r.width / vw),
      height: clamp01(r.height / vh),
    },
  };
}

function strokeToSvgPath(points) {
  if (!points || points.length < 2) return '';
  let d = `M ${points[0].x.toFixed(1)} ${points[0].y.toFixed(1)}`;
  for (let i = 1; i < points.length; i += 1) {
    d += ` L ${points[i].x.toFixed(1)} ${points[i].y.toFixed(1)}`;
  }
  return d;
}

export class ParaglideChannelElement extends HTMLElement {
  static get observedAttributes() {
    return ['endpoint', 'project-id', 'repo', 'privacy', 'theme', 'mode', 'auth-token'];
  }

  constructor() {
    super();
    this._shadow = this.attachShadow({ mode: 'open' });
    this._sessionPrefix = globalThis.crypto?.randomUUID
      ? globalThis.crypto.randomUUID().replace(/-/g, '').slice(0, 12)
      : Math.random().toString(36).slice(2, 14);
    this._errorRing = [];
    this._redactions = [];
    this._pendingDoodle = null;
    this._pendingBreadcrumbs = [];
    this._pendingTapPoint = null;
    this._cleanupCapture = null;
    this._unmount = null;
    this._unsubCapture = null;
    this._group = null;
    this._ctx = null;

    this._onKeyDown = (e) => {
      if ((e.metaKey || e.ctrlKey) && e.shiftKey && (e.key === '.' || e.code === 'Period')) {
        e.preventDefault();
        const ui = this._ctx?.views.ui();
        if (ui?.isIdle || ui?.isConfirming) this._ctx.in.openClicked();
        else this._ctx?.in.exitClicked();
        return;
      }
      if (e.key === 'Escape') {
        const ui = this._ctx?.views.ui();
        if (ui && !ui.isIdle) {
          e.preventDefault();
          if (ui.isComposing) this._ctx.in.cancelClicked();
          else this._ctx.in.exitClicked();
        }
      }
    };

    this._onWindowError = (e) => {
      if (this.privacy === 'strict') return;
      this._errorRing.push(truncateCodePoints(String(e?.message || 'Unhandled error'), 200));
      if (this._errorRing.length > 20) this._errorRing.shift();
    };
  }

  get endpoint() { return this.getAttribute('endpoint') || '/__paraglide'; }
  get projectId() { return this.getAttribute('project-id') || 'demo'; }
  get repo() { return this.getAttribute('repo') || ''; }
  get authToken() { return this.getAttribute('auth-token') || ''; }
  // Fail-closed privacy parsing: omitted or exact case-insensitive "standard" -> standard;
  // any other explicit value (e.g. "Strict", "strict", "local_only") -> strict!
  get privacy() {
    const raw = this.getAttribute('privacy');
    if (raw == null || raw.trim() === '') return 'standard';
    return raw.trim().toLowerCase() === 'standard' ? 'standard' : 'strict';
  }
  get theme() { return (this.getAttribute('theme') || '').trim().toLowerCase() === 'light' ? 'light' : 'dark'; }
  get mode() { return this.getAttribute('mode') || 'dev'; }

  connectedCallback() {
    this._syncThemeAttr();
    this._mount();
    window.addEventListener('keydown', this._onKeyDown);
    window.addEventListener('error', this._onWindowError);
  }

  disconnectedCallback() {
    window.removeEventListener('keydown', this._onKeyDown);
    window.removeEventListener('error', this._onWindowError);
    this._teardownCapture();
    this._unsubCapture?.();
    this._unmount?.();
    this._group?.dispose();
    this._unsubCapture = null;
    this._unmount = null;
    this._group = null;
    this._ctx = null;
    this._shadow.replaceChildren();
  }

  attributeChangedCallback(name) {
    if (name === 'theme') this._syncThemeAttr();
    if (name === 'privacy') {
      if (this.privacy === 'strict') this._errorRing = [];
      this._ctx?.in.privacyChanged({ strict: this.privacy === 'strict' });
    }
  }

  _syncThemeAttr() {
    if (this.theme === 'light') this.setAttribute('data-pc-variant', 'light');
    else this.removeAttribute('data-pc-variant');
  }

  _mount() {
    if (this._ctx) return;

    this._shadow.replaceChildren();
    const sheet = getShadowStyleSheet();
    if (sheet && 'adoptedStyleSheets' in this._shadow) {
      this._shadow.adoptedStyleSheets = [sheet];
    }

    const rootHandle = createOverlayRoot();
    this._shadow.appendChild(rootHandle.root);

    const self = this;
    const io = defineOverlayIo({
      effects: {
        async sendFeedback(input, ctx) {
          try {
            // P1-4: Stable idempotency key derived from `input.draftSeq` — reused across retries!
            const submissionId = `sub_${self._sessionPrefix}_${input.draftSeq}`;
            const caseId = await self._sendSubmission(submissionId, input.comment, input.spot, ctx.signal);
            self._pendingDoodle = null;
            self._pendingBreadcrumbs = [];
            self._pendingTapPoint = null;
            self._redactions = [];
            return ctx.ok(caseId);
          } catch (err) {
            return ctx.fail(`Could not send: ${err?.message || err}`);
          }
        },
      },
    });

    this._group = createMachineGroup({ clock: realClock });
    this._ctx = createOverlayContext({
      pure: overlayPure,
      io,
      ports: { host: this },
      group: this._group,
      initialData: { flow: { strict: this.privacy === 'strict', devMode: this.mode === 'dev' } },
      enforceProperties: true,
    });

    const components = {
      CornerDock: () => createCornerDock(),
      CornerTrigger: () => createCornerTrigger(),
      CueDock: () => createCueDock(),
      PointCue: () => createPointCue(),
      ComposerScrim: () => {
        const scrim = createComposerScrim();
        scrim.root.addEventListener('click', (ev) => {
          if (ev.target === scrim.root) self._ctx?.in.cancelClicked();
        });
        return scrim;
      },
      FeedbackComposer: () => {
        const comp = createFeedbackComposer();
        const field = comp.nodes.field;
        const origUpdate = comp.update.bind(comp);
        comp.update = (patch) => {
          if (patch && Object.prototype.hasOwnProperty.call(patch, 'comment')) {
            const nextVal = patch.comment == null ? '' : String(patch.comment);
            if (field.value !== nextVal) field.value = nextVal;
          }
          origUpdate(patch);
        };
        // Keep typing inside the composer isolated from host app hotkeys.
        field.addEventListener('keydown', (ev) => {
          if ((ev.metaKey || ev.ctrlKey) && ev.key === 'Enter') {
            ev.preventDefault();
            ev.stopPropagation();
            self._ctx?.in.submitClicked();
            return;
          }
          if (ev.key !== 'Escape') {
            ev.stopPropagation();
          }
        });
        queueMicrotask(() => field.focus());
        return comp;
      },
    };

    const rt = createPcmDomRuntime(this._ctx, components);
    this._unmount = mountOverlayRootDom(rootHandle, rt);

    const syncCaptureSlot = () => {
      const ui = this._ctx?.views.ui();
      if (ui?.isTapping) {
        if (!this._cleanupCapture) this._mountCaptureSurface(rootHandle);
      } else {
        this._teardownCapture();
        rootHandle.slots.capture.clear();
        if (ui?.isIdle) {
          this._redactions = [];
          this._pendingDoodle = null;
          this._pendingBreadcrumbs = [];
          this._pendingTapPoint = null;
        }
      }
    };
    this._unsubCapture = this._ctx.subscribeView('ui', syncCaptureSlot);
    syncCaptureSlot();
  }

  _mountCaptureSurface(rootHandle) {
    const shield = createCaptureShield();
    const hoverBox = createHoverHighlight();
    hoverBox.root.style.display = 'none';
    const doodleLayer = createDoodleLayer();
    const liveSvg = doodleLayer.root;
    const liveRedact = createRedactionBox();
    liveRedact.root.style.display = 'none';

    const mountedNodes = [shield.root, hoverBox.root, liveSvg, liveRedact.root];
    const renderRedactions = () => {
      const existing = mountedNodes.slice(4);
      existing.forEach((n) => n.remove());
      mountedNodes.length = 4;
      for (const r of this._redactions) {
        const box = createRedactionBox();
        box.root.style.left = `${r.x}px`;
        box.root.style.top = `${r.y}px`;
        box.root.style.width = `${r.w}px`;
        box.root.style.height = `${r.h}px`;
        mountedNodes.push(box.root);
      }
      rootHandle.slots.capture.set(mountedNodes);
    };

    let drag = null;
    shield.root.addEventListener('pointermove', (e) => {
      if (drag) {
        if (drag.kind === 'redact') {
          const x = Math.min(drag.startX, e.clientX);
          const y = Math.min(drag.startY, e.clientY);
          const w = Math.abs(e.clientX - drag.startX);
          const h = Math.abs(e.clientY - drag.startY);
          liveRedact.root.style.display = 'block';
          liveRedact.root.style.left = `${x}px`;
          liveRedact.root.style.top = `${y}px`;
          liveRedact.root.style.width = `${w}px`;
          liveRedact.root.style.height = `${h}px`;
          return;
        }
        if (!drag.moved && Math.hypot(e.clientX - drag.startX, e.clientY - drag.startY) >= 8) {
          drag.moved = true;
          hoverBox.root.style.display = 'none';
        }
        if (drag.moved) {
          drag.points.push({ x: e.clientX, y: e.clientY });
          while (liveSvg.firstChild) liveSvg.removeChild(liveSvg.firstChild);
          const path = document.createElementNS(SVG_NS, 'path');
          path.setAttribute('d', strokeToSvgPath(drag.points));
          path.setAttribute('fill', 'none');
          path.setAttribute('stroke', 'currentColor');
          path.setAttribute('stroke-width', '2.5');
          path.setAttribute('stroke-linecap', 'round');
          path.setAttribute('stroke-linejoin', 'round');
          liveSvg.appendChild(path);
        }
        return;
      }

      const inspected = inspectElementAtPoint(e.clientX, e.clientY, this);
      if (inspected) {
        hoverBox.root.style.display = 'block';
        hoverBox.root.style.left = `${inspected.rect.left}px`;
        hoverBox.root.style.top = `${inspected.rect.top}px`;
        hoverBox.root.style.width = `${inspected.rect.width}px`;
        hoverBox.root.style.height = `${inspected.rect.height}px`;
      } else {
        hoverBox.root.style.display = 'none';
      }
    });

    shield.root.addEventListener('pointerdown', (e) => {
      if (e.button !== 0) return;
      e.preventDefault();
      const inspected = inspectElementAtPoint(e.clientX, e.clientY, this);
      drag = {
        kind: e.shiftKey ? 'redact' : 'tap-or-doodle',
        startX: e.clientX,
        startY: e.clientY,
        moved: false,
        points: [{ x: e.clientX, y: e.clientY }],
        inspected,
      };
      shield.root.setPointerCapture?.(e.pointerId);
    });

    shield.root.addEventListener('pointerup', (e) => {
      if (!drag) return;
      const done = drag;
      drag = null;

      if (done.kind === 'redact') {
        liveRedact.root.style.display = 'none';
        const x = Math.min(done.startX, e.clientX);
        const y = Math.min(done.startY, e.clientY);
        const w = Math.abs(e.clientX - done.startX);
        const h = Math.abs(e.clientY - done.startY);
        if (w >= 8 && h >= 8) {
          this._redactions.push({ x, y, w, h });
          renderRedactions();
        }
        return;
      }

      const vw = Math.max(window.innerWidth, 1);
      const vh = Math.max(window.innerHeight, 1);
      this._pendingDoodle = done.moved ? done.points : null;
      this._pendingBreadcrumbs = done.inspected?.breadcrumbs || [];
      this._pendingTapPoint = { x: clamp01(e.clientX / vw), y: clamp01(e.clientY / vh) };

      const spot = done.inspected?.spot || {
        label: 'Selected area',
        detail: '',
        pcId: '',
        srcHint: '',
        selector: '',
        x: clamp01(done.startX / vw),
        y: clamp01(done.startY / vh),
        width: 0.05,
        height: 0.05,
      };
      this._ctx?.in.spotTapped({ spot });
    });

    renderRedactions();
    this._cleanupCapture = () => {
      shield.destroy();
      hoverBox.destroy();
      doodleLayer.destroy();
      liveRedact.destroy();
    };
  }

  _teardownCapture() {
    if (this._cleanupCapture) {
      this._cleanupCapture();
      this._cleanupCapture = null;
    }
  }

  async _sendSubmission(id, commentText, spot, signal) {
    const isStrict = this.privacy === 'strict';
    const vw = Math.max(window.innerWidth, 1);
    const vh = Math.max(window.innerHeight, 1);
    const targetRepo = this.repo || (this.mode === 'dev' ? 'local/dev' : this.projectId);
    const destinationVisibility = 'private';
    const privacyMode = isStrict ? 'strict' : 'standard';

    const normalizedRedactions = isStrict
      ? []
      : this._redactions.map((r) => ({
          x: clamp01(r.x / vw),
          y: clamp01(r.y / vh),
          width: clamp01(r.w / vw),
          height: clamp01(r.h / vh),
        }));

    const targets = [];
    if (!isStrict && spot) {
      const box = { x: spot.x, y: spot.y, w: spot.width, h: spot.height };
      const redacted = normalizedRedactions.some((r) =>
        rectsOverlap({ x: r.x, y: r.y, w: r.width, h: r.height }, box),
      );
      targets.push({
        pc_id: spot.pcId || null,
        src_hint: spot.srcHint || null,
        selector: spot.selector || null,
        label: redacted ? null : (spot.label || null),
        text_preview: redacted ? null : (spot.label || null),
        breadcrumbs: this._pendingBreadcrumbs || [],
        rect: { x: spot.x, y: spot.y, width: spot.width, height: spot.height },
      });
    }

    const marks = [];
    if (!isStrict) {
      if (this._pendingDoodle?.length >= 2) {
        marks.push({
          kind: 'doodle',
          points: this._pendingDoodle.map((pt) => [clamp01(pt.x / vw), clamp01(pt.y / vh)]),
        });
      }
      if (this._pendingTapPoint) {
        marks.push({
          kind: 'pin',
          pin_number: 1,
          x: this._pendingTapPoint.x,
          y: this._pendingTapPoint.y,
          text: commentText,
        });
      }
      for (const rect of normalizedRedactions) {
        marks.push({ kind: 'solid_redact', rect });
      }
    }

    const capture = {
      note: commentText,
      targets,
      marks,
      screenshots: {},
      context: {
        app: this.projectId,
        env: this.mode,
        // Strip query string by default so URL tokens/secrets never leak into captures.
        route: isStrict ? null : window.location.pathname,
        recent_errors: isStrict ? [] : this._errorRing.slice(-10),
      },
    };

    const payloadSha = await canonicalConsentSha256(capture, targetRepo, destinationVisibility, privacyMode);
    const headers = { 'Content-Type': 'application/json' };
    const token =
      typeof this.getAuthToken === 'function'
        ? await this.getAuthToken()
        : this.authToken;
    if (token) {
      headers.Authorization = `Bearer ${token}`;
    }
    const res = await fetch(`${this.endpoint}/v1/submissions/${encodeURIComponent(id)}`, {
      method: 'PUT',
      headers,
      signal,
      body: JSON.stringify({
        submission_id: id,
        privacy_mode: privacyMode,
        capture,
        consent: {
          payload_sha256: payloadSha,
          target_repo: targetRepo,
          destination_visibility: destinationVisibility,
        },
      }),
    });

    if (!res.ok) {
      const text = await res.text().catch(() => '');
      throw new Error(`HTTP ${res.status}${text ? ` — ${text.slice(0, 120)}` : ''}`);
    }
    const data = await res.json();
    return data.case_id || id;
  }
}

if (typeof customElements !== 'undefined' && !customElements.get('paraglide-channel')) {
  customElements.define('paraglide-channel', ParaglideChannelElement);
}

/**
 * 1-line idempotent drop-in host integration for React, Straight Metal DOM, Tauri, and plain web apps.
 *
 * - In local dev (`mode: 'dev'`): talks to same-origin `/__paraglide` served transparently by `paraglideVite()`.
 * - In staging / production: talks to `endpoint` (e.g. `VITE_PARAGLIDE_URL`) with signed Bearer auth.
 * - Returns an unmount/update handle; safe to call repeatedly under HMR.
 */
export function mountParaglide(options = {}) {
  if (typeof document === 'undefined' || !document.body) {
    return { element: null, update() {}, unmount() {} };
  }
  const existing = document.querySelector('paraglide-channel[data-paraglide-managed="true"]');
  const el = existing || document.createElement('paraglide-channel');
  el.setAttribute('data-paraglide-managed', 'true');

  const applyOptions = (opts) => {
    if (opts.endpoint) el.setAttribute('endpoint', opts.endpoint);
    else if (!el.getAttribute('endpoint')) el.setAttribute('endpoint', '/__paraglide');
    if (opts.projectId) el.setAttribute('project-id', opts.projectId);
    if (opts.repo) el.setAttribute('repo', opts.repo);
    if (opts.mode) el.setAttribute('mode', opts.mode);
    if (opts.theme) el.setAttribute('theme', opts.theme);
    if (opts.privacy) el.setAttribute('privacy', opts.privacy);
    if (opts.authToken) el.setAttribute('auth-token', opts.authToken);
    if (typeof opts.getAuthToken === 'function') {
      el.getAuthToken = opts.getAuthToken;
    }
  };

  applyOptions(options);
  const attach = () => {
    if (!el.isConnected) {
      document.body.appendChild(el);
    }
  };
  let cancelled = false;
  if (options.probeHealth && typeof fetch === 'function') {
    const base = String(options.endpoint || '/__paraglide').replace(/\/$/, '');
    fetch(`${base}/healthz`, { method: 'GET', credentials: 'same-origin' })
      .then((res) => {
        if (!cancelled && res.ok) attach();
      })
      .catch(() => {
        // Fail closed: keep feedback channel unmounted when endpoint is not enabled.
      });
  } else {
    attach();
  }
  return {
    element: el,
    update: applyOptions,
    unmount: () => {
      cancelled = true;
      if (el.isConnected) el.remove();
    },
  };
}
