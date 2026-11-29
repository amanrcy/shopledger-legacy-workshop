'use strict';

var test = require('node:test');
var assert = require('node:assert/strict');

var invoice = require('../lib/invoice');
var pricing = require('../lib/pricing');
var config = require('../config');

test('invoice figures use the billed HSN GST and total', function () {
  var items = [
    { id: 1, sku: 'GRN-001', name: 'Rice', hsn: '1006', price: 1000, qty: 1 }
  ];
  var order = {
    id: 1001,
    items: items,
    coupon: '',
    subtotal: 1000,
    discount: 0,
    tax: 50,
    total: 1050
  };

  var billed = pricing.computeTotals(items, '');
  var invoiceFigures = invoice.computeInvoiceFigures(order);

  assert.deepEqual(
    {
      subtotal: invoiceFigures.subtotal,
      discount: invoiceFigures.discount,
      tax: invoiceFigures.tax,
      cgst: invoiceFigures.cgst,
      sgst: invoiceFigures.sgst,
      total: invoiceFigures.total
    },
    { subtotal: billed.subtotal, discount: billed.discount, tax: billed.tax, cgst: billed.cgst, sgst: billed.sgst, total: order.total }
  );
  assert.deepEqual(
    invoiceFigures.rows.map(function (row) {
      return { hsn: row.hsn, gstPercent: row.gstPercent, lineTax: row.lineTax };
    }),
    [{ hsn: '1006', gstPercent: 5, lineTax: 50 }]
  );

  var html = invoice.render(order);
  assert.match(html, /<td class="r">5%<\/td>/);
  assert.match(html, /₹50\.00/);
  assert.match(html, /Invoice Total<\/td><td class="r">₹1050\.00/);
  assert.doesNotMatch(html, /differs from Order Ledger recorded total/);
});

test('invoice coupon and GST breakdown match the billed capped discount', function () {
  var items = [
    { id: 1, sku: 'GRN-001', name: 'Rice', hsn: '1006', price: 2000, qty: 1 }
  ];
  var order = {
    id: 1002,
    items: items,
    coupon: 'SAVE10',
    subtotal: 2000,
    discount: 150,
    tax: 92.5,
    total: 1942.5
  };

  var billed = pricing.computeTotals(items, 'SAVE10');
  var invoiceFigures = invoice.computeInvoiceFigures(order);

  assert.deepEqual(
    {
      subtotal: invoiceFigures.subtotal,
      discount: invoiceFigures.discount,
      tax: invoiceFigures.tax,
      cgst: invoiceFigures.cgst,
      sgst: invoiceFigures.sgst,
      total: invoiceFigures.total
    },
    { subtotal: billed.subtotal, discount: billed.discount, tax: billed.tax, cgst: billed.cgst, sgst: billed.sgst, total: order.total }
  );
  assert.deepEqual(
    invoiceFigures.rows.map(function (row) {
      return { hsn: row.hsn, gstPercent: row.gstPercent, lineTax: row.lineTax };
    }),
    [{ hsn: '1006', gstPercent: 5, lineTax: 92.5 }]
  );

  var html = invoice.render(order);
  assert.match(html, /Coupon Discount \(SAVE10\)<\/td><td class="r" style="color:#16a34a">-₹150\.00/);
  assert.match(html, /CGST \+ SGST \(Total GST\)<\/td><td class="r">₹92\.50/);
  assert.match(html, /Invoice Total<\/td><td class="r">₹1942\.50/);
  assert.doesNotMatch(html, /differs from Order Ledger recorded total/);
});

test('FIXED BEHAVIOUR: historical invoice preserves discount after coupon deactivation', function () {
  var originalCoupon = config.coupons.SAVE10;
  var order = {
    id: 2001,
    items: [{ id: 1, sku: 'GRN-001', name: 'Rice', hsn: '1006', price: 2000, qty: 1 }],
    coupon: 'SAVE10',
    subtotal: 2000,
    discount: 150,
    tax: 92.5,
    total: 1942.5
  };

  try {
    config.coupons.SAVE10 = Object.assign({}, originalCoupon, { active: false });
    var figures = invoice.computeInvoiceFigures(order);

    assert.equal(figures.discount, order.discount);
    assert.equal(figures.tax, order.tax);
    assert.equal(figures.total, order.total);
  } finally {
    config.coupons.SAVE10 = originalCoupon;
  }
});

test('FIXED BEHAVIOUR: historical invoice preserves discount after coupon configuration changes', function () {
  var originalCoupon = config.coupons.SAVE10;
  var order = {
    id: 2002,
    items: [{ id: 1, sku: 'GRN-001', name: 'Rice', hsn: '1006', price: 2000, qty: 1 }],
    coupon: 'SAVE10',
    subtotal: 2000,
    discount: 150,
    tax: 92.5,
    total: 1942.5
  };

  try {
    config.coupons.SAVE10 = Object.assign({}, originalCoupon, {
      type: 'flat',
      value: 25,
      maxDiscount: 25
    });
    var figures = invoice.computeInvoiceFigures(order);

    assert.equal(figures.discount, order.discount);
    assert.equal(figures.total, order.total);
  } finally {
    config.coupons.SAVE10 = originalCoupon;
  }
});

test('FIXED BEHAVIOUR: missing historical coupon discount is not recalculated', function () {
  var originalCoupon = config.coupons.SAVE10;
  var order = {
    id: 2007,
    items: [{ id: 1, sku: 'GRN-001', name: 'Rice', hsn: '1006', price: 2000, qty: 1 }],
    coupon: 'SAVE10',
    subtotal: 2000,
    tax: 92.5,
    total: 1942.5
  };

  try {
    config.coupons.SAVE10 = Object.assign({}, originalCoupon, {
      type: 'flat',
      value: 25,
      maxDiscount: 25
    });
    var figures = invoice.computeInvoiceFigures(order);

    assert.equal(figures.discount, null);
    assert.equal(figures.total, order.total);
    assert.equal(figures.rows[0].discount, null);
    assert.match(invoice.render(order), /Coupon Discount \(SAVE10\)<\/td><td class="r">Not recorded/);
  } finally {
    config.coupons.SAVE10 = originalCoupon;
  }
});

test('FIXED BEHAVIOUR: WELCOME invoice reproduces checkout line discount rounding', function () {
  var items = [
    { id: 11, sku: 'A', name: 'Rice', hsn: '1006', price: 640, qty: 1 },
    { id: 12, sku: 'B', name: 'Oil', hsn: '1508', price: 1120, qty: 1 },
    { id: 13, sku: 'C', name: 'Coffee', hsn: '0901', price: 310, qty: 1 }
  ];
  var billed = pricing.computeTotals(items, 'WELCOME');
  var order = {
    id: 2010,
    items: items,
    coupon: 'WELCOME',
    subtotal: billed.subtotal,
    discount: billed.discount,
    tax: billed.tax,
    total: billed.total
  };
  var figures = invoice.computeInvoiceFigures(order);

  assert.equal(billed.tax, 136.84);
  assert.equal(figures.tax, billed.tax);
  assert.deepEqual(figures.rows.map(function (row) { return row.discount; }),
    billed.lines.map(function (line) { return line.discount; }));
  assert.deepEqual(figures.rows.map(function (row) { return row.lineTax; }),
    billed.lines.map(function (line) { return line.tax; }));
});

test('FIXED BEHAVIOUR: legacy fractional gstRate 0.5 uses persisted line tax evidence', function () {
  var order = {
    id: 2011,
    items: [{ id: 14, sku: 'OLD-003', name: 'Legacy item', hsn: '9999', gstRate: 0.5, price: 100, qty: 1 }],
    subtotal: 100,
    discount: 0,
    tax: 0.5,
    total: 100.5
  };
  var figures = invoice.computeInvoiceFigures(order);

  assert.equal(figures.rows[0].gstPercent, 0.5);
  assert.equal(figures.rows[0].lineTax, 0.5);
  assert.equal(figures.tax, 0.5);
  assert.equal(figures.total, 100.5);
});

test('FIXED BEHAVIOUR: percentage discounts preserve mixed GST slabs', function () {
  var items = [
    { id: 15, sku: 'D', name: 'Grain', hsn: '1006', price: 500, qty: 1 },
    { id: 16, sku: 'E', name: 'Tea', hsn: '0902', price: 500, qty: 1 }
  ];
  var billed = pricing.computeTotals(items, 'WELCOME');
  var order = {
    id: 2012,
    items: items,
    coupon: 'WELCOME',
    subtotal: billed.subtotal,
    discount: billed.discount,
    tax: billed.tax,
    total: billed.total
  };
  var figures = invoice.computeInvoiceFigures(order);

  assert.deepEqual(figures.rows.map(function (row) {
    return { discount: row.discount, gstPercent: row.gstPercent, lineTax: row.lineTax };
  }), billed.lines.map(function (line) {
    return { discount: line.discount, gstPercent: line.gstPercent, lineTax: line.tax };
  }));
  assert.equal(figures.tax, billed.tax);
});

test('FIXED BEHAVIOUR: line GST amounts reconcile to persisted billed tax', function () {
  var items = [
    { id: 17, sku: 'F', name: 'Grain', hsn: '1006', price: 640, qty: 1 },
    { id: 18, sku: 'G', name: 'Oil', hsn: '1508', price: 1120, qty: 1 },
    { id: 19, sku: 'H', name: 'Coffee', hsn: '0901', price: 310, qty: 1 }
  ];
  var billed = pricing.computeTotals(items, 'WELCOME');
  var order = {
    id: 2013,
    items: items,
    coupon: 'WELCOME',
    subtotal: billed.subtotal,
    discount: billed.discount,
    tax: billed.tax,
    total: billed.total
  };
  var figures = invoice.computeInvoiceFigures(order);
  var rowTax = figures.rows.reduce(function (sum, row) { return sum + row.lineTax; }, 0);

  assert.equal(figures.tax, order.tax);
  assert.equal(rowTax, order.tax);
  assert.equal(figures.total, order.total);
});

test('FIXED BEHAVIOUR: legacy numeric gstRate 1 means one percent', function () {
  var order = {
    id: 2003,
    items: [{ id: 2, sku: 'OLD-001', name: 'Legacy item', hsn: '9999', gstRate: 1, price: 100, qty: 1 }],
    subtotal: 100,
    discount: 0,
    tax: 1,
    total: 101
  };
  var figures = invoice.computeInvoiceFigures(order);

  assert.equal(figures.rows[0].gstPercent, 1);
  assert.equal(figures.rows[0].lineTax, 1);
  assert.equal(figures.total, 101);
});

test('FIXED BEHAVIOUR: legacy numeric string gstRate "5" means five percent', function () {
  var order = {
    id: 2004,
    items: [{ id: 3, sku: 'OLD-002', name: 'Legacy item', hsn: '9999', gstRate: '5', price: 100, qty: 1 }],
    subtotal: 100,
    discount: 0,
    tax: 5,
    total: 105
  };
  var figures = invoice.computeInvoiceFigures(order);

  assert.equal(figures.rows[0].gstPercent, 5);
  assert.equal(figures.rows[0].lineTax, 5);
  assert.equal(figures.total, 105);
});

test('FIXED BEHAVIOUR: modern decimal and percentage GST records remain supported', function () {
  var order = {
    id: 2005,
    items: [
      { id: 4, sku: 'NEW-001', name: 'Decimal GST item', hsn: '9999', gstRate: 0.05, price: 100, qty: 1 },
      { id: 5, sku: 'NEW-002', name: 'Percent GST item', hsn: '9999', gstRate: 5, price: 200, qty: 1 }
    ],
    subtotal: 300,
    discount: 0,
    tax: 15,
    total: 315
  };
  var figures = invoice.computeInvoiceFigures(order);

  assert.deepEqual(figures.rows.map(function (row) {
    return { gstPercent: row.gstPercent, lineTax: row.lineTax };
  }), [
    { gstPercent: 5, lineTax: 5 },
    { gstPercent: 5, lineTax: 10 }
  ]);
  assert.equal(figures.total, order.total);
});

test('FIXED BEHAVIOUR: historical invoice figures reconcile with persisted billed amounts', function () {
  var order = {
    id: 2006,
    items: [
      { id: 6, sku: 'A', name: 'Five percent item', hsn: '9999', gstRate: 0.05, price: 100, qty: 1 },
      { id: 7, sku: 'B', name: 'Eighteen percent item', hsn: '9999', gstRate: 0.18, price: 200, qty: 1 }
    ],
    coupon: 'RETIRED',
    subtotal: 300,
    discount: 30,
    tax: 36.9,
    total: 306.9
  };
  var figures = invoice.computeInvoiceFigures(order);

  assert.equal(figures.subtotal, order.subtotal);
  assert.equal(figures.discount, order.discount);
  assert.equal(figures.tax, order.tax);
  assert.equal(figures.cgst + figures.sgst, order.tax);
  assert.equal(figures.total, order.total);
  assert.equal(figures.rows.reduce(function (sum, row) { return sum + row.line; }, 0), figures.subtotal);
  assert.equal(figures.rows.reduce(function (sum, row) { return sum + row.discount; }, 0), figures.discount);
  assert.equal(figures.rows.reduce(function (sum, row) { return sum + row.lineTax; }, 0), figures.tax);
  assert.equal(figures.rows.reduce(function (sum, row) { return sum + row.net; }, 0), figures.total);
});

test('FIXED BEHAVIOUR: two legacy 1 percent lines resolve from recorded GST of two rupees', function () {
  var order = {
    id: 2020,
    items: [
      { id: 20, sku: 'L1', name: 'Legacy A', gstRate: 1, price: 100, qty: 1 },
      { id: 21, sku: 'L2', name: 'Legacy B', gstRate: 1, price: 100, qty: 1 }
    ],
    subtotal: 200,
    discount: 0,
    tax: 2,
    total: 202
  };
  var figures = invoice.computeInvoiceFigures(order);
  var html = invoice.render(order);

  assert.deepEqual(figures.rows.map(function (row) { return row.lineTax; }), [1, 1]);
  assert.equal(figures.rows.reduce(function (sum, row) { return sum + row.lineTax; }, 0), order.tax);
  assert.doesNotMatch(html, /GST Reconciliation Notice/);
});

test('FIXED BEHAVIOUR: multi-line legacy fractional rates reconcile to recorded GST', function () {
  var order = {
    id: 2021,
    items: [
      { id: 22, sku: 'L3', name: 'Legacy A', gstRate: 0.5, price: 100, qty: 1 },
      { id: 23, sku: 'L4', name: 'Legacy B', gstRate: 0.5, price: 200, qty: 1 }
    ],
    subtotal: 300,
    discount: 0,
    tax: 1.5,
    total: 301.5
  };
  var figures = invoice.computeInvoiceFigures(order);

  assert.deepEqual(figures.rows.map(function (row) { return row.lineTax; }), [0.5, 1]);
  assert.equal(figures.tax, order.tax);
});

test('FIXED BEHAVIOUR: multi-line modern decimal GST rates remain supported', function () {
  var order = {
    id: 2022,
    items: [
      { id: 24, sku: 'M1', name: 'Modern A', gstRate: 0.05, price: 100, qty: 1 },
      { id: 25, sku: 'M2', name: 'Modern B', gstRate: 0.18, price: 200, qty: 1 }
    ],
    subtotal: 300,
    discount: 0,
    tax: 41,
    total: 341
  };
  var figures = invoice.computeInvoiceFigures(order);

  assert.deepEqual(figures.rows.map(function (row) { return row.lineTax; }), [5, 36]);
  assert.equal(figures.tax, order.tax);
  assert.doesNotMatch(invoice.render(order), /GST Reconciliation Notice/);
});

test('FIXED BEHAVIOUR: persisted tax preserves a modern decimal gstRate of 0.5', function () {
  var order = {
    id: 2029,
    items: [{ id: 34, sku: 'M4', name: 'Modern high-rate item', gstRate: 0.5, price: 100, qty: 1 }],
    subtotal: 100,
    discount: 0,
    tax: 50,
    total: 150
  };
  var figures = invoice.computeInvoiceFigures(order);

  assert.equal(figures.rows[0].gstPercent, 50);
  assert.equal(figures.rows[0].lineTax, 50);
  assert.equal(figures.taxStatus, null);
});

test('FIXED BEHAVIOUR: changed HSN configuration raises a rendered GST warning', function () {
  var originalRate = config.tax.hsnSlabs['1006'];
  var order = {
    id: 2023,
    items: [{ id: 26, sku: 'H1', name: 'Rice', hsn: '1006', price: 100, qty: 1 }],
    subtotal: 100,
    discount: 0,
    tax: 5,
    total: 105
  };

  try {
    config.tax.hsnSlabs['1006'] = 18;
    var figures = invoice.computeInvoiceFigures(order);
    var html = invoice.render(order);

    assert.equal(figures.rows[0].lineTax, 18);
    assert.match(html, /GST Reconciliation Notice/);
    assert.match(html, /Reconstructed line GST/);
  } finally {
    config.tax.hsnSlabs['1006'] = originalRate;
  }
});

test('FIXED BEHAVIOUR: conflicting reconstructed tax is warned in rendered HTML', function () {
  var order = {
    id: 2024,
    items: [{ id: 27, sku: 'H2', name: 'Item', hsn: '1006', price: 100, qty: 1 }],
    subtotal: 100,
    discount: 0,
    tax: 7,
    total: 107
  };
  var html = invoice.render(order);

  assert.match(html, /GST Reconciliation Notice/);
  assert.match(html, /recorded order GST/);
  assert.match(html, /₹7\.00/);
});

test('FIXED BEHAVIOUR: ambiguous fractional line rates are not presented as verified', function () {
  var order = {
    id: 2025,
    items: [
      { id: 28, sku: 'A1', name: 'Ambiguous A', gstRate: 0.5, price: 100, qty: 1 },
      { id: 29, sku: 'A2', name: 'Ambiguous B', gstRate: 0.5, price: 100, qty: 1 }
    ],
    subtotal: 200,
    discount: 0,
    tax: 50.5,
    total: 250.5
  };
  var figures = invoice.computeInvoiceFigures(order);
  var html = invoice.render(order);

  assert.equal(figures.rows.every(function (row) { return row.lineTax == null; }), true);
  assert.match(html, /Line-level GST breakdown is ambiguous/);
  assert.match(html, /GST Reconciliation Notice/);
});

test('FIXED BEHAVIOUR: missing recorded tax is disclosed instead of treated as verified', function () {
  var order = {
    id: 2026,
    items: [{ id: 30, sku: 'M3', name: 'Modern item', gstRate: 5, price: 100, qty: 1 }],
    subtotal: 100,
    discount: 0,
    total: 105
  };
  var html = invoice.render(order);

  assert.match(html, /Recorded order GST is missing/);
  assert.match(html, /GST Reconciliation Notice/);
});

test('FIXED BEHAVIOUR: a fully discounted line has zero GST without a false amount mismatch', function () {
  var order = {
    id: 2027,
    items: [{ id: 31, sku: 'Z1', name: 'Discounted item', gstRate: 0.5, price: 100, qty: 1 }],
    subtotal: 100,
    discount: 100,
    tax: 0,
    total: 0
  };
  var figures = invoice.computeInvoiceFigures(order);

  assert.equal(figures.rows[0].lineTax, 0);
  assert.equal(figures.total, 0);
  assert.doesNotMatch(invoice.render(order), /GST Reconciliation Notice/);
});

test('FIXED BEHAVIOUR: zero GST and zero-value lines do not create false tax warnings', function () {
  var order = {
    id: 2028,
    items: [
      { id: 32, sku: 'Z2', name: 'Zero rate item', gstRate: 0, price: 100, qty: 1 },
      { id: 33, sku: 'Z3', name: 'Zero value item', gstRate: 0.5, price: 0, qty: 1 }
    ],
    subtotal: 100,
    discount: 0,
    tax: 0,
    total: 100
  };
  var figures = invoice.computeInvoiceFigures(order);
  var html = invoice.render(order);

  assert.deepEqual(figures.rows.map(function (row) { return row.lineTax; }), [0, 0]);
  assert.equal(figures.rows[1].gstPercent, null);
  assert.doesNotMatch(html, /GST Reconciliation Notice/);
});

test('FIXED BEHAVIOUR: ambiguous GST preserves recorded billed total when recorded tax is missing', function () {
  var order = {
    id: 2029,
    items: [{ id: 34, sku: 'A4', name: 'Ambiguous item', gstRate: 0.5, price: 100, qty: 1 }],
    subtotal: 100,
    discount: 0,
    total: 100.5
  };
  var figures = invoice.computeInvoiceFigures(order);
  var html = invoice.render(order);

  assert.equal(figures.total, 100.5);
  assert.equal(figures.tax, null);
  assert.match(html, /Invoice Total<\/td><td class="r">₹100\.50/);
  assert.match(html, /Line-level GST breakdown is ambiguous/);
  assert.match(html, /Recorded order GST is Not recorded/);
  assert.match(html, /uncertain line taxes and rates are shown as not recorded/);
});

test('FIXED BEHAVIOUR: numeric-string billed totals participate in ledger reconciliation', function () {
  var order = {
    id: 2030,
    items: [{ id: 35, sku: 'N5', name: 'Numeric string total', gstRate: 5, price: 100, qty: 1 }],
    subtotal: 100,
    discount: 0,
    tax: 5,
    total: '104.00'
  };
  var html = invoice.render(order);

  assert.match(html, /Invoice computed total \(₹105\.00\)/);
  assert.match(html, /Order Ledger recorded total \(₹104\.00\)/);
  assert.match(html, /\+₹1\.00/);
});

test('FIXED BEHAVIOUR: blank and invalid billed totals are not coerced to zero', function () {
  ['','not-a-number', undefined].forEach(function (total) {
    var order = {
      id: 2031,
      items: [{ id: 36, sku: 'N6', name: 'Invalid total', gstRate: 5, price: 100, qty: 1 }],
      subtotal: 100,
      discount: 0,
      tax: 5,
      total: total
    };

    assert.doesNotMatch(invoice.render(order), /differs from Order Ledger recorded total/);
  });
});
