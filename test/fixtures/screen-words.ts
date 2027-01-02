/** British spelling, and words that only make sense inside the code. */
export const NOT_ON_SCREEN: readonly RegExp[] = [
  /colour|flavour|litre|\bgrey\b|labelled|recognis|organis|customis/iu,
  /\b(?:new|create|created) (?:tap|keg|beverage|filled keg|fill|source|destination)\b/iu,
  /\bphysical\b|\btare\b|\bbaseline|\brebaselin|\bhysteresis\b/iu,
  /\bcandidate|\barbitrat|\bauthoritative\b|\bauthority\b|\bepoch\b|\bprojection\b/iu,
  /\bASCII\b|\bdigest|\bmetadata\b|\bpayloads?\b(?! format)|\blifecycle\b|\bservice\b/iu,
  /\boperator|\bbounded\b|\bheuristic|\bdeterministic\b|\benrichment\b|\bsafe (?:error|source|header)/iu,
  /\breceipts?\b|\breconnect horizon\b|\bleased\b|\bterminal\b|\bpruning\b/iu,
  /\bdegraded\b|not configured\b|not_configured|\baggregate\b|\binherit/iu,
  /\(m[lL]\)|\(g\)|\(mm\)|\(kPa\)|\(ms\)|\(seconds\) \d{3}/u,
];
