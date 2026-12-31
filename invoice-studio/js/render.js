import { calculateLineTotal, calculateTotals } from './calc.js';
import { formatCurrency, formatDate, formatPercent } from './format.js';
import { sanitizeLogoDataUrl } from './state.js';

/**
 * Small Zero-XSS DOM helper. Text nodes are always inserted via document.createTextNode().
 */
function el(tag, options = {}, children = []) {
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

function buildPartyLines(party) {
  const lines = [];
  if (party.address) lines.push(party.address);
  const contacts = [party.email, party.phone].filter(Boolean).join(' · ');
  if (contacts) lines.push(contacts);
  if (party.taxId) lines.push(`Tax / GST ID: ${party.taxId}`);
  return lines.join('\n');
}

/**
 * Renders the dynamic line-item editor rows using safe DOM APIs.
 */
export function renderLineItemRows(container, state, handlers) {
  const frag = document.createDocumentFragment();

  state.items.forEach((item, index) => {
    const descId = `item-desc-${item.id}`;
    const qtyId = `item-qty-${item.id}`;
    const rateId = `item-rate-${item.id}`;
    const amountId = `item-amount-${item.id}`;

    const removeBtn = el('button', {
      className: 'btn-icon-danger',
      text: 'Remove',
      attrs: {
        type: 'button',
        'aria-label': `Remove line item ${index + 1}`,
      },
    });
    removeBtn.addEventListener('click', () => handlers.onRemove(item.id));

    const descInput = el('input', {
      attrs: {
        type: 'text',
        id: descId,
        value: item.description,
        placeholder: 'Service or product description',
      },
    });
    descInput.value = item.description;
    descInput.addEventListener('input', (e) => handlers.onChange(item.id, 'description', e.target.value));

    const qtyInput = el('input', {
      attrs: {
        type: 'number',
        id: qtyId,
        min: '0',
        step: 'any',
        placeholder: '1',
      },
    });
    qtyInput.value = String(item.quantity);
    qtyInput.addEventListener('input', (e) => handlers.onChange(item.id, 'quantity', e.target.value));
    qtyInput.addEventListener('change', (e) => {
      const clamped = Number(e.target.value);
      e.target.value = !Number.isFinite(clamped) || clamped < 0 ? '0' : String(clamped);
    });

    const rateInput = el('input', {
      attrs: {
        type: 'number',
        id: rateId,
        min: '0',
        step: '0.01',
        placeholder: '0.00',
      },
    });
    rateInput.value = String(item.rate);
    rateInput.addEventListener('input', (e) => handlers.onChange(item.id, 'rate', e.target.value));
    rateInput.addEventListener('change', (e) => {
      const clamped = Number(e.target.value);
      e.target.value = !Number.isFinite(clamped) || clamped < 0 ? '0' : String(clamped);
    });

    const amountValue = el('div', {
      className: 'item-amount-value',
      text: formatCurrency(calculateLineTotal(item), state.currency),
      attrs: {
        id: amountId,
        'data-item-total': item.id,
      },
    });

    const row = el('div', { className: 'item-row', attrs: { 'data-item-id': item.id } }, [
      el('div', { className: 'item-row-top' }, [
        el('span', { className: 'item-row-index', text: `Item #${index + 1}` }),
        removeBtn,
      ]),
      el('div', { className: 'field' }, [
        el('label', { text: 'Description', attrs: { for: descId } }),
        descInput,
      ]),
      el('div', { className: 'item-row-nums' }, [
        el('div', { className: 'field' }, [
          el('label', { text: 'Qty', attrs: { for: qtyId } }),
          qtyInput,
        ]),
        el('div', { className: 'field' }, [
          el('label', { text: 'Unit Rate', attrs: { for: rateId } }),
          rateInput,
        ]),
        el('div', { className: 'item-amount-box' }, [
          el('span', { className: 'item-amount-label', text: 'Amount' }),
          amountValue,
        ]),
      ]),
    ]);

    frag.appendChild(row);
  });

  container.replaceChildren(frag);
}

/**
 * Updates only the computed line total badges inside the editor rows
 * so typing in an input never loses focus.
 */
export function updateEditorLineTotals(container, state) {
  const totalsById = new Map(
    state.items.map((item) => [item.id, formatCurrency(calculateLineTotal(item), state.currency)]),
  );
  const badges = container.querySelectorAll('[data-item-total]');
  for (const badge of badges) {
    const formatted = totalsById.get(badge.dataset.itemTotal);
    if (formatted !== undefined) {
      badge.textContent = formatted;
    }
  }
}

/**
 * Renders the full A4 live document preview using strictly safe DOM nodes (Zero-XSS).
 */
export function renderPreview(container, state) {
  const isEstimate = state.docMode === 'estimate';
  const docTitle = isEstimate ? 'Estimate' : 'Invoice';
  const numberLabel = isEstimate ? 'Estimate #' : 'Invoice #';
  const dueLabel = isEstimate ? 'Valid Until' : 'Due Date';
  const totals = calculateTotals(state);
  const money = (amount) => formatCurrency(amount, state.currency);

  // Header
  const safeLogoUrl = sanitizeLogoDataUrl(state.logoDataUrl);
  const logoNode = safeLogoUrl
    ? el('img', {
        className: 'doc-logo',
        attrs: {
          src: safeLogoUrl,
          alt: state.sender.name ? `${state.sender.name} logo` : 'Business logo',
        },
      })
    : null;

  const senderLines = buildPartyLines(state.sender);
  const header = el('header', { className: 'doc-header' }, [
    el('div', { className: 'doc-sender-wrap' }, [
      logoNode,
      el('h2', {
        className: state.sender.name ? 'doc-sender-name' : 'doc-sender-name doc-placeholder',
        text: state.sender.name || 'Your Business Name',
      }),
      el('div', {
        className: senderLines ? 'doc-sender-meta' : 'doc-sender-meta doc-placeholder',
        text: senderLines || 'Add your address, email, and optional Tax/GST ID',
      }),
    ]),
    el('div', { className: 'doc-title-block' }, [
      el('div', { className: 'doc-badge', text: docTitle }),
      el('table', { className: 'doc-meta-table' }, [
        el('tbody', {}, [
          el('tr', {}, [
            el('th', { text: numberLabel }),
            el('td', { text: state.docNumber || '—' }),
          ]),
          el('tr', {}, [
            el('th', { text: 'Issue Date' }),
            el('td', { text: formatDate(state.issueDate) }),
          ]),
          el('tr', {}, [
            el('th', { text: dueLabel }),
            el('td', { text: formatDate(state.dueDate) }),
          ]),
        ]),
      ]),
    ]),
  ]);

  // Bill To / Summary
  const clientLines = buildPartyLines(state.client);
  const parties = el('section', { className: 'doc-parties' }, [
    el('div', {}, [
      el('h3', { className: 'doc-section-label', text: isEstimate ? 'Prepared For' : 'Bill To' }),
      el('p', {
        className: state.client.name ? 'doc-party-name' : 'doc-party-name doc-placeholder',
        text: state.client.name || 'Client Name / Company',
      }),
      el('div', {
        className: clientLines ? 'doc-party-details' : 'doc-party-details doc-placeholder',
        text: clientLines || 'Client address, contact, and optional Tax/GST ID',
      }),
    ]),
    el('div', {}, [
      el('h3', { className: 'doc-section-label', text: 'Currency & Summary' }),
      el('div', { className: 'doc-party-details' }, [
        el('div', { text: `Currency: ${state.currency}` }),
        el('div', { text: `Items: ${state.items.length}` }),
        el('div', {
          text: `${isEstimate ? 'Estimated Total' : 'Amount Due'}: ${money(totals.total)}`,
        }),
      ]),
    ]),
  ]);

  // Line Items Table
  const tbodyChildren =
    state.items.length === 0
      ? [
          el('tr', { className: 'doc-empty-row' }, [
            el('td', { text: 'No line items yet. Add an item from the editor.', attrs: { colspan: '5' } }),
          ]),
        ]
      : state.items.map((item, idx) =>
          el('tr', {}, [
            el('td', { className: 'col-idx', text: String(idx + 1) }),
            el('td', {
              className: item.description ? '' : 'doc-placeholder',
              text: item.description || 'Item description',
            }),
            el('td', { className: 'num col-qty', text: String(item.quantity ?? 0) }),
            el('td', { className: 'num col-rate', text: money(Number(item.rate) || 0) }),
            el('td', { className: 'num col-total', text: money(totals.lineTotals[idx] ?? 0) }),
          ]),
        );

  const table = el('table', { className: 'doc-table' }, [
    el('thead', {}, [
      el('tr', {}, [
        el('th', { text: '#' }),
        el('th', { text: 'Description' }),
        el('th', { className: 'num', text: 'Qty' }),
        el('th', { className: 'num', text: 'Rate' }),
        el('th', { className: 'num', text: 'Amount' }),
      ]),
    ]),
    el('tbody', {}, tbodyChildren),
  ]);

  // Totals Breakdown
  const totalRows = [
    el('tr', {}, [
      el('td', { text: 'Subtotal' }),
      el('td', { className: 'num', text: money(totals.subtotal) }),
    ]),
  ];

  if (totals.discountPercent > 0) {
    totalRows.push(
      el('tr', {}, [
        el('td', { text: `Discount (${formatPercent(totals.discountPercent)})` }),
        el('td', { className: 'num', text: `−${money(totals.discountAmount)}` }),
      ]),
    );
    totalRows.push(
      el('tr', {}, [
        el('td', { text: 'Taxable Amount' }),
        el('td', { className: 'num', text: money(totals.taxableAmount) }),
      ]),
    );
  }

  const taxLabel = state.taxLabel || 'Tax';
  if (state.gstSplit) {
    totalRows.push(
      el('tr', {}, [
        el('td', { text: `CGST (${formatPercent(totals.halfTaxPercent)})` }),
        el('td', { className: 'num', text: money(totals.cgstAmount) }),
      ]),
    );
    totalRows.push(
      el('tr', {}, [
        el('td', { text: `SGST (${formatPercent(totals.halfTaxPercent)})` }),
        el('td', { className: 'num', text: money(totals.sgstAmount) }),
      ]),
    );
  } else {
    totalRows.push(
      el('tr', {}, [
        el('td', { text: `${taxLabel} (${formatPercent(totals.taxPercent)})` }),
        el('td', { className: 'num', text: money(totals.taxAmount) }),
      ]),
    );
  }

  totalRows.push(
    el('tr', { className: 'total-row' }, [
      el('td', { text: isEstimate ? 'Total Estimate' : 'Total Due' }),
      el('td', { className: 'num', text: money(totals.total) }),
    ]),
  );

  const calcNoteText = state.gstSplit
    ? `Discount applied before tax. CGST + SGST sum exactly to ${money(totals.taxAmount)}.`
    : 'Discount is applied to subtotal before tax.';

  const totalsBlock = el('div', { className: 'doc-totals-wrap' }, [
    el('div', {}, [
      el('table', { className: 'doc-totals' }, [el('tbody', {}, totalRows)]),
      el('p', { className: 'doc-calc-note', text: calcNoteText }),
    ]),
  ]);

  // Footer: Payment details & Notes
  const hasFooterContent = Boolean(state.paymentDetails.trim() || state.notes.trim());
  const footerGrid = hasFooterContent
    ? el('section', { className: 'doc-footer-grid' }, [
        el('div', {}, [
          state.paymentDetails.trim()
            ? el('h3', { className: 'doc-section-label', text: 'Payment Details' })
            : null,
          state.paymentDetails.trim()
            ? el('p', { className: 'doc-footer-text', text: state.paymentDetails })
            : null,
        ]),
        el('div', {}, [
          state.notes.trim()
            ? el('h3', { className: 'doc-section-label', text: 'Notes & Terms' })
            : null,
          state.notes.trim()
            ? el('p', { className: 'doc-footer-text', text: state.notes })
            : null,
        ]),
      ])
    : null;

  const sigName = (state.signatureName || '').trim();
  const sigTitle = (state.signatureTitle || '').trim();
  const signatureBlock =
    state.showSignature && (sigName || sigTitle)
      ? el('section', { className: 'doc-signature-wrap' }, [
          el('div', { className: 'doc-signature-box' }, [
            el('div', { className: 'doc-signature-line', attrs: { 'aria-hidden': 'true' } }),
            el('p', { className: 'doc-signature-label', text: 'Authorized By' }),
            sigName ? el('p', { className: 'doc-signature-name', text: sigName }) : null,
            sigTitle ? el('p', { className: 'doc-signature-title', text: sigTitle }) : null,
          ]),
        ])
      : null;

  const frag = document.createDocumentFragment();
  frag.appendChild(header);
  frag.appendChild(parties);
  frag.appendChild(table);
  frag.appendChild(totalsBlock);
  if (footerGrid) frag.appendChild(footerGrid);
  if (signatureBlock) frag.appendChild(signatureBlock);

  container.replaceChildren(frag);
}

function formatShortTimestamp(isoString) {
  const dt = new Date(isoString);
  if (Number.isNaN(dt.getTime())) return '';
  return new Intl.DateTimeFormat('en-GB', {
    day: '2-digit',
    month: 'short',
    hour: '2-digit',
    minute: '2-digit',
  }).format(dt);
}

/**
 * Renders the saved local drafts list using strictly safe DOM nodes (Zero-XSS).
 */
export function renderDraftsList(container, drafts, activeDraftId, handlers) {
  if (!Array.isArray(drafts) || drafts.length === 0) {
    const empty = el('p', {
      className: 'drafts-empty',
      text: 'No saved drafts yet. Click "Save Draft" in the toolbar to keep a local copy.',
    });
    container.replaceChildren(empty);
    return;
  }

  const frag = document.createDocumentFragment();
  for (const entry of drafts) {
    const doc = entry.doc;
    const totals = calculateTotals(doc);
    const isActive = Boolean(activeDraftId && entry.id === activeDraftId);
    const clientLabel = doc.client?.name?.trim() || 'Untitled Client';
    const metaParts = [
      formatCurrency(totals.total, doc.currency),
      formatShortTimestamp(entry.savedAt),
    ].filter(Boolean);

    const openBtn = el('button', {
      className: 'btn btn-secondary',
      text: 'Open',
      attrs: { type: 'button', 'aria-label': `Open draft ${doc.docNumber}` },
    });
    openBtn.addEventListener('click', () => handlers.onOpen(entry.id));

    const dupBtn = el('button', {
      className: 'btn btn-secondary',
      text: 'Duplicate',
      attrs: { type: 'button', 'aria-label': `Duplicate draft ${doc.docNumber}` },
    });
    dupBtn.addEventListener('click', () => handlers.onDuplicate(entry.id));

    const delBtn = el('button', {
      className: 'btn btn-danger-outline',
      text: 'Delete',
      attrs: { type: 'button', 'aria-label': `Delete draft ${doc.docNumber}` },
    });
    delBtn.addEventListener('click', () => handlers.onDelete(entry.id));

    const item = el(
      'div',
      {
        className: isActive ? 'draft-item is-active' : 'draft-item',
        attrs: { 'data-draft-id': entry.id },
      },
      [
        el('div', { className: 'draft-item-info' }, [
          el('div', {}, [
            el('p', {
              className: 'draft-item-title',
              text: `${doc.docNumber || 'No #'} — ${clientLabel}`,
            }),
            el('p', { className: 'draft-item-meta', text: metaParts.join(' · ') }),
          ]),
          el('span', {
            className: 'draft-mode-pill',
            text: doc.docMode === 'estimate' ? 'EST' : 'INV',
          }),
        ]),
        el('div', { className: 'draft-item-actions' }, [openBtn, dupBtn, delBtn]),
      ],
    );

    frag.appendChild(item);
  }

  container.replaceChildren(frag);
}
