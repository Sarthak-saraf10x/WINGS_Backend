const assert = require('assert');
const fs = require('fs');
const path = require('path');
const http = require('http');
const express = require('express');
const axios = require('axios');

const adminRoutes = require('../routes/adminRoutes');
const aggregatorRoutes = require('../routes/aggregatorRoutes');

async function startTestServer() {
  const app = express();
  app.use(express.json());
  app.use('/api/admin', adminRoutes);
  app.use('/api/aggregator', aggregatorRoutes);

  return await new Promise((resolve) => {
    const server = http.createServer(app);
    server.listen(0, '127.0.0.1', () => {
      const { port } = server.address();
      resolve({ server, baseUrl: `http://127.0.0.1:${port}` });
    });
  });
}

function buildFrontendSandbox(bookingsJsCode) {
  const ids = [
    'sheetVehicleType',
    'sheetBusSeaters',
    'sheetPackageType',
    'sheetPackageRateText',
    'sheetRateHintBadge',
    'sheetVendorPackage',
    'sheetVendorRateText',
    'sheetVendorRateHintBadge',
    'sheetClientSelect'
  ];
  const elements = {};
  ids.forEach((id) => {
    elements[id] = {
      id,
      value: '',
      _html: '',
      get innerHTML() { return this._html; },
      set innerHTML(v) { this._html = v; if (v === '') this.options = []; },
      textContent: '',
      required: false,
      style: {},
      options: [],
      selectedIndex: -1,
      appendChild(opt) {
        this.options.push(opt);
      }
    };
  });
  elements.sheetBusSeatersWrap = { id: 'sheetBusSeatersWrap', style: { display: 'none' } };

  const fakeWindow = { API_BASE: 'http://127.0.0.1:5000/api' };
  const fakeDocument = {
    getElementById: (id) => elements[id] || null,
    createElement: (tag) => ({
      tagName: tag.toUpperCase(),
      value: '',
      _text: '',
      get textContent() { return this._text; },
      set textContent(v) { this._text = String(v ?? ''); },
      get text() { return this._text; },
      set text(v) { this._text = String(v ?? ''); }
    }),
    addEventListener: () => {}
  };

  const fn = new Function(
    'window',
    'document',
    'API_BASE',
    'companiesList',
    'vendorsList',
    'packagesList',
    'updateSheetLiveCompleteness',
    `${bookingsJsCode}
    return {
      onSheetVehicleTypeChanged,
      setBusSeatersQuick,
      onSheetPackageChanged,
      onSheetRateTextEdited,
      parseFlexibleRateStringClient,
      formatBookingVehicleDisplay,
      buildDutySlipHtml,
      calculateInvoiceForBookingClient,
      onSheetVendorPackageChanged,
      populatePackageDropdowns,
      setActivePackagesList
    };`
  );

  const mockCompanies = [
    {
      _id: 'comp_1',
      companyName: 'Infosys BPM Pune',
      state: 'Maharashtra',
      gstRate: 5,
      extraHourRoundingRule: 'ROUND_60_MIN',
      rateCards: [
        {
          vehicleCategory: 'Sedan A/C',
          packageName: 'Local 8hr/80km',
          baseHours: 8,
          baseKms: 80,
          basePackageRate: 2200,
          extraKmRate: 18,
          extraHourRate: 200,
          driverDayAllowance: 300,
          nightLateAllowance: 250
        }
      ]
    }
  ];

  const exportsObj = fn(fakeWindow, fakeDocument, fakeWindow.API_BASE, mockCompanies, [], [], () => {});
  return { ...exportsObj, elements };
}

async function runTests() {
  console.log('--- Starting Bus Seaters & Package Rate Input Tests ---');

  // Test 1: HTML Form Structure
  const htmlPath = path.resolve(__dirname, '../../WingsUI/aggregator-admin.html');
  const html = fs.readFileSync(htmlPath, 'utf8');

  const vehSelectMatch = html.match(/<select id="sheetVehicleType"[\s\S]*?<\/select>/);
  assert(vehSelectMatch, '#sheetVehicleType select must exist');
  assert(vehSelectMatch[0].includes('<option value="Sedan A/C">'), 'Existing cab options preserved');
  assert(vehSelectMatch[0].includes('<option value="Bus">Bus</option>'), 'Expected Bus option in #sheetVehicleType');

  assert(html.includes('id="sheetBusSeatersWrap"'), 'Expected #sheetBusSeatersWrap container');
  assert(html.includes('id="sheetBusSeaters"') && html.includes('min="13"') && html.includes('max="50"'), 'Expected #sheetBusSeaters input with min=13 max=50');
  assert(html.includes('id="sheetPackageRateText"'), 'Expected #sheetPackageRateText editable rate field');
  assert(html.includes('id="sheetVendorRateText"'), 'Expected #sheetVendorRateText editable vendor rate field');
  assert(html.includes('value="__ADD_NEW_PACKAGE__"'), 'Expected inline + Add New Package option');
  assert(html.includes('id="customPackageModal"'), 'Expected #customPackageModal');
  console.log('✔ Test 1: HTML Vehicle Type + Bus option, Seaters (13-50) container, Package Type & Rate input verified.');

  // Test 2: Client JS Conditional Bus Seater & Flexible Rate Handling
  const bookingsJsPath = path.resolve(__dirname, '../../WingsUI/aggregator-bookings.js');
  const bookingsJsCode = fs.readFileSync(bookingsJsPath, 'utf8');
  const ui = buildFrontendSandbox(bookingsJsCode);

  // Switch to Bus -> Seaters shows & becomes required
  ui.elements.sheetVehicleType.value = 'Bus';
  ui.onSheetVehicleTypeChanged();
  assert.strictEqual(ui.elements.sheetBusSeatersWrap.style.display, 'block');
  assert.strictEqual(ui.elements.sheetBusSeaters.required, true);
  ui.setBusSeatersQuick(16);
  assert.strictEqual(ui.elements.sheetBusSeaters.value, '16');

  // Switch back to Sedan -> Seaters hides and clears
  ui.elements.sheetVehicleType.value = 'Sedan A/C';
  ui.onSheetVehicleTypeChanged();
  assert.strictEqual(ui.elements.sheetBusSeatersWrap.style.display, 'none');
  assert.strictEqual(ui.elements.sheetBusSeaters.required, false);
  assert.strictEqual(ui.elements.sheetBusSeaters.value, '');

  // Select OUTSTATION -> Does NOT inject default '13rs/km'; rate comes from booking Rate field
  ui.elements.sheetVehicleType.value = 'Bus';
  ui.onSheetVehicleTypeChanged();
  ui.elements.sheetBusSeaters.value = '16';
  ui.elements.sheetPackageType.value = 'OUTSTATION';
  ui.onSheetPackageChanged();
  assert.strictEqual(ui.elements.sheetPackageRateText.value, '');
  ui.elements.sheetPackageRateText.value = '13rs/km';
  ui.onSheetRateTextEdited();
  assert.strictEqual(ui.elements.sheetPackageRateText.value, '13rs/km');
  // Switching package after typing rate preserves entered rate; Vendor rate also stays independent
  ui.elements.sheetVendorPackage.value = 'OUTSTATION';
  ui.onSheetVendorPackageChanged();
  assert.strictEqual(ui.elements.sheetVendorRateText.value, '');

  // Verify populatePackageDropdowns shows clean package names without (rate) in both selects
  ui.populatePackageDropdowns();
  const clientOutstation = ui.elements.sheetPackageType.options.find((o) => o.value === 'OUTSTATION');
  const vendorOutstation = ui.elements.sheetVendorPackage.options.find((o) => o.value === 'OUTSTATION');
  assert(clientOutstation && clientOutstation.textContent === 'OUTSTATION', 'Client Package Type option should not append rate in parentheses');
  assert(vendorOutstation && vendorOutstation.textContent === 'OUTSTATION', 'Vendor Package Type option should not append rate in parentheses');

  // Flexible rate parser checks
  assert.deepStrictEqual(ui.parseFlexibleRateStringClient('13rs/km'), {
    pricingMode: 'PER_KM',
    perKmRate: 13,
    basePackageRate: 0,
    baseHours: 0,
    baseKms: 0,
    extraHourRate: 0
  });
  assert.strictEqual(ui.parseFlexibleRateStringClient('₹14/km').perKmRate, 14);
  assert.strictEqual(ui.parseFlexibleRateStringClient('15.5/km').perKmRate, 15.5);
  assert.strictEqual(ui.parseFlexibleRateStringClient('2500').basePackageRate, 2500);

  // Duty Slip & Client Invoice formatting check
  const sampleBooking = {
    _id: 'b_test_bus',
    bookingNo: '75001',
    dutySlipNo: '75001',
    clientId: 'comp_1',
    clientName: 'Infosys BPM Pune',
    vehicleType: 'Bus',
    vehicleSeatingCapacity: 16,
    packageType: 'OUTSTATION',
    packageRate: '13rs/km',
    packageRates: { driverAllowance: 0, nightAllowance: 0 },
    dutyCloseReadings: { totalKms: 200, totalHours: 10, totalDays: 1, driverAllowance: 0 }
  };
  assert.strictEqual(ui.formatBookingVehicleDisplay(sampleBooking), 'Bus - 16 Seater');
  const slipHtml = ui.buildDutySlipHtml(sampleBooking, { companyLegalName: 'Wings Travels' });
  assert(slipHtml.includes('Bus - 16 Seater'), 'Duty Slip must display "Bus - 16 Seater"');
  assert(slipHtml.includes('OUTSTATION') && !slipHtml.includes('OUTSTATION (13rs/km)'), 'Duty Slip must display package name without rate in brackets');

  const clientInv = ui.calculateInvoiceForBookingClient(
    sampleBooking,
    { _id: 'comp_1', companyName: 'Infosys BPM Pune', state: 'Maharashtra', gstRate: 18, rateCards: [] },
    { state: 'Maharashtra' }
  );
  assert.strictEqual(clientInv.taxableAmount, 2600, `Expected 200km * 13 = 2600, got ${clientInv.taxableAmount}`);
  assert.strictEqual(clientInv.grandTotal, 3068, `Expected 2600 + 18% IGST = 3068, got ${clientInv.grandTotal}`);
  console.log('✔ Test 2: Conditional Bus Seaters toggle/clear, flexible rate parsing, Duty Slip & invoice confirmed.');

  // Test 3: Backend API Validation, Rate Snapshot, Invoice & Audit Trail
  const { server, baseUrl } = await startTestServer();
  const API = `${baseUrl}/api`;
  try {
    const dispLogin = await axios.post(`${API}/admin/login`, { username: 'dispatcher1', password: 'wings@admin123' });
    const dispHeaders = { headers: { Authorization: `Bearer ${dispLogin.data.token}` } };

    // 3a. Reject invalid seater counts (<13 or >50)
    let rejectedLow = false;
    try {
      await axios.post(`${API}/aggregator/bookings`, { vehicleType: 'Bus', vehicleSeatingCapacity: 12 }, dispHeaders);
    } catch (err) {
      if (err.response && err.response.status === 400) rejectedLow = true;
    }
    assert(rejectedLow, 'Expected 400 for Bus seating capacity < 13');

    let rejectedHigh = false;
    try {
      await axios.post(`${API}/aggregator/bookings`, { vehicleType: 'Bus', vehicleSeatingCapacity: 51 }, dispHeaders);
    } catch (err) {
      if (err.response && err.response.status === 400) rejectedHigh = true;
    }
    assert(rejectedHigh, 'Expected 400 for Bus seating capacity > 50');

    // 3b. Dispatcher adds, edits & deletes saved packages with flexible rate strings
    const pkgRes = await axios.post(
      `${API}/aggregator/packages`,
      { packageName: 'Corporate Bus Special', defaultRateText: '13rs/km', description: 'Per-km bus tariff' },
      dispHeaders
    );
    assert.strictEqual(pkgRes.status, 201);
    assert.strictEqual(pkgRes.data.data.perKmRate, 13);

    const updPkgRes = await axios.put(
      `${API}/aggregator/packages/${pkgRes.data.data._id}`,
      { packageName: 'Corporate Bus Updated', defaultRateText: '15rs/km' },
      dispHeaders
    );
    assert.strictEqual(updPkgRes.data.data.packageName, 'Corporate Bus Updated');
    assert.strictEqual(updPkgRes.data.data.perKmRate, 15);

    const delPkgRes = await axios.delete(`${API}/aggregator/packages/${pkgRes.data.data._id}`, dispHeaders);
    assert.strictEqual(delPkgRes.data.success, true);

    // 3c. Create booking with Bus + 16 seaters + OUTSTATION + 13rs/km
    const compRes = await axios.get(`${API}/aggregator/companies`, dispHeaders);
    const comp = compRes.data.data[0];

    const bkRes = await axios.post(
      `${API}/aggregator/bookings`,
      {
        travelDate: '2026-12-12',
        reqTime: '08:30',
        clientId: comp._id,
        clientName: comp.companyName,
        vehicleType: 'Bus',
        vehicleSeatingCapacity: 16,
        packageType: 'OUTSTATION',
        packageRate: '13rs/km',
        vendorId: 'mock_v1',
        vendorName: 'Om Sai Tour & Travels',
        vendorPackage: 'OUTSTATION',
        vendorRate: '11rs/km',
        guestName: 'Team Lead Pune'
      },
      dispHeaders
    );
    assert.strictEqual(bkRes.status, 201);
    const bk = bkRes.data.data;
    assert.strictEqual(bk.vehicleType, 'Bus');
    assert.strictEqual(bk.vehicleSeatingCapacity, 16);
    assert.strictEqual(bk.packageRate, '13rs/km');
    assert.strictEqual(bk.vendorRate, '11rs/km');
    assert.strictEqual(bk.vendorKmRate, 11);

    // 3d. Edit booking rate to 14/km & vendorRate to 12/km & close duty -> verify invoice, payout & audit log
    const editRes = await axios.put(
      `${API}/aggregator/bookings/${bk._id}`,
      {
        packageRate: '14/km',
        vendorRate: '12/km',
        dutyStarted: true,
        dutyClosed: true,
        dutyCloseReadings: {
          reportingKm: 500,
          releasingKm: 600,
          totalKms: 100,
          totalHours: 6,
          totalDays: 1,
          nightStay: false,
          driverAllowance: 0
        }
      },
      dispHeaders
    );
    assert.strictEqual(editRes.data.data.packageRate, '14/km');
    assert.strictEqual(editRes.data.data.vendorRate, '12/km');
    assert.strictEqual(editRes.data.data.vendorKmRate, 12);

    const invRes = await axios.get(`${API}/aggregator/bookings/${bk._id}/invoice`, dispHeaders);
    const inv = invRes.data.data.invoice;
    assert.strictEqual(inv.taxableAmount, 1400, `Expected 100km * 14 = 1400, got ${inv.taxableAmount}`);
    assert.strictEqual(inv.grandTotal, 1652, `Expected 1400 + 18% IGST = 1652, got ${inv.grandTotal}`);
    assert(inv.lineItems.some((li) => li.description.includes('Bus - 16 Seater')), 'Invoice line item should show Bus - 16 Seater');

    const adminLogin = await axios.post(`${API}/admin/login`, { username: 'admin', password: 'wings@admin123' });
    const adminHeaders = { headers: { Authorization: `Bearer ${adminLogin.data.token}` } };

    // Verify Vendor Payouts uses per-km vendorRate (100 Km * 12 = ₹1,200)
    const payoutRes = await axios.get(`${API}/aggregator/vendor-payouts`, adminHeaders);
    const bkPayoutRow = (payoutRes.data.data.bookings || []).find((r) => String(r.bookingId) === String(bk._id));
    assert(bkPayoutRow, 'Expected booking row in vendor payouts report');
    assert.strictEqual(bkPayoutRow.grossRate, 1200, `Expected vendor grossRate 100km * 12 = 1200, got ${bkPayoutRow.grossRate}`);
    assert.strictEqual(bkPayoutRow.vendorRate, '12/km');

    const rateAudit = await axios.get(`${API}/aggregator/audit-logs?action=UPDATE_BOOKING_RATES`, adminHeaders);
    assert(
      rateAudit.data.data.some((l) => l.details && l.details.newValues && l.details.newValues.packageRate === '14/km' && l.details.newValues.vendorRate === '12/km'),
      'Expected UPDATE_BOOKING_RATES audit log entry for client & vendor rate edits'
    );

    console.log('✔ Test 3: Backend seater validation (13-50), Dispatcher custom package, flexible rate billing & audit log verified.');
    console.log('\n🎉 ALL BUS SEATERS & PACKAGE RATE INPUT TESTS PASSED 100%!');
  } finally {
    server.close();
  }
}

runTests().catch((err) => {
  console.error('❌ Test Failed:', err);
  process.exit(1);
});
