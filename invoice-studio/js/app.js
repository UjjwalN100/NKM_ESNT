import {
  addDaysIsoDate,
  createDefaultState,
  createEmptyItem,
  getTodayIsoDate,
  incrementDocNumber,
  sanitizeLogoDataUrl,
  sanitizeState,
} from './state.js';
import { clampPercent, toSafeNonNegative } from './calc.js';
import { buildSafePdfTitle, getContrastTextColor, getReadableAccentTextColor } from './format.js';
import {
  clearDraft,
  deleteDraftFromList,
  duplicateDraftInList,
  exportStateAsJson,
  loadDraft,
  loadDraftsList,
  parseAndValidateImport,
  saveDraft,
  saveDraftToList,
} from './storage.js';
import { processLogoFile } from './logo.js';
import { getSampleInvoice } from './sample-data.js';
import {
  renderDraftsList,
  renderLineItemRows,
  renderPreview,
  updateEditorLineTotals,
} from './render.js';

const { state: initialState, recovered, hasSavedDraft, migrated } = loadDraft();
const { drafts: initialDrafts, recovered: draftsRecovered } = loadDraftsList();

let state = initialState;
let savedDrafts = initialDrafts;
let saveTimer = null;

// DOM references
const form = document.getElementById('doc-form');
const itemsList = document.getElementById('items-list');
const previewContainer = document.getElementById('preview-container');
const saveStatus = document.getElementById('save-status');
const banner = document.getElementById('banner');
const bannerText = document.getElementById('banner-text');
const bannerClose = document.getElementById('banner-close');
const accentHexDisplay = document.getElementById('accent-hex-display');
const labelDocNumber = document.getElementById('label-docNumber');
const labelDueDate = document.getElementById('label-dueDate');

const btnSaveDraft = document.getElementById('btn-save-draft');
const btnToggleDrafts = document.getElementById('btn-toggle-drafts');
const draftsPanel = document.getElementById('drafts-panel');
const draftsList = document.getElementById('drafts-list');
const draftsCount = document.getElementById('drafts-count');

const inputLogo = document.getElementById('input-logo');
const btnRemoveLogo = document.getElementById('btn-remove-logo');
const logoStatus = document.getElementById('logo-status');
const logoThumbWrap = document.getElementById('logo-thumb-wrap');
const logoThumb = document.getElementById('logo-thumb');

const signatureFields = document.getElementById('signature-fields');

const btnAddItem = document.getElementById('btn-add-item');
const btnNextNum = document.getElementById('btn-next-num');
const btnSample = document.getElementById('btn-sample');
const btnExport = document.getElementById('btn-export');
const inputImport = document.getElementById('input-import');
const btnReset = document.getElementById('btn-reset');
const btnPrint = document.getElementById('btn-print');

function showBanner(message, isError = false) {
  bannerText.textContent = message;
  banner.classList.toggle('banner-error', isError);
  banner.hidden = false;
}

function hideBanner() {
  banner.hidden = true;
}

function applyAccentTheme(color) {
  document.documentElement.style.setProperty('--accent', color);
  document.documentElement.style.setProperty('--accent-contrast', getContrastTextColor(color));
  document.documentElement.style.setProperty('--accent-text', getReadableAccentTextColor(color));
  accentHexDisplay.textContent = color.toUpperCase();
}

function syncModeLabels() {
  const isEstimate = state.docMode === 'estimate';
  labelDocNumber.textContent = isEstimate ? 'Estimate Number' : 'Invoice Number';
  labelDueDate.textContent = isEstimate ? 'Valid Until' : 'Due Date';
}

function syncLogoUi() {
  const safeLogo = sanitizeLogoDataUrl(state.logoDataUrl);
  if (safeLogo) {
    logoThumb.src = safeLogo;
    logoThumbWrap.hidden = false;
    btnRemoveLogo.hidden = false;
    const kb = Math.max(1, Math.round((safeLogo.length * 3) / 4 / 1024));
    logoStatus.textContent = `Logo saved locally (~${kb} KB).`;
  } else {
    logoThumb.removeAttribute('src');
    logoThumbWrap.hidden = true;
    btnRemoveLogo.hidden = true;
    logoStatus.textContent = 'Auto-resized locally for fast storage. SVG disabled.';
  }
}

function syncSignatureUi() {
  signatureFields.hidden = !state.showSignature;
}

function maybeSwapDocPrefix(newMode) {
  const num = state.docNumber || '';
  if (newMode === 'estimate' && /^INV-/i.test(num)) {
    state.docNumber = num.replace(/^INV-/i, 'EST-');
    document.getElementById('field-docNumber').value = state.docNumber;
  } else if (newMode === 'invoice' && /^EST-/i.test(num)) {
    state.docNumber = num.replace(/^EST-/i, 'INV-');
    document.getElementById('field-docNumber').value = state.docNumber;
  }
}

function reportSaveResult(result) {
  if (result.ok) {
    saveStatus.textContent = 'Saved locally';
  } else if (result.reason === 'quota') {
    saveStatus.textContent = 'Storage full';
    showBanner(
      'Browser localStorage is full. Delete older saved drafts or remove a logo to free space.',
      true,
    );
  } else {
    saveStatus.textContent = 'Storage unavailable';
  }
}

function scheduleSave() {
  saveStatus.textContent = 'Saving…';
  if (saveTimer) window.clearTimeout(saveTimer);
  saveTimer = window.setTimeout(() => {
    reportSaveResult(saveDraft(state));
  }, 200);
}

function setFieldValue(id, value) {
  const node = document.getElementById(id);
  if (!node) return;
  if (node.type === 'checkbox') {
    node.checked = Boolean(value);
  } else {
    node.value = value ?? '';
  }
}

function syncFormFromState() {
  const radios = form.querySelectorAll('input[name="docMode"]');
  for (const radio of radios) {
    radio.checked = radio.value === state.docMode;
  }

  setFieldValue('field-docNumber', state.docNumber);
  setFieldValue('field-currency', state.currency);
  setFieldValue('field-issueDate', state.issueDate);
  setFieldValue('field-dueDate', state.dueDate);

  setFieldValue('field-sender-name', state.sender.name);
  setFieldValue('field-sender-taxId', state.sender.taxId);
  setFieldValue('field-sender-email', state.sender.email);
  setFieldValue('field-sender-phone', state.sender.phone);
  setFieldValue('field-sender-address', state.sender.address);

  setFieldValue('field-client-name', state.client.name);
  setFieldValue('field-client-taxId', state.client.taxId);
  setFieldValue('field-client-email', state.client.email);
  setFieldValue('field-client-phone', state.client.phone);
  setFieldValue('field-client-address', state.client.address);

  setFieldValue('field-discountPercent', state.discountPercent);
  setFieldValue('field-taxLabel', state.taxLabel);
  setFieldValue('field-taxPercent', state.taxPercent);
  setFieldValue('field-gstSplit', state.gstSplit);

  setFieldValue('field-accentColor', state.accentColor);
  setFieldValue('field-showSignature', state.showSignature);
  setFieldValue('field-signatureName', state.signatureName);
  setFieldValue('field-signatureTitle', state.signatureTitle);
  setFieldValue('field-paymentDetails', state.paymentDetails);
  setFieldValue('field-notes', state.notes);

  syncModeLabels();
  applyAccentTheme(state.accentColor);
  syncLogoUi();
  syncSignatureUi();
}

const draftHandlers = {
  onOpen(id) {
    const entry = savedDrafts.find((d) => d.id === id);
    if (!entry) return;
    state = sanitizeState({ ...entry.doc, draftId: entry.id });
    renderAll();
    reportSaveResult(saveDraft(state));
    showBanner(`Opened saved draft "${state.docNumber}".`);
  },
  onDuplicate(id) {
    const res = duplicateDraftInList(id);
    if (!res.ok) {
      if (res.reason === 'quota') {
        showBanner(
          'Could not duplicate draft because browser storage is full. Delete old drafts first.',
          true,
        );
      } else {
        showBanner('Could not duplicate the selected draft.', true);
      }
      return;
    }
    savedDrafts = res.drafts;
    state = sanitizeState(res.doc);
    renderAll();
    reportSaveResult(saveDraft(state));
    showBanner(`Duplicated draft as "${state.docNumber}".`);
  },
  onDelete(id) {
    const entry = savedDrafts.find((d) => d.id === id);
    const label = entry ? `${entry.doc.docNumber} (${entry.doc.client?.name || 'Untitled'})` : 'this draft';
    if (!window.confirm(`Delete saved draft "${label}"? This cannot be undone.`)) return;

    const res = deleteDraftFromList(id);
    if (!res.ok) {
      showBanner('Could not update saved drafts in browser storage.', true);
      return;
    }
    savedDrafts = res.drafts;
    if (state.draftId === id) {
      state.draftId = '';
      reportSaveResult(saveDraft(state));
    }
    refreshDraftsUi();
    showBanner(`Deleted draft "${label}".`);
  },
};

function refreshDraftsUi() {
  draftsCount.textContent = String(savedDrafts.length);
  renderDraftsList(draftsList, savedDrafts, state.draftId, draftHandlers);
}

function setDraftsExpanded(expanded) {
  draftsPanel.hidden = !expanded;
  btnToggleDrafts.setAttribute('aria-expanded', String(expanded));
  btnToggleDrafts.textContent = expanded ? 'Hide Drafts' : 'Show Drafts';
}

const lineItemHandlers = {
  onChange(id, field, rawValue) {
    const item = state.items.find((entry) => entry.id === id);
    if (!item) return;
    if (field === 'description') {
      item.description = rawValue;
    } else if (field === 'quantity') {
      item.quantity = toSafeNonNegative(rawValue);
    } else if (field === 'rate') {
      item.rate = toSafeNonNegative(rawValue);
    }
    updateEditorLineTotals(itemsList, state);
    renderPreview(previewContainer, state);
    scheduleSave();
  },
  onRemove(id) {
    if (state.items.length === 1) {
      state.items[0] = createEmptyItem();
    } else {
      state.items = state.items.filter((entry) => entry.id !== id);
    }
    renderLineItemRows(itemsList, state, lineItemHandlers);
    renderPreview(previewContainer, state);
    scheduleSave();
  },
};

function renderAll() {
  syncFormFromState();
  renderLineItemRows(itemsList, state, lineItemHandlers);
  renderPreview(previewContainer, state);
  refreshDraftsUi();
}

function handleFieldUpdate(event) {
  const target = event.target;
  const name = target.name;
  if (!name) return;

  if (name === 'docMode') {
    state.docMode = target.value === 'estimate' ? 'estimate' : 'invoice';
    maybeSwapDocPrefix(state.docMode);
    syncModeLabels();
  } else if (name.startsWith('sender.')) {
    const key = name.slice('sender.'.length);
    state.sender[key] = target.value;
  } else if (name.startsWith('client.')) {
    const key = name.slice('client.'.length);
    state.client[key] = target.value;
  } else if (name === 'discountPercent') {
    state.discountPercent = clampPercent(target.value);
    if (event.type === 'change') target.value = String(state.discountPercent);
  } else if (name === 'taxPercent') {
    state.taxPercent = clampPercent(target.value);
    if (event.type === 'change') target.value = String(state.taxPercent);
  } else if (name === 'gstSplit') {
    state.gstSplit = target.checked;
  } else if (name === 'showSignature') {
    state.showSignature = target.checked;
    syncSignatureUi();
  } else if (name === 'accentColor') {
    state.accentColor = target.value;
    applyAccentTheme(state.accentColor);
  } else if (name === 'currency') {
    state.currency = target.value;
    updateEditorLineTotals(itemsList, state);
  } else if (name in state) {
    state[name] = target.value;
  }

  renderPreview(previewContainer, state);
  scheduleSave();
}

// Event bindings
form.addEventListener('input', handleFieldUpdate);
form.addEventListener('change', handleFieldUpdate);

document.querySelectorAll('.swatch').forEach((btn) => {
  btn.addEventListener('click', () => {
    const color = btn.getAttribute('data-color');
    if (!color) return;
    state.accentColor = color;
    setFieldValue('field-accentColor', color);
    applyAccentTheme(color);
    renderPreview(previewContainer, state);
    scheduleSave();
  });
});

btnToggleDrafts.addEventListener('click', () => {
  setDraftsExpanded(draftsPanel.hidden);
});

btnSaveDraft.addEventListener('click', () => {
  const res = saveDraftToList(state);
  if (!res.ok) {
    if (res.reason === 'quota') {
      showBanner(
        'Cannot save draft: browser storage is full. Delete old drafts or remove a logo to free space.',
        true,
      );
    } else {
      showBanner('Browser localStorage is unavailable in this session.', true);
    }
    return;
  }
  state.draftId = res.id;
  savedDrafts = res.drafts;
  reportSaveResult(saveDraft(state));
  refreshDraftsUi();
  setDraftsExpanded(true);
  showBanner(`Saved "${state.docNumber}" to your local drafts.`);
});

inputLogo.addEventListener('change', async (event) => {
  const file = event.target.files?.[0];
  inputLogo.value = '';
  if (!file) return;

  const result = await processLogoFile(file);
  if (!result.ok) {
    showBanner(result.error, true);
    return;
  }

  state.logoDataUrl = result.dataUrl;
  syncLogoUi();
  renderPreview(previewContainer, state);
  const saved = saveDraft(state);
  reportSaveResult(saved);
  if (saved.ok) {
    showBanner('Logo added locally and optimized for Print-to-PDF.');
  }
});

btnRemoveLogo.addEventListener('click', () => {
  state.logoDataUrl = '';
  syncLogoUi();
  renderPreview(previewContainer, state);
  reportSaveResult(saveDraft(state));
  showBanner('Logo removed from this document.');
});

btnAddItem.addEventListener('click', () => {
  state.items.push(createEmptyItem());
  renderLineItemRows(itemsList, state, lineItemHandlers);
  renderPreview(previewContainer, state);
  scheduleSave();
});

btnNextNum.addEventListener('click', () => {
  state.docNumber = incrementDocNumber(state.docNumber, state.docMode);
  state.issueDate = getTodayIsoDate();
  state.dueDate = addDaysIsoDate(state.issueDate, 14);
  state.draftId = '';
  setFieldValue('field-docNumber', state.docNumber);
  setFieldValue('field-issueDate', state.issueDate);
  setFieldValue('field-dueDate', state.dueDate);
  renderPreview(previewContainer, state);
  refreshDraftsUi();
  scheduleSave();
  showBanner(`Updated document number to ${state.docNumber} and refreshed dates (+14 days).`);
});

btnSample.addEventListener('click', () => {
  state = sanitizeState(getSampleInvoice());
  renderAll();
  reportSaveResult(saveDraft(state));
  showBanner('Loaded sample INR invoice with 18% GST split (9% CGST + 9% SGST).');
});

btnExport.addEventListener('click', () => {
  exportStateAsJson(state);
  showBanner('Exported JSON backup to your downloads folder.');
});

inputImport.addEventListener('change', async (event) => {
  const file = event.target.files?.[0];
  inputImport.value = '';
  if (!file) return;

  try {
    const text = await file.text();
    const result = parseAndValidateImport(text);
    if (!result.ok) {
      showBanner(result.error, true);
      return;
    }
    state = result.state;
    state.draftId = '';
    renderAll();
    reportSaveResult(saveDraft(state));
    showBanner(`Imported "${file.name}" successfully.`);
  } catch {
    showBanner('Could not read the selected file.', true);
  }
});

btnReset.addEventListener('click', () => {
  const confirmed = window.confirm(
    'Reset the current document editor? (Your Saved Drafts history will stay intact.)',
  );
  if (!confirmed) return;
  clearDraft();
  state = createDefaultState();
  renderAll();
  saveStatus.textContent = 'Ready';
  showBanner('Editor reset to a blank draft. Saved drafts history was kept.');
});

btnPrint.addEventListener('click', () => {
  const originalTitle = document.title;
  document.title = buildSafePdfTitle(state.docNumber, state.client.name, state.docMode);

  const restoreTitle = () => {
    document.title = originalTitle;
    window.removeEventListener('afterprint', restoreTitle);
  };

  window.addEventListener('afterprint', restoreTitle);
  window.print();
  window.setTimeout(restoreTitle, 1000);
});

bannerClose.addEventListener('click', hideBanner);

// Initial render
renderAll();
if (recovered || draftsRecovered) {
  showBanner(
    'Some corrupted local data was skipped safely so the app could start cleanly.',
    true,
  );
} else if (migrated) {
  saveStatus.textContent = 'Saved locally';
  showBanner('Upgraded your previous v1 draft smoothly to schema v2.');
} else if (hasSavedDraft) {
  saveStatus.textContent = 'Saved locally';
} else {
  saveStatus.textContent = 'Ready';
}
