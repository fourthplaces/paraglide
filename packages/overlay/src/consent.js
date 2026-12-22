// Pure cross-language consent digest v2 — byte-for-byte identical to
// `crates/paraglide/src/domain.rs::canonical_consent_sha256`.

export function clamp01(v) {
  return Math.max(0, Math.min(1, Number.isFinite(v) ? v : 0));
}

export function normBp(v) {
  return Math.round(clamp01(v) * 10000);
}

export function truncateCodePoints(str, maxLen) {
  const s = String(str ?? '');
  const cps = Array.from(s);
  return cps.length > maxLen ? cps.slice(0, maxLen).join('') : s;
}

export function buildCanonicalConsentTuple(capture, targetRepo, destinationVisibility, privacyMode) {
  const targets = (capture.targets || []).map((t) => [
    t.pc_id || '',
    t.inst_id || '',
    t.src_hint || '',
    t.layer_id || '',
    t.selector || '',
    t.label || '',
    t.text_preview || '',
    t.breadcrumbs || [],
    [normBp(t.rect.x), normBp(t.rect.y), normBp(t.rect.width), normBp(t.rect.height)],
  ]);
  const marks = (capture.marks || []).map((m) => {
    if (m.kind === 'doodle') {
      return ['doodle', (m.points || []).map((p) => [normBp(p[0]), normBp(p[1])])];
    }
    if (m.kind === 'arrow') {
      return ['arrow', [normBp(m.from[0]), normBp(m.from[1])], [normBp(m.to[0]), normBp(m.to[1])]];
    }
    if (m.kind === 'pin') {
      return ['pin', m.pin_number, normBp(m.x), normBp(m.y), m.text];
    }
    return [
      'solid_redact',
      [normBp(m.rect.x), normBp(m.rect.y), normBp(m.rect.width), normBp(m.rect.height)],
    ];
  });
  return [
    2,
    capture.note,
    targetRepo,
    destinationVisibility,
    privacyMode,
    capture.context.app,
    capture.context.commit || '',
    capture.context.version || '',
    capture.context.env || '',
    capture.context.route || '',
    capture.context.recent_errors || [],
    capture.screenshots?.annotated_blob_id || '',
    capture.screenshots?.clean_blob_id || '',
    targets,
    marks,
  ];
}

export async function canonicalConsentSha256(capture, targetRepo, destinationVisibility, privacyMode) {
  const canonical = buildCanonicalConsentTuple(capture, targetRepo, destinationVisibility, privacyMode);
  const bytes = new TextEncoder().encode(JSON.stringify(canonical));
  const digest = await globalThis.crypto.subtle.digest('SHA-256', bytes);
  return Array.from(new Uint8Array(digest))
    .map((b) => b.toString(16).padStart(2, '0'))
    .join('');
}
