import { addDaysIsoDate, createDefaultState, createEmptyItem, getTodayIsoDate, incrementDocNumber } from './state.js';
import { clampPercent, toSafeNonNegative } from './calc.js';
import { buildSafePdfTitle, getContrastTextColor, getReadableAccentTextColor } from './format.js';
import {
  clearDraft,
  exportStateAsJson,
  loadDraft,
  parseAndValidateImport,
  saveDraft,
} from './storage.js';
import { getSampleInvoice } from './sample-data.js';
import { renderLineItemRows, renderPreview, updateEditorLineTotals } from './render.js';

const { state: initialState, recovered, hasSavedDraft } = loadDraft();
let state = initialState;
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

function scheduleSave() {
  saveStatus.textContent = 'Saving…';
  if (saveTimer) window.clearTimeout(saveTimer);
  saveTimer = window.setTimeout(() => {
    const ok = saveDraft(state);
    saveStatus.textContent = ok ? 'Saved locally' : 'Storage unavailable';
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
  setFieldValue('field-paymentDetails', state.paymentDetails);
  setFieldValue('field-notes', state.notes);

  syncModeLabels();
  applyAccentTheme(state.accentColor);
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

btnAddItem.addEventListener('click', () => {
  state.items.push(createEmptyItem());
  renderLineItemRows(itemsList, state, lineItemHandlers);
  renderPreview(previewContainer, state);
  scheduleSave();
});

btnSample.addEventListener('click', () => {
  state = getSampleInvoice();
  renderAll();
  saveDraft(state);
  saveStatus.textContent = 'Saved locally';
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
    renderAll();
    saveDraft(state);
    saveStatus.textContent = 'Saved locally';
    showBanner(`Imported "${file.name}" successfully.`);
  } catch {
    showBanner('Could not read the selected file.', true);
  }
});

btnReset.addEventListener('click', () => {
  const confirmed = window.confirm(
    'Reset the current document and clear your locally saved draft? This cannot be undone.',
  );
  if (!confirmed) return;
  clearDraft();
  state = createDefaultState();
  renderAll();
  saveStatus.textContent = 'Ready';
  showBanner('Form reset to a blank draft.');
});

btnNextNum.addEventListener('click', () => {
  state.docNumber = incrementDocNumber(state.docNumber, state.docMode);
  state.issueDate = getTodayIsoDate();
  state.dueDate = addDaysIsoDate(state.issueDate, 14);
  setFieldValue('field-docNumber', state.docNumber);
  setFieldValue('field-issueDate', state.issueDate);
  setFieldValue('field-dueDate', state.dueDate);
  renderPreview(previewContainer, state);
  scheduleSave();
  showBanner(`Updated document number to ${state.docNumber} and refreshed dates (+14 days).`);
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
  // Fallback for browsers that do not reliably fire afterprint
  window.setTimeout(restoreTitle, 1000);
});

bannerClose.addEventListener('click', hideBanner);

// Initial render
renderAll();
if (recovered) {
  showBanner(
    'Previous local draft looked corrupted and was safely reset to a blank document.',
    true,
  );
} else if (hasSavedDraft) {
  saveStatus.textContent = 'Saved locally';
} else {
  saveStatus.textContent = 'Ready';
}
