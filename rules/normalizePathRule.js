export function normalizePathRule(input) {
  try {
    if (typeof input !== 'string') return input;
    // Let URL serialize the path; decoding first turns %2F, %3F and %23
    // into structural separators and can change the target being blocked.
    // URL removes ASCII TAB/LF/CR. Strip them before scheme detection too,
    // so a split http(s) scheme is not mistaken for a bare hostname.
    const normalizedInput = input.replace(/[\t\n\r]/g, '');
    const urlString = /^https?:/i.test(normalizedInput) ? normalizedInput : `https://${normalizedInput}`;
    const url = new URL(urlString);
    
    // host preserves serialized non-default ports as part of the URL filter.
    const host = url.host.replace(/^www\./, '');
    const pathname = url.pathname.replace(/\/+$/, '');

    return host + pathname;
  } catch(e) {
    return input;
  }
}
