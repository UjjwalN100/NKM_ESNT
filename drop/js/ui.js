import { isSafeHttpUrl } from './security.js';

/**
 * Small Zero-XSS DOM helper. Text nodes are always inserted via createTextNode / textContent.
 */
export function el(tag, options = {}, children = []) {
  const node = document.createElement(tag);
  if (options.className) node.className = options.className;
  if (options.text !== undefined) node.textContent = String(options.text);

  if (options.attrs) {
    for (const [key, value] of Object.entries(options.attrs)) {
      if (value !== undefined && value !== null) {
        node.setAttribute(key, String(value));
      }
    }
  }

  for (const child of children) {
    if (child === null || child === undefined || child === false) continue;
    if (typeof child === 'string' || typeof child === 'number') {
      node.appendChild(document.createTextNode(String(child)));
    } else {
      node.appendChild(child);
    }
  }

  return node;
}

/**
 * Renders a plain-text snippet safely.
 * Only converts exact http: / https: URLs into clickable links (blocks javascript:/data:).
 */
export function renderSafeSnippetContent(container, rawText) {
  const text = String(rawText || '');
  const urlRe = /(https?:\/\/[^\s<>'"]+)/gi;
  const frag = document.createDocumentFragment();

  let lastIndex = 0;
  let match;
  while ((match = urlRe.exec(text)) !== null) {
    if (match.index > lastIndex) {
      frag.appendChild(document.createTextNode(text.slice(lastIndex, match.index)));
    }

    const candidate = match[1];
    if (isSafeHttpUrl(candidate)) {
      const link = el('a', {
        text: candidate,
        attrs: {
          href: candidate,
          target: '_blank',
          rel: 'noopener noreferrer',
        },
      });
      frag.appendChild(link);
    } else {
      frag.appendChild(document.createTextNode(candidate));
    }

    lastIndex = match.index + candidate.length;
  }

  if (lastIndex < text.length) {
    frag.appendChild(document.createTextNode(text.slice(lastIndex)));
  }

  container.replaceChildren(frag);
}

/**
 * Generates a crisp QR code image using qrcode-generator (zero innerHTML).
 */
export function renderQrCode(imgEl, fallbackEl, urlText) {
  if (typeof window.qrcode !== 'function') {
    imgEl.hidden = true;
    fallbackEl.textContent = 'QR unavailable offline — use the copy link button.';
    fallbackEl.hidden = false;
    return;
  }

  try {
    const qr = window.qrcode(0, 'M');
    qr.addData(urlText);
    qr.make();
    imgEl.src = qr.createDataURL(6, 2);
    imgEl.hidden = false;
    fallbackEl.hidden = true;
  } catch {
    imgEl.hidden = true;
    fallbackEl.textContent = 'Could not generate QR — copy the link instead.';
    fallbackEl.hidden = false;
  }
}

export function createSnippetCard({ direction, text, timestamp, onCopy }) {
  const body = el('p', { className: 'snippet-body' });
  renderSafeSnippetContent(body, text);

  const copyBtn = el('button', {
    className: 'btn btn-secondary btn-compact',
    text: 'Copy',
    attrs: { type: 'button' },
  });
  copyBtn.addEventListener('click', () => onCopy(text, copyBtn));

  return el('div', { className: 'snippet-item' }, [
    el('div', { className: 'snippet-meta' }, [
      el('span', { text: `${direction} · ${timestamp}` }),
      copyBtn,
    ]),
    body,
  ]);
}
