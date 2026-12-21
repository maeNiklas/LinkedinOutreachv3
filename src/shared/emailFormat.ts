// Shared email formatting helpers for Gmail API (multipart/alternative), SMTP, and AI generation

export function normalizeEmailBody(raw: string): string {
  return raw
    .replace(/\r\n/g, '\n')
    .replace(/\r/g, '\n')
    .replace(/\\r\\n/g, '\n')
    .replace(/\\n/g, '\n')
    .split('\n')
    .map((line) => line.replace(/[ \t]+$/g, ''))
    .join('\n')
    .replace(/\n{3,}/g, '\n\n')
    .trim();
}

export function toPlainTextCrlf(raw: string): string {
  return normalizeEmailBody(raw).replace(/\n/g, '\r\n');
}

function escapeHtml(text: string): string {
  return text
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');
}

export function formatEmailHtml(raw: string): string {
  const normalized = normalizeEmailBody(raw);
  const paragraphs = normalized ? normalized.split(/\n{2,}/) : [''];

  const htmlParagraphs = paragraphs.map((paragraph, index) => {
    const isLast = index === paragraphs.length - 1;
    const escaped = escapeHtml(paragraph).replace(/\n/g, '<br />');
    const marginBottom = isLast ? '0' : '14px';
    return `<p style="margin:0 0 ${marginBottom} 0;line-height:1.6;">${escaped}</p>`;
  });

  return [
    '<!DOCTYPE html>',
    '<html lang="sv">',
    '<head><meta charset="UTF-8" /></head>',
    '<body style="margin:0;padding:0;font-family:-apple-system,BlinkMacSystemFont,\'Segoe UI\',Roboto,Helvetica,Arial,sans-serif;font-size:15px;color:#1e293b;">',
    htmlParagraphs.join('\n'),
    '</body>',
    '</html>',
  ].join('\n');
}
