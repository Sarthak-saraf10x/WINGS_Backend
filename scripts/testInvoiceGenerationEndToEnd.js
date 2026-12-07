const assert = require('assert');
const fs = require('fs');
const path = require('path');
const http = require('http');
const express = require('express');
const axios = require('axios');

const adminRoutes = require('../routes/adminRoutes');
const aggregatorRoutes = require('../routes/aggregatorRoutes');
const { calculateInvoiceForBooking } = require('../services/invoiceService');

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

async function runTests() {
  console.log('--- Starting Comprehensive End-to-End Invoice Generation Tests ---');

  // Test 1: Service-level calculation checks (Intra-state, Inter-state, Odometer Fallback, Safe empty rateCard)
  const broker = { stateCode: '27-MH', sacCode: '996601' };
  const mhCompany = {
    companyName: 'TCS Pune',
    stateCode: '27-MH',
    gstRate: 18,
    extraHourRoundingRule: 'ROUND_60_MIN',
    tollParkingTaxable: false,
    creditPeriodDays: 30,
    rateCards: [
      {}, // Intentionally incomplete card to ensure no crash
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
  };

  // Fixed package + 20 extra KMs (odometer diff 100 - 0) + 1.25h rounded -> 2h + 300 allowance + 150 non-taxable toll
  const fixedInv = calculateInvoiceForBooking(
    {
      bookingNo: '80001',
      dutySlipNo: '80001',
      vehicleType: 'Sedan A/C',
      packageType: 'Local 8hr/80km',
      dutyCloseReadings: {
        reportingKm: 1000,
        releasingKm: 1100,
        totalKms: 0, // Should compute 1100 - 1000 = 100 from odometer
        totalHours: 9.25, // ROUND_60_MIN -> 2 extra hrs
        totalDays: 1,
        tollCharges: 100,
        parkingCharges: 50
      }
    },
    mhCompany,
    broker
  );
  // Base 2200 + 20*18 (360) + 2*200 (400) + 300 = 3260 taxable; 18% IGST = 586.80; +150 toll = 3996.80 -> 3997
  assert.strictEqual(fixedInv.invoiceNo, '80001');
  assert.strictEqual(fixedInv.isSameState, false);
  assert.strictEqual(fixedInv.taxableAmount, 3260);
  assert.strictEqual(fixedInv.cgstAmount, 0);
  assert.strictEqual(fixedInv.sgstAmount, 0);
  assert.strictEqual(fixedInv.igstRate, 18);
  assert.strictEqual(fixedInv.igstAmount, 586.8);
  assert.strictEqual(fixedInv.tollParkingNonTaxable, 150);
  assert.strictEqual(fixedInv.grandTotal, 3997);

  // Inter-state IGST 18% check
  const kaCompany = { ...mhCompany, stateCode: '29-KA', extraHourRoundingRule: 'EXACT', rateCards: [mhCompany.rateCards[1]] };
  const kaInv = calculateInvoiceForBooking(
    {
      bookingNo: '80002',
      dutySlipNo: '80002',
      vehicleType: 'Bus',
      vehicleSeatingCapacity: 32,
      packageType: 'OUTSTATION',
      packageRate: '15rs/km',
      dutyCloseReadings: { totalKms: 200, totalHours: 10, totalDays: 1, tollCharges: 0, parkingCharges: 0 }
    },
    kaCompany,
    broker
  );
  // 200 * 15 = 3000 taxable; 18% IGST = 540; grandTotal = 3540
  assert.strictEqual(kaInv.isSameState, false);
  assert.strictEqual(kaInv.taxableAmount, 3000);
  assert.strictEqual(kaInv.igstAmount, 540);
  assert.strictEqual(kaInv.grandTotal, 3540);
  assert(kaInv.lineItems.some((li) => li.description.includes('Bus - 32 Seater')));

  // Regression guard: Empty booking + empty readings should NEVER invent 80 Km or Driver Day Allowance
  const emptyInv = calculateInvoiceForBooking(
    {
      bookingNo: '80003',
      dutySlipNo: '80003',
      vehicleType: '',
      packageType: '',
      packageRate: '',
      dutyCloseReadings: {}
    },
    mhCompany,
    broker
  );
  assert.strictEqual(emptyInv.lineItems.length, 0, 'Empty booking should not generate phantom Extra KMs or Driver Allowance');
  assert.strictEqual(emptyInv.grandTotal, 0);

  // Regression guard: OUTSTATION template overridden with a flat rate (e.g. 2500) must not leak 13/km extra KMs
  const flatOutInv = calculateInvoiceForBooking(
    {
      bookingNo: '80004',
      dutySlipNo: '80004',
      vehicleType: 'Sedan A/C',
      packageType: 'OUTSTATION',
      packageRate: '2500',
      packageRates: { pricingMode: 'PER_KM', baseHours: 0, baseKms: 0, perKmRate: 13, driverAllowance: 0 },
      dutyCloseReadings: { totalKms: 80, totalHours: 8, totalDays: 1 }
    },
    { ...mhCompany, rateCards: [] },
    broker
  );
  assert.strictEqual(flatOutInv.lineItems.length, 1, 'Flat rate override should only bill base package when no extra km rate is set');
  assert.strictEqual(flatOutInv.taxableAmount, 2500);

  // Regression guard: Even if company rateCard[0] has driverDayAllowance: 300, closing duty with driverAllowance: 0 must NOT add 300
  const zeroAllowInv = calculateInvoiceForBooking(
    {
      bookingNo: '80005',
      dutySlipNo: '80005',
      vehicleType: 'Sedan A/C',
      packageType: 'Local 8hr/80km',
      packageRate: '2200',
      dutyCloseReadings: { totalKms: 80, totalHours: 8, totalDays: 1, driverAllowance: 0 }
    },
    mhCompany,
    broker
  );
  assert(!zeroAllowInv.lineItems.some((li) => li.description.includes('Driver Day Allowance')), 'driverAllowance: 0 in dutyCloseReadings must NOT fall back to 300');
  assert.strictEqual(zeroAllowInv.taxableAmount, 2200);

  // Verify GST rate is taken dynamically from Client Company (e.g. 5%, 12%, 0%) as single GST without CGST/SGST
  const gst5Inv = calculateInvoiceForBooking(
    { bookingNo: '80006', dutySlipNo: '80006', vehicleType: 'Sedan A/C', packageType: 'OUTSTATION', packageRate: '10/km', dutyCloseReadings: { totalKms: 100 } },
    { ...mhCompany, gstRate: 5 },
    broker
  );
  assert.strictEqual(gst5Inv.igstRate, 5);
  assert.strictEqual(gst5Inv.cgstRate, 0);
  assert.strictEqual(gst5Inv.sgstRate, 0);
  assert.strictEqual(gst5Inv.igstAmount, 50);
  assert.strictEqual(gst5Inv.grandTotal, 1050);

  const gst0Inv = calculateInvoiceForBooking(
    { bookingNo: '80007', dutySlipNo: '80007', vehicleType: 'Sedan A/C', packageType: 'OUTSTATION', packageRate: '10/km', dutyCloseReadings: { totalKms: 100 } },
    { ...mhCompany, gstRate: 0 },
    broker
  );
  assert.strictEqual(gst0Inv.igstRate, 0);
  assert.strictEqual(gst0Inv.igstAmount, 0);
  assert.strictEqual(gst0Inv.grandTotal, 1000);
  console.log('✔ Test 1: Invoice calculation engine (client company GST, odometer fallback, Bus/Cab, safe rate-cards, zero phantom charges) verified.');

  // Test 2: Full Backend Lifecycle: Create -> Guard Before Start -> Start -> Close-Duty -> Re-Generate -> Get Invoice -> Pay -> Audit
  const { server, baseUrl } = await startTestServer();
  const API = `${baseUrl}/api`;

  try {
    const dispLogin = await axios.post(`${API}/admin/login`, { username: 'dispatcher1', password: 'wings@admin123' });
    const dispHeaders = { headers: { Authorization: `Bearer ${dispLogin.data.token}` } };

    const compRes = await axios.get(`${API}/aggregator/companies`, dispHeaders);
    const comp = compRes.data.data[0];

    // 2a. Create booking with Bus + 20 seaters + OUTSTATION + 14/km
    const bkRes = await axios.post(
      `${API}/aggregator/bookings`,
      {
        travelDate: '2026-12-15',
        reqTime: '09:00',
        clientId: comp._id,
        clientName: comp.companyName,
        vehicleType: 'Bus',
        vehicleSeatingCapacity: 20,
        packageType: 'OUTSTATION',
        packageRate: '14/km',
        guestName: 'Invoice Lifecycle Guest',
        vendorName: 'External Test Travels',
        vehicleNumber: 'MH12ZZ1122',
        driverName: 'Test Driver',
        driverAccepted: true
      },
      dispHeaders
    );
    const bk = bkRes.data.data;
    const dsNo = bk.dutySlipNo;

    // 2b. Attempting close-duty BEFORE start-duty must return 400
    let closeBlocked = false;
    try {
      await axios.post(`${API}/aggregator/bookings/${bk._id}/close-duty`, { totalKms: 100 }, dispHeaders);
    } catch (err) {
      if (err.response && err.response.status === 400) closeBlocked = true;
    }
    assert(closeBlocked, 'Closing unstarted duty must be blocked with 400');

    // 2c. Start duty
    const startRes = await axios.post(`${API}/aggregator/bookings/${bk._id}/start-duty`, {}, dispHeaders);
    assert.strictEqual(startRes.data.success, true);

    // 2d. Close duty & auto-generate tax invoice (100 Km * 14/km = 1400 + 18% IGST = 1652)
    const closeRes = await axios.post(
      `${API}/aggregator/bookings/${bk._id}/close-duty`,
      { totalKms: 100, totalHours: 8, totalDays: 1, driverAllowance: 0 },
      dispHeaders
    );
    assert.strictEqual(closeRes.data.success, true);
    assert.strictEqual(closeRes.data.invoice.invoiceNo, dsNo);
    assert.strictEqual(closeRes.data.invoice.grandTotal, 1652);

    // 2e. Update readings & Re-Generate tax invoice from Billing (250 Km * 14/km = 3500 + 18% IGST = 4130)
    const regenRes = await axios.post(
      `${API}/aggregator/bookings/${bk._id}/generate-invoice`,
      { dutyCloseReadings: { totalKms: 250, totalHours: 10, totalDays: 1 } },
      dispHeaders
    );
    assert.strictEqual(regenRes.data.success, true);
    assert.strictEqual(regenRes.data.invoice.invoiceNo, dsNo);
    assert.strictEqual(regenRes.data.invoice.taxableAmount, 3500);
    assert.strictEqual(regenRes.data.invoice.grandTotal, 4130);

    // 2f. GET /invoice returns updated persisted invoice
    const getInvRes = await axios.get(`${API}/aggregator/bookings/${bk._id}/invoice`, dispHeaders);
    assert.strictEqual(getInvRes.data.data.invoice.grandTotal, 4130);

    // 2g. Record payment
    const payRes = await axios.post(
      `${API}/aggregator/bookings/${bk._id}/record-payment`,
      { mode: 'NEFT', utr: 'UTR99887766', amount: 4130, date: '2026-12-16' },
      dispHeaders
    );
    assert.strictEqual(payRes.data.success, true);
    assert.strictEqual(payRes.data.data.paymentStatus, 'PAID');
    assert.strictEqual(payRes.data.data.paymentDetails.utr, 'UTR99887766');

    console.log('✔ Test 2: Full API invoice lifecycle (start -> close -> auto-invoice -> regenerate -> fetch -> payment) verified.');

    // Test 3: Verify client preview recalculates after readings save on invoiced booking
    const bookingsJs = fs.readFileSync(path.resolve(__dirname, '../../WingsUI/aggregator-bookings.js'), 'utf8');
    assert(bookingsJs.includes('triggerBillingInvoicePreview(true)'), 'saveBillingReadings / autoCalcBillingReadings must force recalculate preview');
    assert(bookingsJs.includes('if (!printWindow)'), 'printGeneratedInvoice must safely handle blocked popups');
    console.log('✔ Test 3: Client live invoice preview refresh & popup guard verified.');

    console.log('\n🎉 ALL END-TO-END INVOICE GENERATION TESTS PASSED 100%!');
  } finally {
    server.close();
  }
}

runTests().catch((err) => {
  console.error('❌ Test Failed:', err);
  process.exit(1);
});
