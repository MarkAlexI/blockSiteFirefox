export function normalizePathRule(input) {
  try {
    if (typeof input !== 'string') return input;
    // Let URL serialize the path; decoding first turns %2F, %3F and %23
    // into structural separators and can change the target being blocked.
    // Apply URL preprocessing before detecting an optional http(s) scheme.
    // C0/space padding is ignored only at the edges; internal path controls
    // still need URL serialization, while TAB/LF/CR disappear everywhere.
    let start = 0, end = input.length;
    while (start < end && input.charCodeAt(start) <= 0x20) start++;
    while (end > start && input.charCodeAt(end - 1) <= 0x20) end--;
    const normalizedInput = input.slice(start, end).replace(/[\t\n\r]/g, '');
    if (!normalizedInput) return '';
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
