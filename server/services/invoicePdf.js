// Storefront server/services/invoiceService.js rendering code only. Keep in sync with Univillage.
const path = require('path');
const fs = require('fs');
const PDFDocument = require('pdfkit');
function priceAfterKp(price, kpDiscountPercentage) {
  return kpDiscountPercentage > 0
    ? price - (price * kpDiscountPercentage) / 100
    : price;
}

const INVOICE_TEMPLATE_VERSION = 'gst-discount-v1';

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

const LOGO_PATHS = [
  path.resolve(__dirname, '../assets/univillage-logo.jpeg'),
  path.resolve(__dirname, '../../client/public/assets/common/logos/univillage-logo.jpeg'),
];

const SIGNATURE_PATHS = [
  path.resolve(__dirname, '../assets/authorized-signature.png'),
];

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

// Seller defaults (can be overridden via environment variables)
const SELLER_CONFIG = {
  name: process.env.COMPANY_LEGAL_NAME || 'UNIVILLAGE AGRO PRIVATE LIMITED',
  address:
    process.env.COMPANY_ADDRESS ||
    'Uttar Narayan Pur, PO: BK Chungri, PS: Margram, District: Birbhum, West Bengal - 731202, India',
  gstin: process.env.COMPANY_GSTIN || '19AADCU4865F1Z1',
  fssai: process.env.COMPANY_FSSAI || '12825999001163',
  state: 'WEST BENGAL',
  stateCode: '19',
  email: process.env.COMPANY_EMAIL || 'support@univillage.in',
  phone: process.env.COMPANY_PHONE || '+91-9876543210',
};

function resolvePlaceOfSupply(stateName) {
  if (!stateName) return `${SELLER_CONFIG.state} (${SELLER_CONFIG.stateCode})`;
  const upper = String(stateName).trim().toUpperCase();
  const code = STATE_GST_CODES[upper] || '27';
  return `${upper} (${code})`;
}

function formatDate(dateInput) {
  if (!dateInput) return 'Unavailable';
  let d;
  if (typeof dateInput.toDate === 'function') {
    d = dateInput.toDate();
  } else if (typeof (dateInput.seconds ?? dateInput._seconds) === 'number') {
    d = new Date((dateInput.seconds ?? dateInput._seconds) * 1000);
  } else {
    d = new Date(dateInput);
  }
  if (isNaN(d.getTime())) return 'Unavailable';
  const parts = new Intl.DateTimeFormat('en-IN', { timeZone: 'Asia/Kolkata', day: '2-digit', month: '2-digit', year: 'numeric' }).formatToParts(d);
  return ['day', 'month', 'year'].map(type => parts.find(p => p.type === type).value).join('-');
}

function formatInvoiceNumber(orderId, dateInput) {
  const d = dateInput?.toDate ? dateInput.toDate()
    : typeof (dateInput?.seconds ?? dateInput?._seconds) === 'number'
      ? new Date((dateInput.seconds ?? dateInput._seconds) * 1000)
      : dateInput == null ? null : new Date(dateInput);
  if (!d || !Number.isFinite(d.getTime())) throw new Error('A valid original order date is required to generate an invoice number.');
  const parts = new Intl.DateTimeFormat('en-IN', { timeZone: 'Asia/Kolkata', year: '2-digit', month: '2-digit' }).formatToParts(d);
  const yr = parts.find(p => p.type === 'year').value;
  const mo = parts.find(p => p.type === 'month').value;
  const cleanId = String(orderId || '000000').replace(/[^a-zA-Z0-9]/g, '').slice(-8).toUpperCase();
  return `${yr}${mo}C${cleanId}`;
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

    itemTotal += lineTotal;
    totalTaxable += taxableAmt;
    totalCgst += cgstAmt;
    totalSgst += sgstAmt;
    totalIgst += igstAmt;
    totalCess += cessAmt;

    const name = item.name || item.productName || item.comboName || 'Item';
    const variant = item.weight || item.variant_name || '';
    const description = variant ? `${name}\n${variant}` : name;
    const hsn = resolveInvoiceHsn(item);

    return {
      srNo: index + 1,
      description,
      hsn,
      qty,
      productRate: originalPrice.toFixed(2),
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
      totalAmt: lineTotal.toFixed(2),
      effectiveUnitPrice,
      lineTotal,
    };
  });

  return {
    lines,
    intraState,
    pricingSource,
    itemTotal: round2(itemTotal),
    totalTaxable: round2(totalTaxable),
    totalCgst: round2(totalCgst),
    totalSgst: round2(totalSgst),
    totalIgst: round2(totalIgst),
    totalCess: round2(totalCess),
  };
}

// Reuse the invoice's immutable order-time pricing for reporting. An order
// without a usable price snapshot is not valued using today's catalog price.
function recordedRevenueLines(order) {
  const items = Array.isArray(order?.items) ? order.items : [];
  const kpPct = Number(order?.kp_discount_percentage || 0);
  const candidate = computeMemberCandidateTotal(items, getShippingFee(order));
  const memberMode = kpPct > 0 || (candidate !== null && order.total_amount != null && Math.abs(Number(order.total_amount) - candidate) <= 0.5);
  return items.map(item => {
    const raw = item.effective_unit_price ?? item.unit_price ?? item.price;
    if (!(typeof raw === 'number' && Number.isFinite(raw) && raw >= 0) && !(memberMode && getMemberPrice(item) !== null)) return null;
    const price = resolveInvoiceLinePricing(item, { memberMode, kpPct });
    return Number.isFinite(price.lineTotal) && price.lineTotal >= 0 ? price.lineTotal : null;
  });
}

/**
 * Generates the PDF document buffer in memory matching the Zepto/Commodum Tax Invoice layout.
 */
async function generateInvoicePdf(order) {
  return new Promise(async (resolve, reject) => {
    try {
      const doc = new PDFDocument({
        size: 'A4',
        margin: 28,
        bufferPages: true,
      });

      const buffers = [];
      doc.on('data', buffers.push.bind(buffers));
      doc.on('end', () => resolve(Buffer.concat(buffers)));

      const pageWidth = 595.28;
      const leftMargin = 28;
      const rightMargin = pageWidth - 28;
      const contentWidth = rightMargin - leftMargin; // ~539.28 pt

      const invoiceNo = order.invoiceNumber || formatInvoiceNumber(order.id, order.created_at || order.createdAt);
      const invoiceDate = formatDate(order.created_at || order.createdAt);
      const placeOfSupply = resolvePlaceOfSupply(order.address?.state);

      // 1. TOP HEADER (Seller Info on Left + UniVillage Logo on Right)
      const startX = leftMargin;
      let curY = 28;

      // UniVillage Logo on right (cached in memory across PDF renders)
      const logoData = getLogoData();
      if (logoData) {
        try {
          doc.image(logoData, rightMargin - 100, curY - 10, { width: 125, height: 75 });
        } catch (err) {
          console.warn('Logo image loading failed:', err.message);
        }
      }

      // Company info on left
      doc.font('Helvetica-Bold').fontSize(13).fillColor('#000000').text(SELLER_CONFIG.name, startX, curY);
      doc.font('Helvetica').fontSize(8.5).fillColor('#222222').text(SELLER_CONFIG.address, startX, curY + 18, { width: 375 });
      doc.font('Helvetica-Bold').fontSize(8.5).text('GSTIN: ', startX, curY + 44, { continued: true })
        .font('Helvetica').text(SELLER_CONFIG.gstin);
      doc.font('Helvetica-Bold').fontSize(8.5).text('FSSAI: ', startX, curY + 56, { continued: true })
        .font('Helvetica').text(SELLER_CONFIG.fssai);

      curY += 80;

      // 2. TAX INVOICE / BILL OF SUPPLY BAR
      const titleBarHeight = 18;
      doc.rect(startX, curY, contentWidth, titleBarHeight).lineWidth(0.8).strokeColor('#000000').stroke();
      doc.font('Helvetica-Bold').fontSize(9).fillColor('#000000')
        .text('TAX INVOICE/BILL OF SUPPLY', startX, curY + 5, { align: 'center', width: contentWidth });

      curY += titleBarHeight;

      // 3. METADATA & BILL TO / SHIP TO GRID
      const metaRowHeight = 18;
      const halfWidth = contentWidth / 2;

      // Row 1: Invoice No & Place of Supply
      doc.rect(startX, curY, contentWidth, metaRowHeight).lineWidth(0.6).strokeColor('#000000').stroke();
      doc.moveTo(startX + halfWidth, curY).lineTo(startX + halfWidth, curY + metaRowHeight).lineWidth(0.6).stroke();

      doc.font('Helvetica-Bold').fontSize(8.5).text('Invoice No.: ', startX + 6, curY + 5, { continued: true })
        .font('Helvetica').text(invoiceNo);
      doc.font('Helvetica-Bold').fontSize(8.5).text('Place Of Supply : ', startX + halfWidth + 6, curY + 5, { continued: true })
        .font('Helvetica').text(placeOfSupply);

      curY += metaRowHeight;

      // Row 2: Order No & Date
      doc.rect(startX, curY, contentWidth, metaRowHeight).lineWidth(0.6).strokeColor('#000000').stroke();
      doc.moveTo(startX + halfWidth, curY).lineTo(startX + halfWidth, curY + metaRowHeight).lineWidth(0.6).stroke();

      doc.font('Helvetica-Bold').fontSize(8.5).text('Order No.: ', startX + 6, curY + 5, { continued: true })
        .font('Helvetica').text(String(order.orderNumber || order.id || 'N/A'));
      doc.font('Helvetica-Bold').fontSize(8.5).text('Date : ', startX + halfWidth + 6, curY + 5, { continued: true })
        .font('Helvetica').text(invoiceDate);

      curY += metaRowHeight;

      // Row 3: Bill To / Ship To Addresses
      const addr = order.address || {};
      const customerName = addr.name || [addr.first_name, addr.last_name].filter(Boolean).join(' ') || order.customerName || order.user_name || order.userName || 'Customer';
      const buyerGstin = order.distributorSnapshot?.gstin || addr.gstin || '';
      const addressLines = [
        addr.appartment || addr.apartment || '',
        addr.address || addr.street || '',
        [addr.city, addr.state, addr.country, (addr.pincode || addr.postal_code) ? `- ${addr.pincode || addr.postal_code}` : ''].filter(Boolean).join(' '),
        addr.phone ? `Phone: ${addr.phone}` : '',
        buyerGstin ? `GSTIN: ${buyerGstin}` : '',
      ].filter(Boolean);

      const addressBlockText = [customerName, ...addressLines].join('\n');
      const addressHeight = Math.max(
        doc.heightOfString(addressBlockText, { width: halfWidth - 14, fontSize: 8 }),
        48
      ) + 20;

      doc.rect(startX, curY, contentWidth, addressHeight).lineWidth(0.6).strokeColor('#000000').stroke();
      doc.moveTo(startX + halfWidth, curY).lineTo(startX + halfWidth, curY + addressHeight).lineWidth(0.6).stroke();

      // Bill To Column
      doc.font('Helvetica-Bold').fontSize(8.5).text('Bill To', startX + 6, curY + 4);
      doc.font('Helvetica-Bold').fontSize(8).text(customerName, startX + 6, curY + 16);
      doc.font('Helvetica').fontSize(7.5).text(addressLines.join('\n'), startX + 6, curY + 27, { width: halfWidth - 12 });

      // Ship To Column
      doc.font('Helvetica-Bold').fontSize(8.5).text('Ship To', startX + halfWidth + 6, curY + 4);
      doc.font('Helvetica-Bold').fontSize(8).text(customerName, startX + halfWidth + 6, curY + 16);
      doc.font('Helvetica').fontSize(7.5).text(addressLines.join('\n'), startX + halfWidth + 6, curY + 27, { width: halfWidth - 12 });

      curY += addressHeight + 8;

      // Prepare Rows
      const prepared = prepareLineItems(order);
      const { lines, intraState, totalTaxable, totalCgst, totalSgst, totalIgst, totalCess, itemTotal } = prepared;
      const invoiceTotals = computeInvoiceTotals(order, prepared);

      // 4. ITEMS TABLE (COLUMNS WITH BORDERS DYNAMICALLY FOR INTRA-STATE vs INTER-STATE)
      const cols = intraState
        ? [
            { id: 'srNo', title: 'SR\nNo', width: 22, align: 'center' },
            { id: 'description', title: 'Item &\nDescription', width: 116, align: 'left' },
            { id: 'hsn', title: 'HSN', width: 42, align: 'center' },
            { id: 'qty', title: 'Qty', width: 22, align: 'center' },
            { id: 'productRate', title: 'Product\nRate', width: 40, align: 'right' },
            { id: 'discount', title: 'Disc.', width: 30, align: 'right' },
            { id: 'taxableAmt', title: 'Taxable\nAmt.', width: 42, align: 'right' },
            { id: 'cgstRate', title: 'CGST', width: 30, align: 'right' },
            { id: 'sgstRate', title: 'S/UT\nGST', width: 32, align: 'right' },
            { id: 'cgstAmt', title: 'CGST\nAmt.', width: 32, align: 'right' },
            { id: 'sgstAmt', title: 'S/UT\nGST\nAmt.', width: 34, align: 'right' },
            { id: 'cessRate', title: 'Cess', width: 26, align: 'right' },
            { id: 'cessAmt', title: 'Cess\nAmt.', width: 26, align: 'right' },
            { id: 'totalAmt', title: 'Total\nAmt.', width: 45, align: 'right' },
          ]
        : [
            { id: 'srNo', title: 'SR\nNo', width: 22, align: 'center' },
            { id: 'description', title: 'Item &\nDescription', width: 140, align: 'left' },
            { id: 'hsn', title: 'HSN', width: 46, align: 'center' },
            { id: 'qty', title: 'Qty', width: 24, align: 'center' },
            { id: 'productRate', title: 'Product\nRate', width: 45, align: 'right' },
            { id: 'discount', title: 'Disc.', width: 34, align: 'right' },
            { id: 'taxableAmt', title: 'Taxable\nAmt.', width: 48, align: 'right' },
            { id: 'igstRate', title: 'IGST\nRate', width: 38, align: 'right' },
            { id: 'igstAmt', title: 'IGST\nAmt.', width: 42, align: 'right' },
            { id: 'cessRate', title: 'Cess', width: 26, align: 'right' },
            { id: 'cessAmt', title: 'Cess\nAmt.', width: 26, align: 'right' },
            { id: 'totalAmt', title: 'Total\nAmt.', width: 48, align: 'right' },
          ];

      const headerHeight = 28;

      // Helper to draw vertical lines for table columns
      function drawTableColumnLines(yStart, rowH) {
        let x = startX;
        for (const col of cols) {
          x += col.width;
          doc.moveTo(x, yStart).lineTo(x, yStart + rowH).lineWidth(0.5).strokeColor('#000000').stroke();
        }
      }

      // Draw Header Box
      doc.rect(startX, curY, contentWidth, headerHeight).lineWidth(0.6).strokeColor('#000000').stroke();
      drawTableColumnLines(curY, headerHeight);

      // Render Header Text
      let headerX = startX;
      for (const col of cols) {
        doc.font('Helvetica-Bold').fontSize(6.5).fillColor('#000000')
          .text(col.title, headerX + 1, curY + 3, {
            width: col.width - 2,
            align: col.align,
          });
        headerX += col.width;
      }

      curY += headerHeight;

      for (const row of lines) {
        // Compute text height for description
        const descHeight = doc.heightOfString(row.description, { width: 116, fontSize: 7 });
        const rowHeight = Math.max(descHeight + 8, 20);

        // Page break if necessary
        if (curY + rowHeight > 750) {
          doc.addPage();
          curY = 28;
          // Re-draw table header on new page
          doc.rect(startX, curY, contentWidth, headerHeight).lineWidth(0.6).strokeColor('#000000').stroke();
          drawTableColumnLines(curY, headerHeight);
          let hx = startX;
          for (const col of cols) {
            doc.font('Helvetica-Bold').fontSize(6.5).fillColor('#000000')
              .text(col.title, hx + 1, curY + 3, { width: col.width - 2, align: col.align });
            hx += col.width;
          }
          curY += headerHeight;
        }

        // Draw Row Box & Columns
        doc.rect(startX, curY, contentWidth, rowHeight).lineWidth(0.5).strokeColor('#000000').stroke();
        drawTableColumnLines(curY, rowHeight);

        // Fill Row Text
        let cellX = startX;
        for (const col of cols) {
          const val = String(row[col.id] ?? '');
          const isDesc = col.id === 'description';
          doc.font(isDesc ? 'Helvetica' : 'Helvetica').fontSize(6.8).fillColor('#000000')
            .text(val, cellX + 1.5, curY + 4, {
              width: col.width - 3,
              align: col.align,
            });
          cellX += col.width;
        }

        curY += rowHeight;
      }

      // Summary Table Row (Taxable total, CGST total, SGST total, Cess total, Total Amt)
      const summaryRowHeight = 16;
      doc.rect(startX, curY, contentWidth, summaryRowHeight).lineWidth(0.6).strokeColor('#000000').stroke();
      drawTableColumnLines(curY, summaryRowHeight);

      let sumX = startX;
      for (const col of cols) {
        let val = '';
        if (col.id === 'taxableAmt') val = totalTaxable.toFixed(2);
        else if (col.id === 'cgstAmt') val = totalCgst.toFixed(2);
        else if (col.id === 'sgstAmt') val = totalSgst.toFixed(2);
        else if (col.id === 'igstAmt') val = totalIgst.toFixed(2);
        else if (col.id === 'cessAmt') val = totalCess.toFixed(2);
        else if (col.id === 'totalAmt') val = itemTotal.toFixed(2);

        if (val) {
          doc.font('Helvetica-Bold').fontSize(7).fillColor('#000000')
            .text(val, sumX + 1, curY + 4, { width: col.width - 2, align: 'right' });
        }
        sumX += col.width;
      }

      curY += summaryRowHeight + 10;

      // 5. TOTALS BREAKDOWN (Right-aligned Box)
      const shippingFee = invoiceTotals.shipping;
      const grandTotal = invoiceTotals.grandTotal;

      const totalsBoxY = curY;
      const totalsWidth = 180;
      const totalsX = rightMargin - totalsWidth;

      doc.font('Helvetica-Bold').fontSize(8.5).fillColor('#000000')
        .text('Item Total', startX + 6, totalsBoxY);
      doc.font('Helvetica-Bold').fontSize(8.5)
        .text(itemTotal.toFixed(2), totalsX, totalsBoxY, { width: totalsWidth - 6, align: 'right' });

      curY += 14;
      doc.font('Helvetica').fontSize(8.5).fillColor('#333333')
        .text('Handling / Delivery Charges', startX + 6, curY);
      doc.font('Helvetica').fontSize(8.5)
        .text(shippingFee > 0 ? shippingFee.toFixed(2) : '0', totalsX, curY, { width: totalsWidth - 6, align: 'right' });

      if (invoiceTotals.roundOff !== 0) {
        curY += 14;
        doc.font('Helvetica').fontSize(8.5).fillColor('#333333')
          .text('Round Off', startX + 6, curY);
        doc.font('Helvetica').fontSize(8.5)
          .text(
            `${invoiceTotals.roundOff > 0 ? '+' : '-'} ${Math.abs(invoiceTotals.roundOff).toFixed(2)}`,
            totalsX,
            curY,
            { width: totalsWidth - 6, align: 'right' }
          );
      }

      if (invoiceTotals.legacyAdjustment !== 0) {
        curY += 14;
        doc.font('Helvetica').fontSize(8.5).fillColor('#b45309')
          .text('Legacy Adjustment', startX + 6, curY);
        doc.font('Helvetica').fontSize(8.5)
          .text(
            `${invoiceTotals.legacyAdjustment > 0 ? '+' : '-'} ${Math.abs(invoiceTotals.legacyAdjustment).toFixed(2)}`,
            totalsX,
            curY,
            { width: totalsWidth - 6, align: 'right' }
          );
      }

      curY += 16;
      doc.moveTo(startX, curY).lineTo(rightMargin, curY).lineWidth(0.8).strokeColor('#000000').stroke();

      curY += 4;
      doc.font('Helvetica-Bold').fontSize(9.5).fillColor('#000000')
        .text('Invoice Value', startX + 6, curY);
      doc.font('Helvetica-Bold').fontSize(9.5)
        .text(grandTotal.toFixed(2), totalsX, curY, { width: totalsWidth - 6, align: 'right' });

      curY += 14;
      doc.moveTo(startX, curY).lineTo(rightMargin, curY).lineWidth(0.8).strokeColor('#000000').stroke();

      // 6. STATUTORY NOTES & DECLARATION
      curY += 20;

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
      const sigImgBoxH = 48;

      doc.font('Helvetica').fontSize(7.5);
      const declarationHeight = doc.heightOfString(declarationText, { width: 360, lineGap: 2 });
      doc.font('Helvetica-Bold').fontSize(8);
      const headingHeight = doc.heightOfString(companyHeading, { width: sigWidth });
      const signatoryBlockHeight = headingHeight + 4 + sigImgBoxH + 14;

      // If close to page bottom, add page for clean signatory
      if (curY + Math.max(declarationHeight, signatoryBlockHeight, 95) > 800) {
        doc.addPage();
        curY = 30;
      }

      doc.font('Helvetica').fontSize(7.5).fillColor('#333333').text(
        declarationText,
        startX,
        curY,
        { width: 360, lineGap: 2 }
      );

      // Authorized Signatory on the right
      doc.font('Helvetica-Bold').fontSize(8).fillColor('#000000')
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

      doc.font('Helvetica-Oblique').fontSize(8).fillColor('#555555')
        .text('(Authorized Signatory)', sigX, sigImageY + sigImgBoxH + 2, { width: sigWidth, align: 'right' });

      doc.end();
    } catch (error) {
      reject(error);
    }
  });
}

module.exports = {
  generateInvoicePdf,
  formatInvoiceNumber,
  recordedRevenueLines,
  prepareLineItems,
  computeInvoiceTotals,
  resolveInvoiceLinePricing,
};
