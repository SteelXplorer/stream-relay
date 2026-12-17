// Findet alle Texte in einem Skript und bildet daraus die Schlüssel für src/en.mjs. Nur für die Tests.
export function literals(src, from = 0, to = src.length) {
  const out = []; let i = from, prev = '';
  const tpl = (start) => { // hinter dem öffnenden Backtick
    let k = start;
    for (;;) {
      if (src[k] === '\\') { k += 2; continue; }
      if (src[k] === '`') return k + 1;
      if (src[k] === '$' && src[k + 1] === '{') { k = code(k + 2, true); continue; }
      k++;
    }
  };
  function code(start, inner) {
    let k = start, depth = 0, last = '(';
    while (k < to) {
      const c = src[k];
      if (inner && c === '}' && depth === 0) return k + 1;
      if (c === '{') depth++; if (c === '}') depth--;
      if (c === '/' && src[k + 1] === '/') { k = src.indexOf('\n', k); if (k < 0) return to; continue; }
      if (c === '/' && src[k + 1] === '*') { k = src.indexOf('*/', k) + 2; continue; }
      if (c === '/' && /[(,=:[!&|?{};\n>]/.test(last)) { let cls = false; k++; while (src[k] !== '/' || cls) { if (src[k] === '\\') k++; else if (src[k] === '[') cls = true; else if (src[k] === ']') cls = false; k++; } k++; last = '/x'; continue; }
      if (c === "'" || c === '"') { const s = k++; while (src[k] !== c) { if (src[k] === '\\') k++; k++; } k++; out.push({ s, e: k, raw: src.slice(s + 1, k - 1), kind: c, tagged: false }); last = 'x'; continue; }
      if (c === '`') { const s = k, o = { s, kind: '`', tagged: /\b(t|tr)$/.test(src.slice(Math.max(0, s - 3), s)) }; out.push(o); k = tpl(k + 1); o.e = k; o.raw = src.slice(s + 1, k - 1); last = 'x'; continue; }
      if (!/\s/.test(c)) last = c;
      k++;
    }
    return k;
  }
  code(i, false);
  return out;
}
export function keyOf(raw) { // Vorlage -> Schlüssel mit {0}
  let out = '', n = 0;
  for (let k = 0; k < raw.length; k++) {
    if (raw[k] === '\\') { out += raw[k + 1] === 'n' ? '\n' : raw[k + 1]; k++; continue; }
    if (raw[k] === '$' && raw[k + 1] === '{') {
      let d = 1; k += 2;
      while (d) { if (raw[k] === '{') d++; else if (raw[k] === '}') d--; k++; } k--; out += `{${n++}}`; continue;
    }
    out += raw[k];
  }
  return out;
}
