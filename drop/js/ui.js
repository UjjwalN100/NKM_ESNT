import { formatBytes, isSafeHttpUrl } from './security.js';
import { QUEUE_STATUS } from './state.js';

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

const QUEUE_STATUS_META = {
  [QUEUE_STATUS.QUEUED]: { label: 'Queued', cls: 'queue-pill queue-pill-muted' },
  [QUEUE_STATUS.HASHING]: { label: 'Hashing…', cls: 'queue-pill queue-pill-active' },
  [QUEUE_STATUS.AWAITING_CONSENT]: { label: 'Awaiting Consent', cls: 'queue-pill queue-pill-active' },
  [QUEUE_STATUS.SENDING]: { label: 'Sending', cls: 'queue-pill queue-pill-active' },
  [QUEUE_STATUS.SENT]: { label: 'Sent', cls: 'queue-pill queue-pill-sent' },
  [QUEUE_STATUS.DECLINED]: { label: 'Declined', cls: 'queue-pill queue-pill-muted' },
  [QUEUE_STATUS.FAILED]: { label: 'Failed', cls: 'queue-pill queue-pill-fail' },
  [QUEUE_STATUS.CANCELLED]: { label: 'Cancelled', cls: 'queue-pill queue-pill-muted' },
};

/**
 * Renders the sender multi-file queue using strictly safe DOM nodes (Zero-XSS).
 */
export function renderSendQueue(container, queue, onRemove) {
  const frag = document.createDocumentFragment();

  for (const item of queue) {
    const meta = QUEUE_STATUS_META[item.status] || {
      label: item.status,
      cls: 'queue-pill',
    };
    const pct =
      item.status === QUEUE_STATUS.SENDING && item.size > 0
        ? ` ${Math.min(100, Math.round((item.progressBytes / item.size) * 100))}%`
        : '';

    const detail = item.error ? `${formatBytes(item.size)} · ${item.error}` : formatBytes(item.size);
    const actions = [];
    if (item.status === QUEUE_STATUS.QUEUED) {
      const removeBtn = el('button', {
        className: 'btn btn-ghost btn-compact',
        text: 'Remove',
        attrs: { type: 'button', 'aria-label': `Remove ${item.name} from queue` },
      });
      removeBtn.addEventListener('click', () => onRemove(item.id));
      actions.push(removeBtn);
    }

    frag.appendChild(
      el('div', { className: 'file-row', attrs: { 'data-queue-id': item.id } }, [
        el('div', { className: 'file-row-top' }, [
          el('div', { className: 'file-row-info' }, [
            el('p', { className: 'file-row-name', text: item.name }),
            el('p', { className: 'file-row-meta', text: detail }),
          ]),
          el('span', { className: meta.cls, text: `${meta.label}${pct}` }),
        ]),
        actions.length > 0 ? el('div', { className: 'file-row-actions' }, actions) : null,
      ]),
    );
  }

  container.replaceChildren(frag);
}

/**
 * Renders the append-only Received Files session list (most recent first, Zero-XSS).
 */
export function renderReceivedList(container, items, handlers) {
  const frag = document.createDocumentFragment();

  for (const entry of items) {
    const badge = el('span', {
      className: entry.verified ? 'verify-badge verify-ok' : 'verify-badge verify-fail',
      text: entry.verified ? 'Verified (SHA-256)' : 'Integrity Failed / Mismatch',
    });

    const actions = [];
    if (entry.verified && entry.downloadUrl) {
      const saveBtn = el('button', {
        className: 'btn btn-primary btn-compact',
        text: 'Save File',
        attrs: { type: 'button', 'aria-label': `Save ${entry.name}` },
      });
      saveBtn.addEventListener('click', () => handlers.onSave(entry.id));
      actions.push(saveBtn);
    }

    const dismissBtn = el('button', {
      className: 'btn btn-ghost btn-compact',
      text: 'Dismiss',
      attrs: { type: 'button', 'aria-label': `Dismiss ${entry.name}` },
    });
    dismissBtn.addEventListener('click', () => handlers.onDismiss(entry.id));
    actions.push(dismissBtn);

    let thumbWrap = null;
    if (entry.verified && entry.previewMime && entry.downloadUrl) {
      const thumbImg = el('img', {
        className: 'rx-thumb-img',
        attrs: {
          src: entry.downloadUrl,
          alt: `Preview of ${entry.name}`,
          loading: 'lazy',
          decoding: 'async',
        },
      });
      const toggleBtn = el(
        'button',
        {
          className: entry.expanded ? 'rx-thumb-btn is-expanded' : 'rx-thumb-btn',
          attrs: {
            type: 'button',
            'aria-expanded': String(Boolean(entry.expanded)),
            'aria-label': entry.expanded
              ? `Collapse preview for ${entry.name}`
              : `Expand preview for ${entry.name}`,
          },
        },
        [thumbImg],
      );
      toggleBtn.addEventListener('click', () => handlers.onTogglePreview?.(entry.id));
      thumbImg.addEventListener('error', () => {
        toggleBtn.remove();
      });
      thumbWrap = toggleBtn;
    }

    frag.appendChild(
      el('div', { className: 'file-row', attrs: { 'data-received-id': entry.id } }, [
        el('div', { className: 'file-row-top' }, [
          el('div', { className: 'file-row-main' }, [
            !entry.expanded ? thumbWrap : null,
            el('div', { className: 'file-row-info' }, [
              el('p', { className: 'file-row-name', text: entry.name }),
              el('p', { className: 'file-row-meta', text: `${formatBytes(entry.size)} · ${entry.reason}` }),
            ]),
          ]),
          badge,
        ]),
        entry.expanded ? thumbWrap : null,
        entry.actualHash
          ? el('p', { className: 'mono hash-line', text: `SHA-256: ${entry.actualHash}` })
          : null,
        el('div', { className: 'file-row-actions' }, actions),
      ]),
    );
  }

  container.replaceChildren(frag);
}
