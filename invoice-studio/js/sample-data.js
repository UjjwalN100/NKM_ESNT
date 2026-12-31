import { SCHEMA_VERSION, getTodayIsoDate, addDaysIsoDate, generateItemId } from './state.js';

export function getSampleInvoice() {
  const issueDate = getTodayIsoDate();
  return {
    schemaVersion: SCHEMA_VERSION,
    docMode: 'invoice',
    docNumber: 'INV-2027-042',
    currency: 'INR',
    issueDate,
    dueDate: addDaysIsoDate(issueDate, 14),
    sender: {
      name: 'NKM ESNT Studio',
      email: 'billing@nkm-esnt.example',
      phone: '+91 98230 00123',
      address: 'College Road, Nashik\nMaharashtra 422005, India',
      taxId: '27AAACN1234F1Z5',
    },
    client: {
      name: 'Sahyadri Digital Works Pvt. Ltd.',
      email: 'accounts@sahyadridigital.example',
      phone: '+91 98765 43210',
      address: 'Baner Road, Pune\nMaharashtra 411045, India',
      taxId: '27AADCS9876K1Z2',
    },
    items: [
      {
        id: generateItemId(),
        description: 'Responsive Landing Page Design & Development (5 sections)',
        quantity: 1,
        rate: 28000,
      },
      {
        id: generateItemId(),
        description: 'SEO Metadata, Performance Audit & Accessibility Fixes',
        quantity: 4,
        rate: 2500,
      },
      {
        id: generateItemId(),
        description: 'Deployment Setup (GitHub Pages / Custom Domain DNS)',
        quantity: 1,
        rate: 4500,
      },
    ],
    discountPercent: 5,
    taxLabel: 'GST',
    taxPercent: 18,
    gstSplit: true,
    accentColor: '#0f766e',
    paymentDetails:
      'UPI: nkmesnt@upi\nBank: State Bank of India (Nashik Branch)\nA/C: 00001234567890 | IFSC: SBIN0001234',
    notes:
      'Thank you for working with NKM ESNT Studio. Please reference the invoice number on your transfer.',
  };
}
