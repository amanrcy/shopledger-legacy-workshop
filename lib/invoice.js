var config = require('../config');
var pricing = require('./pricing');
var tax = require('./tax');

function esc(s) {
  return String(s == null ? '' : s)
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;');
}

function round2(n) {
  return Math.round((Number(n) + 1e-9) * 100) / 100;
}

function isRecordedAmount(value) {
  return typeof value === 'number' && isFinite(value);
}

function amountOrNull(value) {
  return isRecordedAmount(value) ? round2(value) : null;
}

function orderTotalOrNull(value) {
  if (typeof value === 'number') return amountOrNull(value);
  if (typeof value !== 'string' || value.trim() === '') return null;

  var numericValue = Number(value);
  return isRecordedAmount(numericValue) ? round2(numericValue) : null;
}

function itemRateOptions(item) {
  if (item && item.gstRate != null && item.gstRate !== '') {
    var explicitRate = Number(item.gstRate);
    if (isFinite(explicitRate)) {
      if (explicitRate >= 0 && explicitRate <= 1) {
        var decimalAndPercent = [explicitRate, explicitRate / 100];
        var uniqueRates = [];

        decimalAndPercent.forEach(function (rate) {
          if (uniqueRates.indexOf(rate) === -1) uniqueRates.push(rate);
        });

        return {
          rates: uniqueRates,
          defaultRate: explicitRate
        };
      }

      var percentRate = explicitRate > 1 ? explicitRate / 100 : explicitRate;
      return { rates: [percentRate], defaultRate: percentRate };
    }
  }

  var hsnRate = tax.getRateForItem(item);
  return { rates: [hsnRate], defaultRate: hsnRate };
}

function resolveLineRates(rows, recordedTax) {
  var result = {
    rates: rows.map(function (row) { return row.rateOptions.defaultRate; }),
    lineTaxes: rows.map(function (row) {
      return row.taxable == null ? null : pricing.round2(row.taxable * row.rateOptions.defaultRate);
    }),
    ambiguous: false,
    rateAmbiguous: false,
    searchLimitReached: false
  };

  if (!isRecordedAmount(recordedTax)) {
    rows.forEach(function (row, index) {
      if (row.taxable == null || row.rateOptions.rates.length <= 1) return;

      var possibleTaxes = [];
      row.rateOptions.rates.forEach(function (rate) {
        var lineTax = pricing.round2(row.taxable * rate);
        if (possibleTaxes.indexOf(lineTax) === -1) possibleTaxes.push(lineTax);
      });

      result.rates[index] = null;
      if (possibleTaxes.length > 1) {
        result.lineTaxes[index] = null;
        result.ambiguous = true;
      }
      result.rateAmbiguous = true;
    });
    return result;
  }

  if (rows.some(function (row) { return row.taxable == null; })) {
    return result;
  }

  // Keep candidate resolution bounded; unresolved cases are reported as ambiguous.
  var maxSearchStates = 4096;
  var visitedStates = 0;
  var matches = [];
  var currentRates = [];
  var currentTaxes = [];
  var targetTax = pricing.round2(recordedTax);

  function search(index, accumulatedTax) {
    if (matches.length > 1 || visitedStates >= maxSearchStates) return;
    visitedStates++;

    if (index === rows.length) {
      if (pricing.round2(accumulatedTax) === targetTax) {
        matches.push({ rates: currentRates.slice(), taxes: currentTaxes.slice() });
      }
      return;
    }

    var row = rows[index];
    row.rateOptions.rates.forEach(function (rate) {
      if (matches.length > 1 || visitedStates >= maxSearchStates) return;

      var lineTax = pricing.round2(row.taxable * rate);
      var nextTax = pricing.round2(accumulatedTax + lineTax);
      if (nextTax > targetTax) return;

      currentRates[index] = rate;
      currentTaxes[index] = lineTax;
      search(index + 1, nextTax);
    });
  }

  search(0, 0);
  result.searchLimitReached = visitedStates >= maxSearchStates;

  if (matches.length === 1 && !result.searchLimitReached) {
    result.rates = matches[0].rates;
    result.lineTaxes = matches[0].taxes;
    return result;
  }

  if (matches.length > 1 || result.searchLimitReached) {
    rows.forEach(function (row, index) {
      var possibleTaxes = [];
      row.rateOptions.rates.forEach(function (rate) {
        var lineTax = pricing.round2(row.taxable * rate);
        if (possibleTaxes.indexOf(lineTax) === -1) possibleTaxes.push(lineTax);
      });
      if (possibleTaxes.length > 1) {
        result.lineTaxes[index] = null;
        result.ambiguous = true;
      }
      if (row.rateOptions.rates.length > 1) {
        result.rates[index] = null;
        result.rateAmbiguous = true;
      }
    });
  }

  return result;
}

function formatAmount(value) {
  return isRecordedAmount(value) ? '₹' + value.toFixed(2) : 'Not recorded';
}

// added for the accountant, 2021-11 (Neha)
exports.computeInvoiceFigures = function (order) {
  var items = Array.isArray(order.items) ? order.items : [];
  var lineSubtotal = pricing.subtotal(items);

  var subtotal = amountOrNull(order.subtotal);
  if (subtotal == null) subtotal = lineSubtotal;

  var discount = amountOrNull(order.discount);
  if (discount == null && !order.coupon) discount = 0;

  var discountBase = lineSubtotal > 0 ? lineSubtotal : subtotal;
  var discountRatio = discount != null && discountBase > 0 ? discount / discountBase : 0;
  var lineRows = [];

  items.forEach(function (item) {
    var lineDiscount = null;
    if (discount != null) {
      // Match pricing.computeTotals: round every proportional line discount
      // independently instead of forcing a residual onto the last line.
      var lineGrossForDiscount = pricing.round2(Number(item.price) * Number(item.qty));
      lineDiscount = pricing.round2(lineGrossForDiscount * discountRatio);
    }

    var gross = pricing.round2(Number(item.price) * Number(item.qty));
    var taxable = lineDiscount == null ? null : round2(gross - lineDiscount);
    var rateOptions = itemRateOptions(item);

    lineRows.push({
      name: item.name,
      sku: item.sku || '-',
      hsn: item.hsn || '-',
      qty: item.qty,
      price: item.price,
      line: gross,
      discount: lineDiscount,
      taxable: taxable,
      rateOptions: rateOptions
    });
  });

  var recordedTax = amountOrNull(order.tax);
  var rateResolution = resolveLineRates(lineRows, recordedTax);
  var reconstructedTax = 0;
  var allLineTaxesKnown = true;

  lineRows.forEach(function (row, index) {
    var rate = rateResolution.rates[index];
    var lineTax = rateResolution.lineTaxes[index];
    row.gstPercent = rate == null ? null : pricing.round2(rate * 100);
    row.lineTax = lineTax;
    row.net = row.taxable == null || lineTax == null ? null : round2(row.taxable + lineTax);

    if (lineTax == null) {
      allLineTaxesKnown = false;
    } else {
      reconstructedTax = pricing.round2(reconstructedTax + lineTax);
    }

    delete row.rateOptions;
  });

  if (!allLineTaxesKnown) reconstructedTax = null;

  var invoiceTax = recordedTax;
  if (invoiceTax == null && discount != null && reconstructedTax != null) invoiceTax = reconstructedTax;
  var totalsComplete = subtotal != null && discount != null && invoiceTax != null;
  var total = totalsComplete ? round2(subtotal - discount + invoiceTax) : orderTotalOrNull(order.total);
  var split = invoiceTax == null ? { cgst: null, sgst: null } : tax.splitCgstSgst(invoiceTax);
  var taxStatus = null;

  if (discount == null) {
    taxStatus = 'incomplete';
  } else if (rateResolution.ambiguous) {
    taxStatus = 'ambiguous';
  } else if (recordedTax == null) {
    taxStatus = 'missing-recorded-tax';
  } else if (reconstructedTax == null) {
    taxStatus = 'incomplete';
  } else if (pricing.round2(reconstructedTax) !== pricing.round2(recordedTax)) {
    taxStatus = 'mismatch';
  }

  return {
    subtotal: subtotal,
    discount: discount,
    tax: invoiceTax,
    cgst: split.cgst,
    sgst: split.sgst,
    total: total,
    rows: lineRows,
    recordedTax: recordedTax,
    reconstructedTax: reconstructedTax,
    taxDiscrepancy: recordedTax == null || reconstructedTax == null
      ? null
      : pricing.round2(reconstructedTax - recordedTax),
    taxStatus: taxStatus
  };
};

exports.render = function (order) {
  var calc = exports.computeInvoiceFigures(order);
  var rowsHtml = '';

  calc.rows.forEach(function (r, idx) {
    rowsHtml += '<tr>' +
      '<td>' + (idx + 1) + '</td>' +
      '<td><strong>' + esc(r.name) + '</strong><div style="font-size:11px;color:#64748b">SKU: ' + esc(r.sku) + '</div></td>' +
      '<td>' + esc(r.hsn) + '</td>' +
      '<td class="r">' + r.qty + '</td>' +
      '<td class="r">₹' + r.price.toFixed(2) + '</td>' +
      '<td class="r">' + (r.gstPercent == null ? 'Not recorded' : r.gstPercent + '%') + '</td>' +
      '<td class="r">' + formatAmount(r.lineTax) + '</td>' +
      '<td class="r"><strong>' + formatAmount(r.line) + '</strong></td>' +
      '</tr>';
  });

  var mismatchBanner = '';
  var recordedOrderTotal = orderTotalOrNull(order.total);
  var ledgerDiff = calc.total == null || recordedOrderTotal == null
    ? null
    : round2(calc.total - recordedOrderTotal);
  if (ledgerDiff != null && Math.abs(ledgerDiff) >= 0.01) {
    mismatchBanner = '<div class="warn-box">' +
      '<strong>Accountant Reconciliation Notice:</strong> Invoice computed total (' + formatAmount(calc.total) + ') ' +
      'differs from Order Ledger recorded total (' + formatAmount(recordedOrderTotal) + ') by ' +
      (ledgerDiff > 0 ? '+₹' : '-₹') + Math.abs(ledgerDiff).toFixed(2) + '.' +
      '</div>';
  }

  var gstWarning = '';
  if (calc.taxStatus === 'mismatch') {
    gstWarning = '<div class="warn-box"><strong>GST Reconciliation Notice:</strong> ' +
      'Reconstructed line GST (' + formatAmount(calc.reconstructedTax) + ') differs from recorded order GST (' +
      formatAmount(calc.recordedTax) + ') by ' +
      (calc.taxDiscrepancy > 0 ? '+₹' : '-₹') + Math.abs(calc.taxDiscrepancy).toFixed(2) + '.' +
      '</div>';
  } else if (calc.taxStatus === 'ambiguous') {
    gstWarning = '<div class="warn-box"><strong>GST Reconciliation Notice:</strong> ' +
      'Line-level GST breakdown is ambiguous; uncertain line taxes and rates are shown as not recorded. ' +
      'Recorded order GST is ' + formatAmount(calc.recordedTax) + '.' +
      '</div>';
  } else if (calc.taxStatus === 'missing-recorded-tax') {
    gstWarning = '<div class="warn-box"><strong>GST Reconciliation Notice:</strong> ' +
      'Recorded order GST is missing. Reconstructed line GST (' + formatAmount(calc.reconstructedTax) +
      ') is unverified.' +
      '</div>';
  } else if (calc.taxStatus === 'incomplete') {
    gstWarning = '<div class="warn-box"><strong>GST Reconciliation Notice:</strong> ' +
      'Line-level GST reconstruction is incomplete because historical taxable amounts are missing. ' +
      'Recorded order GST is ' + formatAmount(calc.recordedTax) + '.' +
      '</div>';
  }

  return '<!doctype html><html><head><meta charset="utf-8">' +
    '<title>Tax Invoice #' + order.id + ' - ' + esc(config.shop.name) + '</title>' +
    '<style>' +
    'body{font-family:-apple-system,BlinkMacSystemFont,"Segoe UI",Roboto,Arial,sans-serif;background:#f1f5f9;color:#0f172a;margin:0;padding:32px 16px}' +
    '.sheet{max-width:780px;margin:0 auto;background:#fff;border:1px solid #cbd5e1;border-radius:8px;padding:32px;box-shadow:0 4px 12px rgba(15,23,42,0.06)}' +
    '.hdr{display:flex;justify-content:space-between;align-items:flex-start;border-bottom:2px solid #0f172a;padding-bottom:18px;margin-bottom:20px}' +
    '.shop-title{font-size:22px;font-weight:700;margin:0 0 4px 0;color:#0f172a}' +
    '.meta{font-size:13px;color:#475569;line-height:1.5}' +
    '.badge{display:inline-block;padding:4px 10px;border-radius:4px;font-size:11px;font-weight:700;text-transform:uppercase;background:#e2e8f0;color:#1e293b}' +
    '.info-grid{display:flex;justify-content:space-between;background:#f8fafc;border:1px solid #e2e8f0;border-radius:6px;padding:14px 18px;margin-bottom:20px;font-size:13px}' +
    'table{width:100%;border-collapse:collapse;font-size:13px;margin-bottom:20px}' +
    'th{background:#f1f5f9;color:#334155;font-weight:600;text-transform:uppercase;font-size:11px;letter-spacing:0.03em;padding:10px 8px;border-bottom:2px solid #cbd5e1;text-align:left}' +
    'td{padding:10px 8px;border-bottom:1px solid #e2e8f0;vertical-align:top}' +
    '.r{text-align:right}' +
    '.totals-wrap{display:flex;justify-content:flex-end}' +
    '.totals-table{width:320px;font-size:13px}' +
    '.totals-table td{padding:6px 8px;border-bottom:1px solid #f1f5f9}' +
    '.totals-table tr.grand td{font-size:16px;font-weight:700;border-top:2px solid #0f172a;border-bottom:none;padding-top:10px}' +
    '.warn-box{margin-top:20px;padding:12px 16px;background:#fef2f2;border:1px solid #fecaca;border-left:4px solid #dc2626;color:#991b1b;font-size:13px;border-radius:4px}' +
    '.actions{margin-top:24px;padding-top:16px;border-top:1px dashed #cbd5e1;display:flex;justify-content:space-between;align-items:center;font-size:12px;color:#64748b}' +
    '.btn-print{background:#0f172a;color:#fff;border:none;padding:8px 16px;border-radius:5px;cursor:pointer;font-size:13px;font-weight:600}' +
    '@media print{body{background:#fff;padding:0}.sheet{border:none;box-shadow:none;padding:0}.btn-print{display:none}}' +
    '</style></head><body>' +
    '<div class="sheet">' +
    '<div class="hdr">' +
    '<div><h1 class="shop-title">' + esc(config.shop.name) + '</h1>' +
    '<div class="meta">' + esc(config.shop.address) + '<br>Phone: ' + esc(config.shop.phone) + '<br><strong>GSTIN: ' + esc(config.shop.gstin) + '</strong> &middot; State: ' + esc(config.shop.stateCode) + '</div></div>' +
    '<div style="text-align:right"><span class="badge">Tax Invoice</span>' +
    '<h2 style="margin:8px 0 2px 0;font-size:18px">INV-' + order.id + '</h2>' +
    '<div class="meta">Date: ' + esc(order.date) + '<br>Status: ' + esc((order.status || 'completed').toUpperCase()) + '</div></div>' +
    '</div>' +
    '<div class="info-grid">' +
    '<div><strong>Billed To:</strong><br>' + esc(order.customer || 'Walk-in Customer') + '</div>' +
    '<div><strong>Payment Mode:</strong><br>' + esc((order.paymentMode || 'cash').toUpperCase()) + '</div>' +
    '<div><strong>Promo Applied:</strong><br>' + (order.coupon ? esc(order.coupon) : 'None') + '</div>' +
    '</div>' +
    '<table><thead><tr><th>#</th><th>Item Description</th><th>HSN</th><th class="r">Qty</th><th class="r">Rate</th><th class="r">GST %</th><th class="r">GST Amt</th><th class="r">Line Gross</th></tr></thead>' +
    '<tbody>' + rowsHtml + '</tbody></table>' +
    '<div class="totals-wrap"><table class="totals-table">' +
    '<tr><td>Gross Subtotal</td><td class="r">' + formatAmount(calc.subtotal) + '</td></tr>' +
    '<tr><td>CGST + SGST (Total GST)</td><td class="r">' + formatAmount(calc.tax) + '</td></tr>' +
    (calc.discount ? '<tr><td>Coupon Discount (' + esc(order.coupon) + ')</td><td class="r" style="color:#16a34a">-' + formatAmount(calc.discount) + '</td></tr>' :
      (calc.discount == null && order.coupon ? '<tr><td>Coupon Discount (' + esc(order.coupon) + ')</td><td class="r">Not recorded</td></tr>' : '')) +
    '<tr class="grand"><td>Invoice Total</td><td class="r">' + formatAmount(calc.total) + '</td></tr>' +
    '</table></div>' +
    mismatchBanner + gstWarning +
    '<div class="actions">' +
    '<span>Computer generated tax invoice &middot; Subject to Pune Jurisdiction</span>' +
    '<button class="btn-print" onclick="window.print()">Print Invoice</button>' +
    '</div>' +
    '</div></body></html>';
};
