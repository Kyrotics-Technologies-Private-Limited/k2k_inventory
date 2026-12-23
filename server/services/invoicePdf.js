// Storefront server/services/invoiceService.js rendering code only. Keep in sync with Univillage.
const path = require('path');
const fs = require('fs');
const PDFDocument = require('pdfkit');
const {
  getIstDateParts,
  getFinancialYearCode,
  resolveInvoiceChannel,
  formatSequentialInvoiceNumber,
  formatLegacyInvoiceNumber,
} = require('./invoiceNumber');

function priceAfterKp(price, kpDiscountPercentage) {
  return kpDiscountPercentage > 0
    ? price - (price * kpDiscountPercentage) / 100
    : price;
}

const INVOICE_TEMPLATE_VERSION = 'gst-tax-invoice-v2';

const BRAND_COLORS = {
  primary: '#0C6908',
  primaryLight: '#F0FDF4',
  primaryBorder: '#BBF7D0',
  cream: '#FFFBE8',
  ink: '#111827',
  muted: '#4B5563',
  border: '#D1D5DB',
  zebra: '#F9FAFB',
  warning: '#B45309',
};

const DEFAULT_HSN = '19059090';
const HSN_RULES = [
  { hsn: '0405', pattern: /ghee/i },
  { hsn: '1514', pattern: /mustard/i },
];

function normalizeHsn(value) {
  if (value === undefined || value === null) return null;
  const hsn = String(value).trim();
  return hsn || null;
}

function getHsnSearchText(item) {
  if (!item) return '';
  return [
    item.productId,
    item.product_id,
    item.categoryId,
    ...(Array.isArray(item.categoryIds) ? item.categoryIds : []),
    item.productName,
    item.name,
    item.comboName,
    item.variantName,
    item.variant_name,
    item.weight,
    item.description,
  ]
    .filter((value) => value !== undefined && value !== null)
    .join(' ');
}

function getMappedHsns(item) {
  const searchText = getHsnSearchText(item);
  if (!searchText) return [];
  return HSN_RULES.filter((rule) => rule.pattern.test(searchText)).map((rule) => rule.hsn);
}

function resolveInvoiceHsn(item) {
  const explicitHsn = normalizeHsn(item?.hsn) || normalizeHsn(item?.hsnCode);
  if (explicitHsn) return explicitHsn;

  const isCombo =
    item?.itemType === 'combo' ||
    Boolean(item?.comboId || item?.combo_id) ||
    Array.isArray(item?.componentsSnapshot);

  if (isCombo) {
    const comboTokens = getMappedHsns(item);
    const componentTokens = (Array.isArray(item.componentsSnapshot)
      ? item.componentsSnapshot
      : []
    ).flatMap((component) => getMappedHsns(component));
    const hsns = [...new Set([...componentTokens, ...comboTokens])];
    if (hsns.length > 0) return hsns.join(' / ');
  }

  return getMappedHsns(item)[0] || DEFAULT_HSN;
}

function resolveItemUnit(item) {
  const explicit = item?.uom || item?.unit || item?.unitOfMeasure;
  if (explicit !== undefined && explicit !== null && String(explicit).trim()) {
    return String(explicit).trim();
  }
  const isCombo =
    item?.itemType === 'combo' ||
    Boolean(item?.comboId || item?.combo_id) ||
    Array.isArray(item?.componentsSnapshot);
  return isCombo ? 'Pack' : 'Pcs';
}

const LOGO_PATHS = [
  path.resolve(__dirname, '../assets/univillage-logo-invoice.jpg'),
  path.resolve(__dirname, '../assets/univillage-logo.jpeg'),
  path.resolve(__dirname, '../../client/public/assets/common/logos/univillage-logo.jpeg'),
];

const SIGNATURE_PATHS = [
  path.resolve(__dirname, '../assets/authorized-signature.png'),
];

const FONT_CANDIDATES = {
  regular: [
    path.resolve(__dirname, '../assets/fonts/NotoSans-Regular.ttf'),
    '/usr/share/fonts/truetype/dejavu/DejaVuSans.ttf',
    '/usr/share/fonts/truetype/liberation/LiberationSans-Regular.ttf',
    'C:/Windows/Fonts/arial.ttf',
    'C:/Windows/Fonts/segoeui.ttf',
  ],
  bold: [
    path.resolve(__dirname, '../assets/fonts/NotoSans-Bold.ttf'),
    '/usr/share/fonts/truetype/dejavu/DejaVuSans-Bold.ttf',
    '/usr/share/fonts/truetype/liberation/LiberationSans-Bold.ttf',
    'C:/Windows/Fonts/arialbd.ttf',
    'C:/Windows/Fonts/segoeuib.ttf',
  ],
  italic: [
    path.resolve(__dirname, '../assets/fonts/NotoSans-Italic.ttf'),
    '/usr/share/fonts/truetype/dejavu/DejaVuSans-Oblique.ttf',
    '/usr/share/fonts/truetype/liberation/LiberationSans-Italic.ttf',
    'C:/Windows/Fonts/ariali.ttf',
    'C:/Windows/Fonts/segoeuii.ttf',
  ],
};

function createAssetLoader(paths) {
  let cachedBuffer;
  let resolved = false;
  return function loadAsset() {
    if (resolved) return cachedBuffer;
    resolved = true;
    for (const p of paths) {
      if (fs.existsSync(p)) {
        cachedBuffer = fs.readFileSync(p);
        return cachedBuffer;
      }
    }
    cachedBuffer = null;
    return cachedBuffer;
  };
}

function resolveFirstExistingPath(paths) {
  for (const p of paths) {
    if (fs.existsSync(p)) return p;
  }
  return null;
}

const getLogoData = createAssetLoader(LOGO_PATHS);
const getSignatureData = createAssetLoader(SIGNATURE_PATHS);

// Indian State Codes mapping for GST Place of Supply
const STATE_GST_CODES = {
  'JAMMU AND KASHMIR': '01',
  'HIMACHAL PRADESH': '02',
  'PUNJAB': '03',
  'CHANDIGARH': '04',
  'UTTARAKHAND': '05',
  'HARYANA': '06',
  'DELHI': '07',
  'RAJASTHAN': '08',
  'UTTAR PRADESH': '09',
  'BIHAR': '10',
  'SIKKIM': '11',
  'ARUNACHAL PRADESH': '12',
  'NAGALAND': '13',
  'MANIPUR': '14',
  'MIZORAM': '15',
  'TRIPURA': '16',
  'MEGHALAYA': '17',
  'ASSAM': '18',
  'WEST BENGAL': '19',
  'JHARKHAND': '20',
  'ODISHA': '21',
  'CHHATTISGARH': '22',
  'MADHYA PRADESH': '23',
  'GUJARAT': '24',
  'DADRA AND NAGAR HAVELI AND DAMAN AND DIU': '26',
  'MAHARASHTRA': '27',
  'ANDHRA PRADESH': '37',
  'KARNATAKA': '29',
  'GOA': '30',
  'LAKSHADWEEP': '31',
  'KERALA': '32',
  'TAMIL NADU': '33',
  'PUDUCHERRY': '34',
  'ANDAMAN AND NICOBAR ISLANDS': '35',
  'TELANGANA': '36',
  'LADAKH': '38',
};

// Verified seller details (can be overridden via environment variables)
const SELLER_CONFIG = {
  name: process.env.COMPANY_LEGAL_NAME || 'UNIVILLAGE AGRO PRIVATE LIMITED',
  address:
    process.env.COMPANY_ADDRESS ||
    'Uttar Narayan Pur, PO: BK Chungri, PS: Margram, District: Birbhum, West Bengal - 731202, India',
  gstin: process.env.COMPANY_GSTIN || '19AADCU4865F1Z1',
  fssai: process.env.COMPANY_FSSAI || '12825999001163',
  cin: process.env.COMPANY_CIN || 'U46305WB2024PTC267377',
  website: process.env.COMPANY_WEBSITE || 'https://univillage.in',
  state: 'WEST BENGAL',
  stateCode: '19',
  email: process.env.COMPANY_EMAIL || 'support@univillage.in',
  phone: process.env.COMPANY_PHONE || '+91-9593518840',
};

function resolvePlaceOfSupply(stateName) {
  if (!stateName) return `${SELLER_CONFIG.state} (${SELLER_CONFIG.stateCode})`;
  const upper = String(stateName).trim().toUpperCase();
  const code = STATE_GST_CODES[upper] || '27';
  return `${upper} (${code})`;
}

function formatDate(dateInput) {
  if (!dateInput) return 'Unavailable';
  const { day, month, year } = getIstDateParts(dateInput);
  return `${day}-${month}-${year}`;
}

function formatInvoiceNumber(orderId, dateInput) {
  const d = dateInput?.toDate ? dateInput.toDate()
    : typeof (dateInput?.seconds ?? dateInput?._seconds) === 'number'
      ? new Date((dateInput.seconds ?? dateInput._seconds) * 1000)
      : dateInput == null ? null : new Date(dateInput);
  if (!d || !Number.isFinite(d.getTime())) throw new Error('A valid original order date is required to generate an invoice number.');
  return formatLegacyInvoiceNumber(orderId, d);
}

function isOrderIntraState(order) {
  const stateStr = String(order?.address?.state || '').trim().toUpperCase();
  const code = STATE_GST_CODES[stateStr];
  if (code === '19' || stateStr === 'WEST BENGAL') return true;
  if (!stateStr) return true; // Default to seller state if missing
  return false;
}

function round2(num) {
  return Math.round((Number(num) || 0) * 100) / 100;
}

const ONES = [
  '', 'One', 'Two', 'Three', 'Four', 'Five', 'Six', 'Seven', 'Eight', 'Nine',
  'Ten', 'Eleven', 'Twelve', 'Thirteen', 'Fourteen', 'Fifteen', 'Sixteen',
  'Seventeen', 'Eighteen', 'Nineteen',
];
const TENS = ['', '', 'Twenty', 'Thirty', 'Forty', 'Fifty', 'Sixty', 'Seventy', 'Eighty', 'Ninety'];

function twoDigitsToWords(n) {
  if (n < 20) return ONES[n];
  const t = Math.floor(n / 10);
  const o = n % 10;
  return o ? `${TENS[t]} ${ONES[o]}` : TENS[t];
}

function integerToIndianWords(num) {
  if (num === 0) return 'Zero';
  const parts = [];
  const crores = Math.floor(num / 10000000);
  let rem = num % 10000000;
  if (crores > 0) parts.push(`${integerToIndianWords(crores)} Crore`);

  const lakhs = Math.floor(rem / 100000);
  rem %= 100000;
  if (lakhs > 0) parts.push(`${twoDigitsToWords(lakhs)} Lakh`);

  const thousands = Math.floor(rem / 1000);
  rem %= 1000;
  if (thousands > 0) parts.push(`${twoDigitsToWords(thousands)} Thousand`);

  const hundreds = Math.floor(rem / 100);
  rem %= 100;
  if (hundreds > 0) parts.push(`${ONES[hundreds]} Hundred`);

  if (rem > 0) parts.push(twoDigitsToWords(rem));
  return parts.join(' ');
}

function amountInWords(amount) {
  const num = Number(amount);
  if (!Number.isFinite(num) || num < 0) return 'Rupees Zero Only';
  const totalPaise = Math.round(num * 100);
  const rupees = Math.floor(totalPaise / 100);
  const paise = totalPaise % 100;
  const rupeeText = integerToIndianWords(rupees);
  if (paise > 0) {
    return `Rupees ${rupeeText} and ${twoDigitsToWords(paise)} Paise Only`;
  }
  return `Rupees ${rupeeText} Only`;
}

function getShippingFee(order) {
  return Number(order?.shipping_amount ?? order?.shipping_fee ?? 0);
}

function getLineQuantity(item) {
  return Number(item?.quantity) > 0 ? Number(item.quantity) : 1;
}

function getMemberPrice(item) {
  const value = item?.memberPrice ?? item?.member_price;
  return typeof value === 'number' && Number.isFinite(value) && value > 0 ? value : null;
}

function hasUsableMemberPrices(items) {
  return items.length > 0 && items.every((item) => getMemberPrice(item) !== null);
}

function computeMemberCandidateTotal(items, shipping) {
  if (!hasUsableMemberPrices(items)) return null;
  return round2(
    items.reduce((sum, item) => sum + getMemberPrice(item) * getLineQuantity(item), shipping)
  );
}

function resolveInvoiceLinePricing(item, { memberMode, kpPct }) {
  const qty = getLineQuantity(item);
  const basePrice = Number(item.unit_price ?? item.price ?? 0);
  const originalPrice = Number(item.original_price ?? basePrice);
  const memberPrice = getMemberPrice(item);

  const fallbackPrice = memberMode
    ? memberPrice ??
      (kpPct > 0 ? priceAfterKp(originalPrice || basePrice, kpPct) : basePrice)
    : basePrice;
  const effectiveUnitPrice = typeof item.effective_unit_price === 'number' && Number.isFinite(item.effective_unit_price) && item.effective_unit_price >= 0
    ? item.effective_unit_price : fallbackPrice;

  const hasEffectiveLine =
    typeof item.effective_line_value === 'number' &&
    Number.isFinite(item.effective_line_value) &&
    item.effective_line_value >= 0;
  const lineTotal = hasEffectiveLine ? round2(item.effective_line_value) : round2(effectiveUnitPrice * qty);
  const origLineTotal = round2(originalPrice * qty);
  const discountPercent =
    origLineTotal > lineTotal && origLineTotal > 0
      ? ((origLineTotal - lineTotal) / origLineTotal) * 100
      : originalPrice > effectiveUnitPrice && originalPrice > 0
      ? ((originalPrice - effectiveUnitPrice) / originalPrice) * 100
      : 0;

  return {
    qty,
    basePrice,
    originalPrice,
    effectiveUnitPrice,
    lineTotal,
    discountPercent,
  };
}

function computeInvoiceTotals(order, prepared) {
  const shipping = getShippingFee(order);
  const itemTotal = round2(prepared?.itemTotal || 0);
  const beforeAdjustment = round2(itemTotal + shipping);
  const storedTotal = order?.total_amount;
  const hasStoredTotal =
    storedTotal !== undefined &&
    storedTotal !== null &&
    Number.isFinite(Number(storedTotal));

  const grandTotal = hasStoredTotal ? round2(storedTotal) : beforeAdjustment;
  const adjustment = round2(grandTotal - beforeAdjustment);
  const isRoundOff = Math.abs(adjustment) <= 0.5;

  return {
    itemTotal,
    shipping,
    beforeAdjustment,
    grandTotal,
    roundOff: isRoundOff && Math.abs(adjustment) >= 0.005 ? adjustment : 0,
    legacyAdjustment: !isRoundOff && Math.abs(adjustment) >= 0.005 ? adjustment : 0,
    adjustmentType: isRoundOff ? 'roundoff' : 'legacy',
    pricingSource: prepared?.pricingSource || 'snapshot',
    totalGst: round2(prepared?.totalGst || 0),
    totalSavings: round2(prepared?.totalSavings || 0),
  };
}

function resolvePaymentSummary(order, grandTotal) {
  const total = round2(grandTotal || 0);
  const rawStatus = String(order?.payment_status || '').trim();
  const statusLower = rawStatus.toLowerCase();
  const transactionRef =
    order?.razorpay_payment_id ||
    order?.payment_id ||
    order?.payment?.transaction_id ||
    order?.transaction_id ||
    null;

  const isOffline = order?.orderChannel === 'offline' || Boolean(order?.distributorId);
  let paymentMethod =
    order?.payment_method ||
    order?.paymentMode ||
    order?.payment?.method ||
    '';
  if (!paymentMethod) {
    if (order?.orderSource === 'admin_assisted') {
      paymentMethod = transactionRef ? 'Razorpay Payment Link' : 'Payment Link';
    } else if (isOffline) {
      paymentMethod = 'Offline';
    } else {
      paymentMethod = transactionRef ? 'Razorpay' : 'Online';
    }
  }

  let amountPaid = 0;
  if (typeof order?.paidAmount === 'number' && Number.isFinite(order.paidAmount)) {
    amountPaid = round2(order.paidAmount);
  } else if (Array.isArray(order?.payments)) {
    amountPaid = round2(order.payments.reduce((sum, p) => sum + Number(p?.amount || 0), 0));
  } else if (statusLower === 'paid' || Boolean(transactionRef)) {
    amountPaid = total;
  }

  const balanceDue =
    typeof order?.balanceDue === 'number' && Number.isFinite(order.balanceDue)
      ? round2(Math.max(0, order.balanceDue))
      : round2(Math.max(0, total - amountPaid));

  const isVerified = Boolean(transactionRef) || statusLower === 'paid';
  let paymentStatusLabel = 'Pending';
  if (statusLower === 'paid' || (total > 0 && balanceDue === 0 && amountPaid >= total)) {
    paymentStatusLabel = transactionRef ? 'Paid (Verified)' : 'Paid';
  } else if (statusLower === 'partial' || (amountPaid > 0 && balanceDue > 0)) {
    paymentStatusLabel = 'Partially Paid';
  } else if (rawStatus) {
    paymentStatusLabel = rawStatus;
  }

  return {
    paymentMethod,
    paymentStatus: paymentStatusLabel,
    isVerified,
    amountPaid,
    balanceDue,
    transactionRef,
  };
}

/**
 * Parses and computes GST details for each line item.
 */
function prepareLineItems(order) {
  const items = Array.isArray(order?.items) ? order.items : [];
  const intraState = isOrderIntraState(order);
  const kpPct = Number(order?.kp_discount_percentage || 0);
  const shipping = getShippingFee(order);
  const memberCandidateTotal = computeMemberCandidateTotal(items, shipping);
  const inferredMemberMode =
    kpPct <= 0 &&
    memberCandidateTotal !== null &&
    order?.total_amount !== undefined &&
    order?.total_amount !== null &&
    Math.abs(Number(order.total_amount) - memberCandidateTotal) <= 0.5;
  const memberMode = kpPct > 0 || inferredMemberMode;
  const pricingSource = kpPct > 0 ? 'member' : inferredMemberMode ? 'inferred-member' : 'snapshot';

  let itemTotal = 0;
  let totalTaxable = 0;
  let totalCgst = 0;
  let totalSgst = 0;
  let totalIgst = 0;
  let totalCess = 0;
  let totalSavings = 0;
  let hasTaxableSupply = false;

  const lines = items.map((item, index) => {
    const pricing = resolveInvoiceLinePricing(item, { memberMode, kpPct });
    const { qty, originalPrice, effectiveUnitPrice, lineTotal, discountPercent } = pricing;

    const rawGst = item.gstPercentage ?? item.gst_percentage;
    const hasValidGst =
      typeof rawGst === 'number' && Number.isFinite(rawGst) && rawGst >= 0;
    const gstPercentage = hasValidGst ? rawGst : 0;

    let taxableAmt;
    let taxAmount;

    if (hasValidGst) {
      const hasVersionedEffectiveTax =
        Number(item.tax_snapshot_version) >= 2 &&
        typeof item.effective_taxable_line_value === 'number' &&
        typeof item.effective_tax_amount === 'number' &&
        Math.abs(
          item.effective_taxable_line_value +
            item.effective_tax_amount -
            lineTotal
        ) <= 0.01;

      if (hasVersionedEffectiveTax) {
        taxableAmt = round2(item.effective_taxable_line_value);
        taxAmount = round2(item.effective_tax_amount);
      } else {
        taxableAmt = round2(lineTotal / (1 + gstPercentage / 100));
        taxAmount = round2(lineTotal - taxableAmt);
      }
    } else {
      taxableAmt = lineTotal;
      taxAmount = 0;
    }

    if (hasValidGst && (gstPercentage > 0 || taxAmount > 0)) {
      hasTaxableSupply = true;
    }

    let cgstRate = 0;
    let sgstRate = 0;
    let cgstAmt = 0;
    let sgstAmt = 0;
    let igstRate = 0;
    let igstAmt = 0;

    if (hasValidGst && taxAmount > 0) {
      if (intraState) {
        cgstRate = gstPercentage / 2;
        sgstRate = gstPercentage / 2;
        cgstAmt = round2(taxAmount / 2);
        sgstAmt = round2(taxAmount - cgstAmt);
      } else {
        igstRate = gstPercentage;
        igstAmt = taxAmount;
      }
    }

    const cessRate = Number(item.cessRate ?? 0);
    const cessAmt = round2((taxableAmt * cessRate) / 100);
    const monetaryDiscount = round2(Math.max(0, round2(originalPrice * qty) - lineTotal));

    itemTotal += lineTotal;
    totalTaxable += taxableAmt;
    totalCgst += cgstAmt;
    totalSgst += sgstAmt;
    totalIgst += igstAmt;
    totalCess += cessAmt;
    totalSavings += monetaryDiscount;

    const name = item.name || item.productName || item.comboName || 'Item';
    const variant = item.weight || item.variant_name || item.variantName || '';
    const description = variant ? `${name}\n${variant}` : name;
    const hsn = resolveInvoiceHsn(item);
    const unit = resolveItemUnit(item);

    return {
      srNo: index + 1,
      description,
      hsn,
      qty,
      unit,
      qtyUnit: `${qty} ${unit}`,
      unitPrice: originalPrice,
      productRate: originalPrice.toFixed(2),
      monetaryDiscount,
      discount: `${discountPercent.toFixed(2)}%`,
      discountPercent,
      taxableAmt: taxableAmt.toFixed(2),
      taxableValue: taxableAmt,
      taxAmount,
      hasValidGst,
      isMissingGst: !hasValidGst,
      gstRate: hasValidGst ? `${gstPercentage}%` : 'N/A',
      cgstRate: hasValidGst ? `${cgstRate.toFixed(2)}%` : 'N/A',
      sgstRate: hasValidGst ? `${sgstRate.toFixed(2)}%` : 'N/A',
      igstRate: hasValidGst ? `${igstRate.toFixed(2)}%` : 'N/A',
      cgstAmt: cgstAmt.toFixed(2),
      sgstAmt: sgstAmt.toFixed(2),
      igstAmt: igstAmt.toFixed(2),
      cessRate: `${cessRate.toFixed(2)}%`,
      cessAmt: cessAmt.toFixed(2),
      cessRateNum: cessRate,
      cessAmtNum: cessAmt,
      totalAmt: lineTotal.toFixed(2),
      effectiveUnitPrice,
      lineTotal,
    };
  });

  const totalGst = round2(totalCgst + totalSgst + totalIgst);
  const hasCess = totalCess > 0 || lines.some((l) => l.cessRateNum > 0 || l.cessAmtNum > 0);

  return {
    lines,
    intraState,
    pricingSource,
    hasTaxableSupply,
    hasCess,
    itemTotal: round2(itemTotal),
    totalTaxable: round2(totalTaxable),
    totalCgst: round2(totalCgst),
    totalSgst: round2(totalSgst),
    totalIgst: round2(totalIgst),
    totalCess: round2(totalCess),
    totalGst,
    totalSavings: round2(totalSavings),
  };
}

// Reuse the invoice's immutable order-time pricing for reporting. An order
// without a usable price snapshot is not valued using today's catalog price.
function recordedRevenueLines(order) {
  const items = Array.isArray(order?.items) ? order.items : [];
  const kpPct = Number(order?.kp_discount_percentage || 0);
  const candidate = computeMemberCandidateTotal(items, getShippingFee(order));
  const memberMode = kpPct > 0 || (candidate !== null && order.total_amount != null && Math.abs(Number(order.total_amount) - candidate) <= 0.5);
  return items.map((item) => {
    const raw = item.effective_unit_price ?? item.unit_price ?? item.price;
    if (!(typeof raw === 'number' && Number.isFinite(raw) && raw >= 0) && !(memberMode && getMemberPrice(item) !== null)) return null;
    const price = resolveInvoiceLinePricing(item, { memberMode, kpPct });
    return Number.isFinite(price.lineTotal) && price.lineTotal >= 0 ? price.lineTotal : null;
  });
}

/**
 * Generates an optimized, branded UniVillage Tax Invoice PDF buffer in memory.
 */
async function generateInvoicePdf(order) {
  return new Promise((resolve, reject) => {
    try {
      const doc = new PDFDocument({
        size: 'A4',
        margin: 28,
        bufferPages: true,
        compress: true,
        info: {
          Title: `Tax Invoice ${order.invoiceNumber || order.orderNumber || order.id || ''}`.trim(),
          Author: SELLER_CONFIG.name,
        },
      });

      const buffers = [];
      doc.on('data', buffers.push.bind(buffers));
      doc.on('end', () => resolve(Buffer.concat(buffers)));
      doc.on('error', reject);

      const regularFontPath = resolveFirstExistingPath(FONT_CANDIDATES.regular);
      const boldFontPath = resolveFirstExistingPath(FONT_CANDIDATES.bold);
      const italicFontPath = resolveFirstExistingPath(FONT_CANDIDATES.italic);
      const hasUnicodeFonts = Boolean(regularFontPath && boldFontPath);

      const FONT_REGULAR = 'Helvetica';
      const FONT_BOLD = 'Helvetica-Bold';
      const FONT_ITALIC = 'Helvetica-Oblique';
      const FONT_MONEY_REGULAR = hasUnicodeFonts ? 'InvoiceRegular' : 'Helvetica';
      const FONT_MONEY_BOLD = hasUnicodeFonts ? 'InvoiceBold' : 'Helvetica-Bold';

      if (hasUnicodeFonts) {
        doc.registerFont('InvoiceRegular', regularFontPath);
        doc.registerFont('InvoiceBold', boldFontPath);
        if (italicFontPath) doc.registerFont('InvoiceItalic', italicFontPath);
      }

      const CURRENCY = hasUnicodeFonts ? '₹' : 'Rs.';
      const fmtMoney = (val) => `${CURRENCY}${round2(val).toFixed(2)}`;

      const pageWidth = 595.28;
      const leftMargin = 28;
      const rightMargin = pageWidth - 28;
      const contentWidth = rightMargin - leftMargin; // 539.28 pt
      const startX = leftMargin;
      const MAX_CONTENT_Y = 782;

      const invoiceNo =
        order.invoiceNumber ||
        formatLegacyInvoiceNumber(order.id, order.created_at || order.createdAt);
      const invoiceDate = formatDate(order.invoiceDate || order.deliveredDate || order.created_at || order.createdAt);
      const placeOfSupply = resolvePlaceOfSupply(order.address?.state);

      function drawTopAccentBar() {
        doc.save();
        doc.rect(0, 0, pageWidth, 5).fill(BRAND_COLORS.primary);
        doc.restore();
      }

      drawTopAccentBar();

      // 1. TOP HEADER (Seller Info on Left + UniVillage Logo on Right)
      let curY = 20;
      const logoData = getLogoData();
      if (logoData) {
        try {
          doc.image(logoData, rightMargin - 115, curY - 2, {
            fit: [115, 68],
            align: 'right',
            valign: 'top',
          });
        } catch (err) {
          console.warn('Logo image loading failed:', err.message);
        }
      }

      doc.font(FONT_BOLD).fontSize(13).fillColor(BRAND_COLORS.primary)
        .text(SELLER_CONFIG.name, startX, curY, { width: 390 });
      curY += 17;
      doc.font(FONT_REGULAR).fontSize(8).fillColor(BRAND_COLORS.muted)
        .text(SELLER_CONFIG.address, startX, curY, { width: 385, lineGap: 1 });
      curY += doc.heightOfString(SELLER_CONFIG.address, { width: 385, lineGap: 1 }) + 4;

      doc.font(FONT_BOLD).fontSize(8).fillColor(BRAND_COLORS.ink)
        .text('GSTIN: ', startX, curY, { continued: true })
        .font(FONT_REGULAR).text(`${SELLER_CONFIG.gstin}   |   `, { continued: true })
        .font(FONT_BOLD).text('FSSAI: ', { continued: true })
        .font(FONT_REGULAR).text(SELLER_CONFIG.fssai);
      curY += 12;

      doc.font(FONT_BOLD).fontSize(8).fillColor(BRAND_COLORS.ink)
        .text('CIN: ', startX, curY, { continued: true })
        .font(FONT_REGULAR).text(`${SELLER_CONFIG.cin}   |   `, { continued: true })
        .font(FONT_BOLD).text('Website: ', { continued: true })
        .font(FONT_REGULAR).text(SELLER_CONFIG.website);
      curY += 12;

      doc.font(FONT_BOLD).fontSize(8).fillColor(BRAND_COLORS.ink)
        .text('Support: ', startX, curY, { continued: true })
        .font(FONT_REGULAR).text(`${SELLER_CONFIG.email}   |   `, { continued: true })
        .font(FONT_BOLD).text('Phone: ', { continued: true })
        .font(FONT_REGULAR).text(SELLER_CONFIG.phone);

      curY = Math.max(curY + 16, 94);

      const prepared = prepareLineItems(order);
      const {
        lines,
        intraState,
        hasTaxableSupply,
        hasCess,
        totalTaxable,
        totalCgst,
        totalSgst,
        totalIgst,
        totalCess,
        totalGst,
        totalSavings,
        itemTotal,
      } = prepared;
      const invoiceTotals = computeInvoiceTotals(order, prepared);
      const paymentSummary = resolvePaymentSummary(order, invoiceTotals.grandTotal);

      // 2. TAX INVOICE / BILL OF SUPPLY BANNER
      const invoiceHeading = hasTaxableSupply ? 'TAX INVOICE' : 'BILL OF SUPPLY';
      const titleBarHeight = 20;
      doc.rect(startX, curY, contentWidth, titleBarHeight).fill(BRAND_COLORS.primary);
      doc.font(FONT_BOLD).fontSize(10).fillColor('#FFFFFF')
        .text(invoiceHeading, startX, curY + 5, { align: 'center', width: contentWidth });

      curY += titleBarHeight;

      // 3. METADATA & BILL TO / SHIP TO GRID
      const metaRowHeight = 18;
      const halfWidth = contentWidth / 2;

      // Row 1: Invoice No & Place of Supply
      doc.rect(startX, curY, contentWidth, metaRowHeight).lineWidth(0.6).strokeColor(BRAND_COLORS.border).stroke();
      doc.moveTo(startX + halfWidth, curY).lineTo(startX + halfWidth, curY + metaRowHeight).lineWidth(0.6).strokeColor(BRAND_COLORS.border).stroke();

      doc.font(FONT_BOLD).fontSize(8).fillColor(BRAND_COLORS.ink)
        .text('Invoice No.: ', startX + 6, curY + 5, { continued: true })
        .font(FONT_REGULAR).text(invoiceNo);
      doc.font(FONT_BOLD).fontSize(8).fillColor(BRAND_COLORS.ink)
        .text('Place Of Supply: ', startX + halfWidth + 6, curY + 5, { continued: true })
        .font(FONT_REGULAR).text(placeOfSupply);

      curY += metaRowHeight;

      // Row 2: Order No & Invoice Date
      doc.rect(startX, curY, contentWidth, metaRowHeight).lineWidth(0.6).strokeColor(BRAND_COLORS.border).stroke();
      doc.moveTo(startX + halfWidth, curY).lineTo(startX + halfWidth, curY + metaRowHeight).lineWidth(0.6).strokeColor(BRAND_COLORS.border).stroke();

      doc.font(FONT_BOLD).fontSize(8).fillColor(BRAND_COLORS.ink)
        .text('Order No.: ', startX + 6, curY + 5, { continued: true })
        .font(FONT_REGULAR).text(String(order.orderNumber || order.id || 'N/A'));
      doc.font(FONT_BOLD).fontSize(8).fillColor(BRAND_COLORS.ink)
        .text('Invoice Date: ', startX + halfWidth + 6, curY + 5, { continued: true })
        .font(FONT_REGULAR).text(invoiceDate);

      curY += metaRowHeight;

      // Row 3: Bill To / Ship To Addresses
      const addr = order.address || {};
      const snap = order.distributorSnapshot || {};
      const customerName = addr.name || snap.name || order.customerName || order.user_name || order.userName || 'Customer';
      const buyerGstin = addr.gstin || snap.gstin || '';
      const addressLines = [
        addr.appartment || '',
        addr.street || addr.address || snap.address || '',
        [addr.city, addr.state, addr.country, addr.pincode || addr.postal_code ? `- ${addr.pincode || addr.postal_code}` : '']
          .filter(Boolean)
          .join(' '),
        (addr.phone || snap.phone || order.customerPhone) ? `Phone: ${addr.phone || snap.phone || order.customerPhone}` : '',
        buyerGstin ? `Buyer GSTIN: ${buyerGstin}` : '',
      ].filter(Boolean);

      const addrBodyText = addressLines.join('\n');
      doc.font(FONT_REGULAR).fontSize(7.5);
      const addrTextH = doc.heightOfString(addrBodyText, { width: halfWidth - 14, lineGap: 1 });
      const addressHeight = Math.max(addrTextH + 34, 62);

      doc.rect(startX, curY, contentWidth, 16).fill(BRAND_COLORS.primaryLight);
      doc.rect(startX, curY, contentWidth, addressHeight).lineWidth(0.6).strokeColor(BRAND_COLORS.border).stroke();
      doc.moveTo(startX + halfWidth, curY).lineTo(startX + halfWidth, curY + addressHeight).lineWidth(0.6).strokeColor(BRAND_COLORS.border).stroke();

      doc.font(FONT_BOLD).fontSize(8).fillColor(BRAND_COLORS.primary).text('Bill To', startX + 6, curY + 4);
      doc.font(FONT_BOLD).fontSize(8).fillColor(BRAND_COLORS.ink).text(customerName, startX + 6, curY + 20, { width: halfWidth - 12 });
      doc.font(FONT_REGULAR).fontSize(7.5).fillColor(BRAND_COLORS.muted).text(addrBodyText, startX + 6, curY + 31, { width: halfWidth - 12, lineGap: 1 });

      doc.font(FONT_BOLD).fontSize(8).fillColor(BRAND_COLORS.primary).text('Ship To', startX + halfWidth + 6, curY + 4);
      doc.font(FONT_BOLD).fontSize(8).fillColor(BRAND_COLORS.ink).text(customerName, startX + halfWidth + 6, curY + 20, { width: halfWidth - 12 });
      doc.font(FONT_REGULAR).fontSize(7.5).fillColor(BRAND_COLORS.muted).text(addrBodyText, startX + halfWidth + 6, curY + 31, { width: halfWidth - 12, lineGap: 1 });

      curY += addressHeight + 10;

      // 4. ITEMS TABLE
      const cessColWidth = hasCess ? 44 : 0;
      const cols = intraState
        ? [
            { id: 'srNo', title: '#', width: 20, align: 'center' },
            { id: 'description', title: 'Item & Description', width: 134.28 - cessColWidth, align: 'left' },
            { id: 'hsn', title: 'HSN', width: 46, align: 'center' },
            { id: 'qtyUnit', title: 'Qty / Unit', width: 42, align: 'center' },
            { id: 'unitPriceDisplay', title: 'Unit Price', width: 48, align: 'right' },
            { id: 'discountDisplay', title: 'Discount', width: 44, align: 'right' },
            { id: 'taxableDisplay', title: 'Taxable', width: 52, align: 'right' },
            { id: 'cgstDisplay', title: 'CGST', width: 50, align: 'right' },
            { id: 'sgstDisplay', title: 'SGST', width: 50, align: 'right' },
            ...(hasCess ? [{ id: 'cessDisplay', title: 'Cess', width: cessColWidth, align: 'right' }] : []),
            { id: 'totalDisplay', title: 'Total', width: 53, align: 'right' },
          ]
        : [
            { id: 'srNo', title: '#', width: 20, align: 'center' },
            { id: 'description', title: 'Item & Description', width: 158.28 - cessColWidth, align: 'left' },
            { id: 'hsn', title: 'HSN', width: 48, align: 'center' },
            { id: 'qtyUnit', title: 'Qty / Unit', width: 44, align: 'center' },
            { id: 'unitPriceDisplay', title: 'Unit Price', width: 52, align: 'right' },
            { id: 'discountDisplay', title: 'Discount', width: 46, align: 'right' },
            { id: 'taxableDisplay', title: 'Taxable', width: 56, align: 'right' },
            { id: 'igstDisplay', title: 'IGST', width: 60, align: 'right' },
            ...(hasCess ? [{ id: 'cessDisplay', title: 'Cess', width: cessColWidth, align: 'right' }] : []),
            { id: 'totalDisplay', title: 'Total', width: 55, align: 'right' },
          ];

      const headerHeight = 22;

      function drawTableColumnLines(yStart, rowH, color = BRAND_COLORS.border) {
        let x = startX;
        for (let i = 0; i < cols.length - 1; i++) {
          x += cols[i].width;
          doc.moveTo(x, yStart).lineTo(x, yStart + rowH).lineWidth(0.5).strokeColor(color).stroke();
        }
      }

      function drawTableHeader(y) {
        doc.rect(startX, y, contentWidth, headerHeight).fill(BRAND_COLORS.primary);
        drawTableColumnLines(y, headerHeight, '#14532D');
        let hx = startX;
        for (const col of cols) {
          doc.font(FONT_BOLD).fontSize(7).fillColor('#FFFFFF')
            .text(col.title, hx + 2, y + 6, { width: col.width - 4, align: col.align });
          hx += col.width;
        }
        return y + headerHeight;
      }

      curY = drawTableHeader(curY);

      const descCol = cols.find((c) => c.id === 'description');
      const descWidth = (descCol ? descCol.width : 120) - 6;

      lines.forEach((row, idx) => {
        const displayRow = {
          ...row,
          unitPriceDisplay: fmtMoney(row.unitPrice),
          discountDisplay:
            row.monetaryDiscount > 0
              ? `${fmtMoney(row.monetaryDiscount)}\n(-${row.discountPercent.toFixed(0)}%)`
              : fmtMoney(0),
          taxableDisplay: fmtMoney(row.taxableValue),
          cgstDisplay: row.hasValidGst ? `${row.cgstRate}\n${fmtMoney(row.cgstAmt)}` : 'N/A',
          sgstDisplay: row.hasValidGst ? `${row.sgstRate}\n${fmtMoney(row.sgstAmt)}` : 'N/A',
          igstDisplay: row.hasValidGst ? `${row.igstRate}\n${fmtMoney(row.igstAmt)}` : 'N/A',
          cessDisplay: `${row.cessRate}\n${fmtMoney(row.cessAmtNum)}`,
          totalDisplay: fmtMoney(row.lineTotal),
        };

        doc.font(FONT_REGULAR).fontSize(7);
        const descHeight = doc.heightOfString(displayRow.description, { width: descWidth, lineGap: 1 });
        const taxStackHeight = doc.heightOfString(
          intraState ? displayRow.cgstDisplay : displayRow.igstDisplay,
          { width: 46, lineGap: 1 }
        );
        const rowHeight = Math.max(descHeight + 8, taxStackHeight + 8, 22);

        if (curY + rowHeight > MAX_CONTENT_Y - 20) {
          doc.addPage();
          drawTopAccentBar();
          curY = 24;
          curY = drawTableHeader(curY);
        }

        if (idx % 2 === 1) {
          doc.rect(startX, curY, contentWidth, rowHeight).fill(BRAND_COLORS.zebra);
        }
        doc.rect(startX, curY, contentWidth, rowHeight).lineWidth(0.5).strokeColor(BRAND_COLORS.border).stroke();
        drawTableColumnLines(curY, rowHeight);

        let cellX = startX;
        for (const col of cols) {
          const val = String(displayRow[col.id] ?? '');
          const isBoldCell = col.id === 'totalDisplay';
          const usesCurrency = val.includes(CURRENCY);
          const cellFont = usesCurrency
            ? (isBoldCell ? FONT_MONEY_BOLD : FONT_MONEY_REGULAR)
            : (isBoldCell ? FONT_BOLD : FONT_REGULAR);
          doc.font(cellFont)
            .fontSize(7)
            .fillColor(BRAND_COLORS.ink)
            .text(val, cellX + 2.5, curY + 4, {
              width: col.width - 5,
              align: col.align,
              lineGap: 1,
            });
          cellX += col.width;
        }

        curY += rowHeight;
      });

      // Summary Table Row
      const summaryRowHeight = 18;
      if (curY + summaryRowHeight > MAX_CONTENT_Y) {
        doc.addPage();
        drawTopAccentBar();
        curY = 24;
      }

      doc.rect(startX, curY, contentWidth, summaryRowHeight).fill(BRAND_COLORS.primaryLight);
      doc.rect(startX, curY, contentWidth, summaryRowHeight).lineWidth(0.6).strokeColor(BRAND_COLORS.primaryBorder).stroke();
      drawTableColumnLines(curY, summaryRowHeight, BRAND_COLORS.primaryBorder);

      let sumX = startX;
      for (const col of cols) {
        let val = '';
        if (col.id === 'description') val = 'Total';
        else if (col.id === 'discountDisplay' && totalSavings > 0) val = fmtMoney(totalSavings);
        else if (col.id === 'taxableDisplay') val = fmtMoney(totalTaxable);
        else if (col.id === 'cgstDisplay') val = fmtMoney(totalCgst);
        else if (col.id === 'sgstDisplay') val = fmtMoney(totalSgst);
        else if (col.id === 'igstDisplay') val = fmtMoney(totalIgst);
        else if (col.id === 'cessDisplay') val = fmtMoney(totalCess);
        else if (col.id === 'totalDisplay') val = fmtMoney(itemTotal);

        if (val) {
          const sumFont = val.includes(CURRENCY) ? FONT_MONEY_BOLD : FONT_BOLD;
          doc.font(sumFont).fontSize(7).fillColor(BRAND_COLORS.primary)
            .text(val, sumX + 2.5, curY + 5, {
              width: col.width - 5,
              align: col.id === 'description' ? 'left' : 'right',
            });
        }
        sumX += col.width;
      }

      curY += summaryRowHeight + 12;

      // 5. TOTALS BREAKDOWN + PAYMENT DETAILS + AMOUNT IN WORDS
      const shippingFee = invoiceTotals.shipping;
      const grandTotal = invoiceTotals.grandTotal;
      const wordsText = amountInWords(grandTotal);

      const estimatedSummaryHeight = 148;
      if (curY + estimatedSummaryHeight > MAX_CONTENT_Y) {
        doc.addPage();
        drawTopAccentBar();
        curY = 24;
      }

      const summaryStartY = curY;
      const leftColWidth = 286;
      const rightColX = startX + leftColWidth + 14;
      const rightColWidth = contentWidth - leftColWidth - 14;

      doc.font(FONT_BOLD).fontSize(7.5);
      const wordsBoxTextH = doc.heightOfString(wordsText, { width: leftColWidth - 14, lineGap: 1 });
      const wordsBoxH = Math.max(wordsBoxTextH + 22, 34);
      doc.rect(startX, curY, leftColWidth, wordsBoxH).fill(BRAND_COLORS.cream);
      doc.rect(startX, curY, leftColWidth, wordsBoxH).lineWidth(0.6).strokeColor(BRAND_COLORS.border).stroke();
      doc.font(FONT_BOLD).fontSize(7.5).fillColor(BRAND_COLORS.muted)
        .text('Invoice Amount in Words', startX + 7, curY + 5);
      doc.font(FONT_BOLD).fontSize(8).fillColor(BRAND_COLORS.ink)
        .text(wordsText, startX + 7, curY + 16, { width: leftColWidth - 14, lineGap: 1 });

      const payBoxY = curY + wordsBoxH + 8;
      const payRows = [
        ['Payment Method:', paymentSummary.paymentMethod],
        ['Payment Status:', paymentSummary.paymentStatus],
        ['Amount Paid:', fmtMoney(paymentSummary.amountPaid)],
        ['Balance Due:', fmtMoney(paymentSummary.balanceDue)],
      ];
      if (paymentSummary.transactionRef) {
        payRows.push(['Transaction Ref:', String(paymentSummary.transactionRef)]);
      }
      const payBoxH = 20 + payRows.length * 13;
      doc.rect(startX, payBoxY, leftColWidth, payBoxH).fill(BRAND_COLORS.zebra);
      doc.rect(startX, payBoxY, leftColWidth, payBoxH).lineWidth(0.6).strokeColor(BRAND_COLORS.border).stroke();
      doc.font(FONT_BOLD).fontSize(8).fillColor(BRAND_COLORS.primary)
        .text('Payment Summary', startX + 7, payBoxY + 5);

      let py = payBoxY + 19;
      for (const [label, value] of payRows) {
        doc.font(FONT_BOLD).fontSize(7.5).fillColor(BRAND_COLORS.muted).text(label, startX + 7, py);
        const valColor = label === 'Payment Status:' && paymentSummary.isVerified ? BRAND_COLORS.primary : BRAND_COLORS.ink;
        const valStr = String(value);
        doc.font(valStr.includes(CURRENCY) ? FONT_MONEY_BOLD : FONT_BOLD).fontSize(7.5).fillColor(valColor)
          .text(valStr, startX + 95, py, { width: leftColWidth - 102, align: 'right' });
        py += 13;
      }
      const leftBottomY = payBoxY + payBoxH;

      let ry = summaryStartY;
      const drawTotalLine = (label, value, { bold = false, color = BRAND_COLORS.ink } = {}) => {
        doc.font(bold ? FONT_BOLD : FONT_REGULAR).fontSize(8.2).fillColor(color)
          .text(label, rightColX, ry);
        const valFont = value.includes(CURRENCY)
          ? (bold ? FONT_MONEY_BOLD : FONT_MONEY_REGULAR)
          : (bold ? FONT_BOLD : FONT_REGULAR);
        doc.font(valFont).fontSize(8.2).fillColor(color)
          .text(value, rightColX, ry, { width: rightColWidth, align: 'right' });
        ry += 15;
      };

      drawTotalLine('Item Total (Incl. GST)', fmtMoney(itemTotal), { bold: true });
      drawTotalLine('Taxable Value', fmtMoney(totalTaxable), { color: BRAND_COLORS.muted });
      drawTotalLine(hasCess ? 'Total GST + Cess' : 'Total GST', fmtMoney(totalGst + totalCess), { color: BRAND_COLORS.muted });
      drawTotalLine('Handling / Delivery Charges', fmtMoney(shippingFee), { color: BRAND_COLORS.muted });

      if (totalSavings > 0) {
        drawTotalLine('Total Savings', `- ${fmtMoney(totalSavings)}`, { bold: true, color: BRAND_COLORS.primary });
      }
      if (invoiceTotals.roundOff !== 0) {
        drawTotalLine(
          'Round Off',
          `${invoiceTotals.roundOff > 0 ? '+' : '-'} ${fmtMoney(Math.abs(invoiceTotals.roundOff))}`,
          { color: BRAND_COLORS.muted }
        );
      }
      if (invoiceTotals.legacyAdjustment !== 0) {
        drawTotalLine(
          'Legacy Adjustment',
          `${invoiceTotals.legacyAdjustment > 0 ? '+' : '-'} ${fmtMoney(Math.abs(invoiceTotals.legacyAdjustment))}`,
          { color: BRAND_COLORS.warning }
        );
      }

      ry += 2;
      doc.rect(rightColX, ry, rightColWidth, 24).fill(BRAND_COLORS.primary);
      doc.font(FONT_BOLD).fontSize(9.5).fillColor('#FFFFFF')
        .text('Invoice Value', rightColX + 8, ry + 7);
      doc.font(FONT_MONEY_BOLD).fontSize(10).fillColor('#FFFFFF')
        .text(fmtMoney(grandTotal), rightColX, ry + 6.5, { width: rightColWidth - 8, align: 'right' });

      curY = Math.max(leftBottomY, ry + 24) + 16;

      // 6. STATUTORY NOTES & AUTHORIZED SIGNATORY
      const declarationText =
        'Whether GST is payable on reverse-charge - No.\n\n' +
        'Charges/Fees mentioned above (For instance, Delivery Charges, Surge Fees, Packaging Charges, etc.) ' +
        'are apportioned to each product included in this invoice in the ratio of taxable value for computation ' +
        'of applicable Goods and Services Tax and/or Compensation Cess, and accordingly, Goods and Services Tax ' +
        'and/or Compensation Cess are computed, disclosed and collected in the invoice.';

      const sigWidth = 155;
      const sigX = rightMargin - sigWidth;
      const companyHeading = `For ${SELLER_CONFIG.name}`;
      const sigImgBoxW = 104;
      const sigImgBoxH = 44;

      doc.font(FONT_REGULAR).fontSize(7.2);
      const declarationHeight = doc.heightOfString(declarationText, { width: 360, lineGap: 1.5 });
      doc.font(FONT_BOLD).fontSize(8);
      const headingHeight = doc.heightOfString(companyHeading, { width: sigWidth });
      const signatoryBlockHeight = headingHeight + 4 + sigImgBoxH + 14;

      if (curY + Math.max(declarationHeight, signatoryBlockHeight, 90) > MAX_CONTENT_Y) {
        doc.addPage();
        drawTopAccentBar();
        curY = 28;
      }

      doc.font(FONT_REGULAR).fontSize(7.2).fillColor(BRAND_COLORS.muted)
        .text(declarationText, startX, curY, { width: 360, lineGap: 1.5 });

      doc.font(FONT_BOLD).fontSize(8).fillColor(BRAND_COLORS.ink)
        .text(companyHeading, sigX, curY, { width: sigWidth, align: 'right' });

      const sigImageY = curY + headingHeight + 3;
      const signatureData = getSignatureData();
      if (signatureData) {
        try {
          doc.image(signatureData, rightMargin - sigImgBoxW, sigImageY, {
            fit: [sigImgBoxW, sigImgBoxH],
            align: 'right',
            valign: 'bottom',
          });
        } catch (err) {
          console.warn('Signature image loading failed:', err.message);
        }
      }

      doc.font(FONT_ITALIC).fontSize(8).fillColor(BRAND_COLORS.muted)
        .text('(Authorized Signatory)', sigX, sigImageY + sigImgBoxH + 2, { width: sigWidth, align: 'right' });

      // 7. CUSTOMER SUPPORT FOOTER & PAGE NUMBERING ON EVERY PAGE
      const range = doc.bufferedPageRange();
      const totalPages = range.count;
      for (let i = 0; i < totalPages; i++) {
        doc.switchToPage(range.start + i);
        doc.moveTo(startX, 796).lineTo(rightMargin, 796).lineWidth(0.5).strokeColor(BRAND_COLORS.border).stroke();
        doc.font(FONT_REGULAR).fontSize(7.2).fillColor(BRAND_COLORS.muted)
          .text(
            `Customer Support: ${SELLER_CONFIG.email}  |  ${SELLER_CONFIG.phone}  |  ${SELLER_CONFIG.website}`,
            startX,
            802,
            { width: contentWidth - 80, align: 'left', lineBreak: false }
          );
        doc.font(FONT_BOLD).fontSize(7.5).fillColor(BRAND_COLORS.primary)
          .text(`Page ${i + 1} of ${totalPages}`, rightMargin - 75, 802, { width: 75, align: 'right', lineBreak: false });
      }

      doc.end();
    } catch (error) {
      reject(error);
    }
  });
}

module.exports = {
  generateInvoicePdf,
  formatInvoiceNumber,
  formatSequentialInvoiceNumber,
  formatLegacyInvoiceNumber,
  getFinancialYearCode,
  resolveInvoiceChannel,
  recordedRevenueLines,
  prepareLineItems,
  computeInvoiceTotals,
  resolveInvoiceLinePricing,
  resolveInvoiceHsn,
  resolveItemUnit,
  resolvePaymentSummary,
  amountInWords,
  isOrderIntraState,
  SELLER_CONFIG,
  BRAND_COLORS,
  INVOICE_TEMPLATE_VERSION,
};
