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

function buildFrontendSandbox(bookingsJsCode, role = 'DISPATCHER') {
  const elements = {
    billingTableBody: { innerHTML: '' },
    revertBookingId: { value: '' },
    revertModalTargetNo: { textContent: '' },
    revertModalClientName: { textContent: '' },
    revertModalStageBadge: { className: '', textContent: '' },
    revertInvoicedWarning: { style: { display: 'none' } },
    revertVoidInvoiceNo: { textContent: '' },
    revertReasonInput: { value: '' },
    revertReasonCounter: { textContent: '', style: { color: '' } }
  };

  const fakeWindow = {
    API_BASE: 'http://127.0.0.1:5000/api',
    currentUser: { role }
  };
  const fakeDocument = {
    getElementById: (id) => elements[id] || null,
    createElement: (tag) => ({ tagName: tag.toUpperCase(), value: '', textContent: '' }),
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
      canRevertBookingClient,
      getRevertedBadgeHtml,
      getVoidedInvoiceBadgeHtml,
      openRevertBookingModal,
      onRevertReasonInput,
      renderBillingTable,
      setBookings: (arr) => { bookingsList = arr; }
    };`
  );

  const exportsObj = fn(fakeWindow, fakeDocument, fakeWindow.API_BASE, [], [], [], () => {});
  return { ...exportsObj, elements };
}

async function runTests() {
  console.log('--- Starting Controlled Revert Duty Slip & Accountability Tests ---');

  // Test 1: HTML & Client Permission Matrix Verification
  const htmlPath = path.resolve(__dirname, '../../WingsUI/aggregator-admin.html');
  const html = fs.readFileSync(htmlPath, 'utf8');

  assert(html.includes('id="revertBookingModal"'), 'Expected #revertBookingModal');
  assert(html.includes('id="revertInvoicedWarning"'), 'Expected #revertInvoicedWarning');
  assert(html.includes('id="revertReasonInput"') && html.includes('minlength="10"'), 'Expected #revertReasonInput with minlength=10');
  assert(html.includes('id="auditSubTabBtnMistakes"') && html.includes('Reverted Bookings / Mistakes Log'), 'Expected Admin Reverted Bookings / Mistakes Log tab');
  assert(html.includes('id="mistakesFilterCreatedBy"') && html.includes('id="mistakesFilterRevertedBy"'), 'Expected Created By & Reverted By filters in Mistakes Log');
  assert(html.includes('<option value="REVERT">'), 'Expected REVERT option in #auditFilterAction');

  const bookingsJsCode = fs.readFileSync(path.resolve(__dirname, '../../WingsUI/aggregator-bookings.js'), 'utf8');
  const dispUi = buildFrontendSandbox(bookingsJsCode, 'DISPATCHER');

  const readyToInvBooking = { _id: 'b1', bookingNo: '76001', dutySlipNo: '76001', dutyClosed: true, isInvoiced: false, isPaid: false, has_been_reverted: true, revert_count: 1, lastRevertReason: 'Wrong km' };
  const invoicedBooking = { _id: 'b2', bookingNo: '76002', dutySlipNo: '76002', dutyClosed: true, isInvoiced: true, isPaid: false, invoiceDetails: { invoiceNo: '76002', grandTotal: 2500 } };
  const paidBooking = { _id: 'b3', bookingNo: '76003', dutySlipNo: '76003', dutyClosed: true, isInvoiced: true, isPaid: true, paymentStatus: 'PAID' };

  // Role permissions matrix check
  assert.strictEqual(dispUi.canRevertBookingClient(readyToInvBooking, 'DISPATCHER').allowed, true, 'Dispatcher can revert Ready to invoice');
  assert.strictEqual(dispUi.canRevertBookingClient(readyToInvBooking, 'ADMIN').allowed, true, 'Admin can revert Ready to invoice');
  assert.strictEqual(dispUi.canRevertBookingClient(invoicedBooking, 'DISPATCHER').allowed, false, 'Dispatcher blocked from reverting Invoiced');
  assert.strictEqual(dispUi.canRevertBookingClient(invoicedBooking, 'ADMIN').allowed, true, 'Admin can revert Invoiced');
  assert.strictEqual(dispUi.canRevertBookingClient(paidBooking, 'ADMIN').allowed, false, 'Paid booking must be locked even for Admin');

  const badgeHtml = dispUi.getRevertedBadgeHtml(readyToInvBooking);
  assert(badgeHtml.includes('Reverted (x1)'), `Expected Reverted (x1) badge, got ${badgeHtml}`);

  dispUi.setBookings([readyToInvBooking, invoicedBooking, paidBooking]);
  dispUi.renderBillingTable();
  assert(dispUi.elements.billingTableBody.innerHTML.includes('Revert to Slip Pending'), 'Expected Revert to Slip Pending button in Billing table');
  assert(dispUi.elements.billingTableBody.innerHTML.includes('Reverted (x1)'), 'Expected Reverted (x1) badge in Billing table');
  console.log('✔ Test 1: HTML modal/Mistakes Log, role rules & Reverted (x1) badges verified.');

  // Test 2: Full Backend Workflow (Ready-to-invoice revert -> edits -> reclose -> diffs -> Invoiced Admin void/revert -> Paid lock -> Admin Mistakes Log)
  const { server, baseUrl } = await startTestServer();
  const API = `${baseUrl}/api`;

  try {
    const adminLogin = await axios.post(`${API}/admin/login`, { username: 'admin', password: 'wings@admin123' });
    const adminHeaders = { headers: { Authorization: `Bearer ${adminLogin.data.token}` } };

    const dispLogin = await axios.post(`${API}/admin/login`, { username: 'dispatcher1', password: 'wings@admin123' });
    const dispHeaders = { headers: { Authorization: `Bearer ${dispLogin.data.token}` } };

    const compRes = await axios.get(`${API}/aggregator/companies`, dispHeaders);
    const comp = compRes.data.data[0];

    // 2a. Dispatcher creates booking and closes slip WITHOUT generating invoice yet (Ready to invoice)
    const createRes = await axios.post(
      `${API}/aggregator/bookings`,
      {
        travelDate: '2026-12-20',
        reqTime: '09:00',
        clientId: comp._id,
        clientName: comp.companyName,
        vehicleType: 'Bus',
        vehicleSeatingCapacity: 20,
        packageType: 'OUTSTATION',
        packageRate: '13rs/km',
        guestName: 'Revert Workflow Guest',
        vehicleNumber: 'MH12REV999',
        driverName: 'Suresh Driver',
        driverAccepted: true,
        dutyStarted: true,
        dutyClosed: true,
        isInvoiced: false,
        dutyCloseReadings: {
          reportingKm: 1000,
          releasingKm: 1100,
          totalKms: 100,
          totalHours: 8,
          totalDays: 1,
          tollCharges: 50,
          parkingCharges: 20
        }
      },
      dispHeaders
    );
    const bk = createRes.data.data;
    assert.strictEqual(bk.createdBy, 'dispatcher1');
    assert.strictEqual(bk.createdByRole, 'DISPATCHER');

    // 2b. Validation: reason < 10 chars rejected with 400
    let shortReasonBlocked = false;
    try {
      await axios.post(`${API}/aggregator/bookings/${bk._id}/revert`, { revertReason: 'too short' }, dispHeaders);
    } catch (err) {
      if (err.response && err.response.status === 400) shortReasonBlocked = true;
    }
    assert(shortReasonBlocked, 'Revert reason shorter than 10 characters must be rejected with 400');

    // 2c. Dispatcher reverts Ready-to-invoice booking -> moves back to Slip pending, revert_count = 1
    const rev1Res = await axios.post(
      `${API}/aggregator/bookings/${bk._id}/revert`,
      { revertReason: 'Wrong closing km entered on initial slip' },
      dispHeaders
    );
    assert.strictEqual(rev1Res.data.success, true);
    const afterRev1 = rev1Res.data.data;
    assert.strictEqual(afterRev1.dutyClosed, false, 'Reverted booking should transition dutyClosed -> false (Slip pending)');
    assert.strictEqual(afterRev1.dutyStarted, true, 'Reverted booking stays dutyStarted = true (DR_DUTY_START)');
    assert.strictEqual(afterRev1.status, 'DR_DUTY_START');
    assert.strictEqual(afterRev1.has_been_reverted, true);
    assert.strictEqual(afterRev1.revert_count, 1);
    assert.strictEqual(afterRev1.lastRevertedBy, 'dispatcher1');
    assert.strictEqual(afterRev1.lastRevertReason, 'Wrong closing km entered on initial slip');

    // 2d. Dispatcher edits packageRate & tollCharges after revert, then re-closes duty with new releasingKm/totalKms
    await axios.put(
      `${API}/aggregator/bookings/${bk._id}`,
      {
        packageRate: '15rs/km',
        dutyCloseReadings: {
          reportingKm: 1000,
          releasingKm: 1180,
          totalKms: 180,
          totalHours: 10,
          totalDays: 1,
          tollCharges: 120,
          parkingCharges: 20
        }
      },
      dispHeaders
    );

    const recloseRes = await axios.post(
      `${API}/aggregator/bookings/${bk._id}/close-duty`,
      {
        reportingKm: 1000,
        releasingKm: 1180,
        totalKms: 180,
        totalHours: 10,
        totalDays: 1,
        tollCharges: 120,
        parkingCharges: 20
      },
      dispHeaders
    );
    assert.strictEqual(recloseRes.data.success, true);
    const reclosedBk = recloseRes.data.data;
    assert.strictEqual(reclosedBk.isInvoiced, true);
    const hist1 = reclosedBk.revertHistory[0];
    assert(hist1.postRevertEdits.some((d) => d.field === 'packageRate' && d.oldValue === '13rs/km' && d.newValue === '15rs/km'), 'Expected packageRate diff');
    assert(hist1.postRevertEdits.some((d) => d.field === 'dutyCloseReadings.totalKms' && Number(d.oldValue) === 100 && Number(d.newValue) === 180), 'Expected totalKms diff');
    assert(hist1.postRevertEdits.some((d) => d.field === 'dutyCloseReadings.tollCharges' && Number(d.oldValue) === 50 && Number(d.newValue) === 120), 'Expected tollCharges diff');
    assert(hist1.postRevertEdits.some((d) => d.field === 'invoiceDetails.grandTotal'), 'Expected invoice grandTotal diff');

    // 2e. Now booking is INVOICED: Dispatcher MUST receive 403 Forbidden
    let dispInvoicedBlocked = false;
    try {
      await axios.post(
        `${API}/aggregator/bookings/${bk._id}/revert`,
        { revertReason: 'Dispatcher attempting to revert invoiced booking' },
        dispHeaders
      );
    } catch (err) {
      if (err.response && err.response.status === 403) dispInvoicedBlocked = true;
    }
    assert(dispInvoicedBlocked, 'Dispatcher must be blocked (403) from reverting an already-invoiced booking');

    // 2f. Admin reverts INVOICED booking -> voids invoice (preserved in voidedInvoices) & increments revert_count = 2
    const rev2Res = await axios.post(
      `${API}/aggregator/bookings/${bk._id}/revert`,
      { revertReason: 'Incorrect outstation rate billed by operations' },
      adminHeaders
    );
    const afterRev2 = rev2Res.data.data;
    assert.strictEqual(afterRev2.revert_count, 2);
    assert.strictEqual(afterRev2.isInvoiced, false);
    assert.strictEqual(afterRev2.paymentStatus, 'PENDING');
    assert.strictEqual(afterRev2.invoiceDetails.invoiceStatus, 'VOIDED_REVERTED');
    assert.strictEqual(afterRev2.voidedInvoices.length, 1);
    assert.strictEqual(afterRev2.voidedInvoices[0].invoiceStatus, 'VOIDED_REVERTED');
    assert.strictEqual(afterRev2.voidedInvoices[0].voidedBy, 'admin');

    // 2g. Re-close & Mark PAID -> Paid booking is completely locked even for Admin (400)
    await axios.post(
      `${API}/aggregator/bookings/${bk._id}/close-duty`,
      { totalKms: 180, totalHours: 10, totalDays: 1, tollCharges: 120, parkingCharges: 20 },
      adminHeaders
    );
    await axios.post(
      `${API}/aggregator/bookings/${bk._id}/record-payment`,
      { mode: 'NEFT', utr: 'UTR-REV-PAID', amount: 2975, date: '2026-12-21' },
      adminHeaders
    );

    let paidLocked = false;
    try {
      await axios.post(
        `${API}/aggregator/bookings/${bk._id}/revert`,
        { revertReason: 'Trying to revert a completely paid invoice' },
        adminHeaders
      );
    } catch (err) {
      if (err.response && err.response.status === 400) paidLocked = true;
    }
    assert(paidLocked, 'Paid booking must be completely locked (400) even for Admin');

    // 2h. Admin Reverted Bookings / Mistakes Log endpoint RBAC + filters
    let dispMistakesBlocked = false;
    try {
      await axios.get(`${API}/aggregator/reverted-bookings`, dispHeaders);
    } catch (err) {
      if (err.response && err.response.status === 403) dispMistakesBlocked = true;
    }
    assert(dispMistakesBlocked, 'Dispatcher must be blocked (403) from Admin Reverted Bookings Mistakes Log');

    const mistakesRes = await axios.get(`${API}/aggregator/reverted-bookings?createdBy=dispatcher1&revertedBy=admin`, adminHeaders);
    assert.strictEqual(mistakesRes.data.success, true);
    const loggedBk = mistakesRes.data.data.find((x) => String(x._id) === String(bk._id));
    assert(loggedBk, 'Expected reverted booking in Admin Mistakes Log filtered by createdBy=dispatcher1 & revertedBy=admin');
    assert.strictEqual(loggedBk.revert_count, 2);
    assert.strictEqual(loggedBk.revertHistory.length, 2);

    // 2i. Audit log captures REVERT_BOOKING & POST_REVERT_EDIT & POST_REVERT_RECLOSE
    const revAudit = await axios.get(`${API}/aggregator/audit-logs?action=REVERT`, adminHeaders);
    const actionsSeen = new Set(revAudit.data.data.map((a) => a.action));
    assert(actionsSeen.has('REVERT_BOOKING'), 'Expected REVERT_BOOKING in audit logs');
    assert(actionsSeen.has('POST_REVERT_EDIT'), 'Expected POST_REVERT_EDIT in audit logs');
    assert(actionsSeen.has('POST_REVERT_RECLOSE'), 'Expected POST_REVERT_RECLOSE in audit logs');

    console.log('✔ Test 2: Complete revert API lifecycle, invoice voiding, Paid lock, Before/After diffs & Admin Mistakes Log verified.');
    console.log('\n🎉 ALL CONTROLLED REVERT & ACCOUNTABILITY TESTS PASSED 100%!');
  } finally {
    server.close();
  }
}

runTests().catch((err) => {
  console.error('❌ Test Failed:', err);
  process.exit(1);
});
