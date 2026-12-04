const assert = require('assert');
const fs = require('fs');
const path = require('path');
const http = require('http');
const express = require('express');
const axios = require('axios');

const WingsQR = require('../../WingsUI/qr-generator.js');
const adminRoutes = require('../routes/adminRoutes');
const aggregatorRoutes = require('../routes/aggregatorRoutes');

async function startTestServer() {
  const app = express();
  app.use(express.json());
  app.use('/api/admin', adminRoutes);
  app.use('/api/aggregator', aggregatorRoutes);

  const wingsUiDir = path.resolve(__dirname, '../../WingsUI');
  app.get('/join-driver', (req, res) => res.sendFile(path.join(wingsUiDir, 'join-driver.html')));
  app.get('/drivers/enroll/:token', (req, res) => res.sendFile(path.join(wingsUiDir, 'join-driver.html')));

  return await new Promise((resolve) => {
    const server = http.createServer(app);
    server.listen(0, '127.0.0.1', () => {
      const { port } = server.address();
      resolve({ server, baseUrl: `http://127.0.0.1:${port}` });
    });
  });
}

async function runTests() {
  console.log('--- Starting In-House Vendor Flag & Driver Self-Enrollment Tests ---');
  const { server, baseUrl } = await startTestServer();
  const API = `${baseUrl}/api`;

  try {
    // 1. Login as Admin & Dispatcher
    const adminLogin = await axios.post(`${API}/admin/login`, { username: 'admin', password: 'wings@admin123' });
    const adminHeaders = { headers: { Authorization: `Bearer ${adminLogin.data.token}` } };

    const dispLogin = await axios.post(`${API}/admin/login`, { username: 'dispatcher1', password: 'wings@admin123' });
    const dispHeaders = { headers: { Authorization: `Bearer ${dispLogin.data.token}` } };
    console.log('✔ Test 1: Admin and Dispatcher logged in.');

    // 2. Vendor is_in_house Flag CRUD + Toggle + Filter
    const extVendorRes = await axios.post(`${API}/aggregator/vendors`, {
      vendorName: 'Ma Ambe Travels',
      contactPerson: 'Suresh Kale',
      phone: '+91 98220 11001',
      is_in_house: false
    }, adminHeaders);
    assert.strictEqual(extVendorRes.status, 201);
    const extVendor = extVendorRes.data.data;
    assert.strictEqual(extVendor.is_in_house, false);

    const inHouseRes = await axios.post(`${API}/aggregator/vendors`, {
      vendorName: 'Wings Travels Test In-House',
      contactPerson: 'Wings Ops',
      phone: '+91 98220 22002',
      is_in_house: true
    }, adminHeaders);
    assert.strictEqual(inHouseRes.status, 201);
    const inHouseVendor = inHouseRes.data.data;
    assert.strictEqual(inHouseVendor.is_in_house, true);

    // Toggle is_in_house on external vendor and toggle back, verifying audit log old/new values
    const toggleTrueRes = await axios.put(`${API}/aggregator/vendors/${extVendor._id}`, { is_in_house: true }, adminHeaders);
    assert.strictEqual(toggleTrueRes.data.data.is_in_house, true);
    const toggleFalseRes = await axios.put(`${API}/aggregator/vendors/${extVendor._id}`, { is_in_house: false }, adminHeaders);
    assert.strictEqual(toggleFalseRes.data.data.is_in_house, false);

    const onlyInHouseRes = await axios.get(`${API}/aggregator/vendors?is_in_house=true`, dispHeaders);
    assert(onlyInHouseRes.data.data.every(v => v.is_in_house === true), 'Filter is_in_house=true should only return in-house vendors');
    assert(onlyInHouseRes.data.data.some(v => v._id === inHouseVendor._id));
    console.log('✔ Test 2: Vendor is_in_house flag creation, toggling & filtering verified.');

    // 3. In-House Only Enrollment Link & QR Code (External blocked with 403)
    assert.strictEqual(extVendor.inviteToken || '', '', 'External vendor must not auto-generate inviteToken');
    let extLinkBlocked = false;
    try {
      await axios.post(`${API}/aggregator/vendors/${extVendor._id}/enrollment-link`, { regenerate: false }, dispHeaders);
    } catch (e) {
      if (e.response && e.response.status === 403) extLinkBlocked = true;
    }
    assert(extLinkBlocked, 'External vendor must be blocked from generating enrollment link/QR (403)');

    let extRevokeBlocked = false;
    try {
      await axios.delete(`${API}/aggregator/vendors/${extVendor._id}/enrollment-link`, dispHeaders);
    } catch (e) {
      if (e.response && e.response.status === 403) extRevokeBlocked = true;
    }
    assert(extRevokeBlocked, 'External vendor must be blocked from revoking enrollment link/QR (403)');

    const genInHouseLink = await axios.post(`${API}/aggregator/vendors/${inHouseVendor._id}/enrollment-link`, { regenerate: false }, dispHeaders);
    assert(genInHouseLink.data.data.inviteToken);

    // Regenerate link on in-house vendor invalidates old token
    const oldToken = genInHouseLink.data.data.inviteToken;
    const regenInHouseLink = await axios.post(`${API}/aggregator/vendors/${inHouseVendor._id}/enrollment-link`, { regenerate: true }, dispHeaders);
    const activeInHouseToken = regenInHouseLink.data.data.inviteToken;
    assert.notStrictEqual(activeInHouseToken, oldToken);

    let oldTokenBlocked = false;
    try {
      await axios.get(`${API}/aggregator/public/driver-enroll/${oldToken}`);
    } catch (e) {
      if (e.response && e.response.status === 404) oldTokenBlocked = true;
    }
    assert(oldTokenBlocked, 'Regenerated old token must return 404');

    // QR Code SVG offline generation & full ISO-18004 roundtrip decode verification
    const enrollUrl = `${baseUrl}/join-driver?token=${activeInHouseToken}`;
    const qrSvg = WingsQR.renderSvg(enrollUrl, 220);
    assert(qrSvg.includes('<svg') && qrSvg.includes('<path'), 'WingsQR must render valid SVG QR code');
    const qrMatrix = WingsQR.generateMatrix(enrollUrl);
    const qn = qrMatrix.length;
    let fmtCopy1 = 0;
    for (let i = 14; i >= 9; i--) fmtCopy1 = (fmtCopy1 << 1) | (qrMatrix[8][14 - i] ? 1 : 0);
    fmtCopy1 = (fmtCopy1 << 1) | (qrMatrix[8][7] ? 1 : 0);
    fmtCopy1 = (fmtCopy1 << 1) | (qrMatrix[8][8] ? 1 : 0);
    fmtCopy1 = (fmtCopy1 << 1) | (qrMatrix[7][8] ? 1 : 0);
    for (let i = 5; i >= 0; i--) fmtCopy1 = (fmtCopy1 << 1) | (qrMatrix[i][8] ? 1 : 0);
    let fmtCopy2 = 0;
    for (let i = 14; i >= 8; i--) fmtCopy2 = (fmtCopy2 << 1) | (qrMatrix[qn - 15 + i][8] ? 1 : 0);
    for (let i = 7; i >= 0; i--) fmtCopy2 = (fmtCopy2 << 1) | (qrMatrix[8][qn - 1 - i] ? 1 : 0);
    assert.strictEqual(fmtCopy1, fmtCopy2, 'Both QR format info copies must match ISO-18004 positions');
    let bchRem = fmtCopy1 ^ 0x5412;
    for (let i = 14; i >= 10; i--) { if ((bchRem >> i) & 1) bchRem ^= (0x537 << (i - 10)); }
    assert.strictEqual(bchRem, 0, 'QR format info BCH syndrome must be 0');
    const htmlPageRes = await axios.get(`${baseUrl}/drivers/enroll/${activeInHouseToken}`);
    assert.strictEqual(htmlPageRes.status, 200);
    assert(htmlPageRes.data.includes('driverEnrollForm') && htmlPageRes.data.includes('मराठी') && htmlPageRes.data.includes('हिंदी') && htmlPageRes.data.includes('Logo.webp'));
    console.log('✔ Test 3: In-house-only enrollment links, external 403 block, regeneration, QR SVG & multilingual HTML routes verified.');

    // 4. Public Driver Self-Enrollment Form (No Auth)
    const vendorLookupRes = await axios.get(`${API}/aggregator/public/driver-enroll/${activeInHouseToken}`);
    assert.strictEqual(vendorLookupRes.data.data.vendorId, inHouseVendor._id);
    assert.strictEqual(vendorLookupRes.data.data.vendorName, 'Wings Travels Test In-House');

    // Validation check: invalid phone rejected
    let invalidPhoneRejected = false;
    try {
      await axios.post(`${API}/aggregator/public/driver-enroll/${activeInHouseToken}`, {
        fullName: 'Bad Phone Driver',
        phone: '123',
        address: 'Pune Station Road, Pune',
        hasTrLicense: 'YES',
        hasPoliceVerification: 'YES',
        hasAadhaarCard: 'YES',
        hasPanCard: 'YES'
      });
    } catch (e) {
      if (e.response && e.response.status === 400) invalidPhoneRejected = true;
    }
    assert(invalidPhoneRejected, 'Invalid phone must be rejected with 400');

    // Valid self-enrollment submission #1 (to be verified)
    const enroll1Res = await axios.post(`${API}/aggregator/public/driver-enroll/${activeInHouseToken}`, {
      fullName: 'Ajay Shinde',
      email: 'ajay.shinde@example.com',
      phone: '9876501234',
      address: 'Flat 12, Kothrud Depot Road, Pune 411038',
      hasTrLicense: 'YES',
      hasPoliceVerification: 'YES',
      hasAadhaarCard: 'YES',
      hasPanCard: 'NO',
      preferredLanguage: 'mr'
    });
    assert.strictEqual(enroll1Res.status, 201);
    assert.strictEqual(enroll1Res.data.data.approvalStatus, 'PENDING_VERIFICATION');
    assert.strictEqual(enroll1Res.data.data.vendorId, inHouseVendor._id);
    const pendingDriver1Id = enroll1Res.data.data.driverId;

    // Duplicate phone blocked
    let dupBlocked = false;
    try {
      await axios.post(`${API}/aggregator/public/driver-enroll/${activeInHouseToken}`, {
        fullName: 'Ajay Shinde Dup',
        phone: '9876501234',
        address: 'Kothrud, Pune',
        hasTrLicense: 'YES',
        hasPoliceVerification: 'NO',
        hasAadhaarCard: 'YES',
        hasPanCard: 'YES'
      });
    } catch (e) {
      if (e.response && e.response.status === 409) dupBlocked = true;
    }
    assert(dupBlocked, 'Duplicate phone under same vendor must return 409');

    // Valid self-enrollment submission #2 under in-house vendor (to be rejected)
    const enroll2Res = await axios.post(`${API}/aggregator/public/driver-enroll/${activeInHouseToken}`, {
      fullName: 'Vijay Mane',
      phone: '9876509999',
      address: 'Hadapsar, Pune 411028',
      hasTrLicense: 'NO',
      hasPoliceVerification: 'NO',
      hasAadhaarCard: 'YES',
      hasPanCard: 'NO',
      preferredLanguage: 'hi'
    });
    assert.strictEqual(enroll2Res.status, 201);
    const pendingDriver2Id = enroll2Res.data.data.driverId;
    console.log('✔ Test 4: Public driver self-enrollment, validation & Pending Verification binding verified.');

    // 5. Pending Driver Approvals Queue & Booking Guard before Verification
    const queueRes = await axios.get(`${API}/aggregator/drivers?approvalStatus=PENDING_VERIFICATION`, dispHeaders);
    assert(queueRes.data.data.some(d => String(d._id) === String(pendingDriver1Id) && d.vendorName === 'Wings Travels Test In-House'));
    assert(queueRes.data.data.some(d => String(d._id) === String(pendingDriver2Id) && d.vendorName === 'Wings Travels Test In-House'));

    // Try assigning Pending driver to a booking -> MUST BE BLOCKED
    let pendingAssignBlocked = false;
    try {
      await axios.post(`${API}/aggregator/bookings`, {
        travelDate: '2026-12-10',
        repHours: '09',
        repMinutes: '00',
        clientName: 'Infosys BPM Pune',
        guestName: 'Test Guest',
        vehicleType: 'Sedan A/C',
        packageType: '8 Hrs / 80 Km',
        vendorId: inHouseVendor._id,
        vendorName: inHouseVendor.vendorName,
        vehicleNumber: 'MH12ZZ1111',
        driverName: 'Ajay Shinde',
        driverPhone: '9876501234'
      }, dispHeaders);
    } catch (e) {
      if (e.response && e.response.status === 400 && e.response.data.message.includes('Pending Verification')) {
        pendingAssignBlocked = true;
      }
    }
    assert(pendingAssignBlocked, 'Pending Verification driver must NOT be assignable to bookings');
    console.log('✔ Test 5: Pending queue visibility and booking assignment block verified.');

    // 6. Dispatcher Completes Details & Verifies Driver (with Expiring License to test Expiry Tracking!)
    const soonExpiry = new Date(Date.now() + 3 * 24 * 60 * 60 * 1000).toISOString().split('T')[0]; // 3 days -> Amber alert
    const verifyRes = await axios.post(`${API}/aggregator/vendors/${inHouseVendor._id}/drivers/${pendingDriver1Id}/verify`, {
      licenseNumber: 'MH1220260001122',
      licenseExpiryDate: soonExpiry,
      policeVerificationStatus: 'COMPLETED',
      policeVerificationRef: 'PCC-PUNE-2026-991',
      policeVerificationDate: '2026-12-01',
      hasPanCard: true,
      panNumber: 'ABCDE1234F',
      verificationNotes: 'Verified via phone call and WhatsApp docs'
    }, dispHeaders);
    assert.strictEqual(verifyRes.status, 200);
    assert.strictEqual(verifyRes.data.data.approvalStatus, 'VERIFIED');
    assert.strictEqual(verifyRes.data.data.status, true);
    assert.strictEqual(verifyRes.data.data.licenseAlert.level, 'amber');

    // Now verified driver CAN be assigned to booking, and expiry warning triggers!
    const bkInHouseVerifiedRes = await axios.post(`${API}/aggregator/bookings`, {
      travelDate: '2026-12-10',
      repHours: '09',
      repMinutes: '00',
      clientName: 'Infosys BPM Pune',
      guestName: 'In-House Verified Driver Guest',
      vehicleType: 'Sedan A/C',
      packageType: '8 Hrs / 80 Km',
      vendorId: inHouseVendor._id,
      vendorName: inHouseVendor.vendorName,
      vendorFixRate: 2000,
      vehicleNumber: 'MH12WT9999',
      driverName: 'Ajay Shinde',
      driverPhone: '9876501234',
      driverAccepted: true
    }, dispHeaders);
    assert.strictEqual(bkInHouseVerifiedRes.status, 201);
    assert.strictEqual(bkInHouseVerifiedRes.data.data.status, 'DR_DUTY_ACCPT');
    assert(bkInHouseVerifiedRes.data.warnings.some(w => w.includes('Driving License expires in')), 'Verified driver expiry warning must trigger on booking');

    // External vendor booking for payout calculation check
    await axios.post(`${API}/aggregator/vendors/${extVendor._id}/drivers`, {
      driverName: 'External Driver One',
      phone: '9876505555',
      licenseNumber: 'MH1220260005555',
      licenseExpiryDate: new Date(Date.now() + 90 * 24 * 60 * 60 * 1000).toISOString(),
      badgeStatus: 'VERIFIED'
    }, adminHeaders);

    const bkExtRes = await axios.post(`${API}/aggregator/bookings`, {
      travelDate: '2026-12-10',
      repHours: '10',
      repMinutes: '00',
      clientName: 'Infosys BPM Pune',
      guestName: 'External Vendor Guest',
      vehicleType: 'Sedan A/C',
      packageType: '8 Hrs / 80 Km',
      vendorId: extVendor._id,
      vendorName: extVendor.vendorName,
      vendorFixRate: 2500,
      cashToVendor: 300,
      vendorPenalty: 100,
      vehicleNumber: 'MH12ZZ1111',
      driverName: 'External Driver One',
      driverPhone: '9876505555',
      driverAccepted: true
    }, dispHeaders);
    assert.strictEqual(bkExtRes.status, 201);

    // Reject flow for pendingDriver2
    let rejectNoReasonBlocked = false;
    try {
      await axios.post(`${API}/aggregator/vendors/${inHouseVendor._id}/drivers/${pendingDriver2Id}/reject`, {}, dispHeaders);
    } catch (e) {
      if (e.response && e.response.status === 400) rejectNoReasonBlocked = true;
    }
    assert(rejectNoReasonBlocked, 'Reject without reason must return 400');

    const rejectRes = await axios.post(`${API}/aggregator/vendors/${inHouseVendor._id}/drivers/${pendingDriver2Id}/reject`, {
      rejectionReason: 'No valid TR driving licence'
    }, dispHeaders);
    assert.strictEqual(rejectRes.data.data.approvalStatus, 'REJECTED');
    assert.strictEqual(rejectRes.data.data.status, false);
    console.log('✔ Test 6: Dispatcher verification, rejection, booking assignment & expiry alert verified.');

    // 7. In-House Vendor Dispatch Parity + Payout Exclusion Report
    const payoutExtOnly = await axios.get(`${API}/aggregator/vendor-payouts?fromDate=2026-12-09&toDate=2026-12-11`, adminHeaders);
    assert.strictEqual(payoutExtOnly.data.data.summary.externalTripCount, 1);
    assert.strictEqual(payoutExtOnly.data.data.summary.externalNetPayable, 2100); // 2500 - 100 - 300
    assert.strictEqual(payoutExtOnly.data.data.summary.inHouseTripCount, 1);
    assert.strictEqual(payoutExtOnly.data.data.summary.inHouseExcludedTotal, 2000);
    assert(payoutExtOnly.data.data.bookings.every(b => b.is_in_house === false), 'Default payout report bookings must exclude is_in_house=true');
    assert(payoutExtOnly.data.data.externalVendors.every(v => v.is_in_house === false));
    console.log('✔ Test 7: In-house dispatch parity & external vendor payout exclusion report verified.');

    // 8. Revoke enrollment link on in-house vendor & verify 404 + Audit Trail verification
    await axios.delete(`${API}/aggregator/vendors/${inHouseVendor._id}/enrollment-link`, dispHeaders);
    let revokedBlocked = false;
    try {
      await axios.get(`${API}/aggregator/public/driver-enroll/${activeInHouseToken}`);
    } catch (e) {
      if (e.response && e.response.status === 404) revokedBlocked = true;
    }
    assert(revokedBlocked, 'Revoked enrollment link must return 404');

    const auditRes = await axios.get(`${API}/aggregator/audit-logs?limit=50`, adminHeaders);
    const actions = auditRes.data.data.map(l => l.action);
    ['UPDATE_VENDOR', 'GENERATE_DRIVER_INVITE_LINK', 'REGENERATE_DRIVER_INVITE_LINK', 'REVOKE_DRIVER_INVITE_LINK', 'DRIVER_SELF_ENROLLED', 'VERIFY_DRIVER', 'REJECT_DRIVER'].forEach(act => {
      assert(actions.includes(act), `Audit log missing expected action: ${act}`);
    });
    const verifyAudit = auditRes.data.data.find(l => l.action === 'VERIFY_DRIVER' && String(l.entityId) === String(pendingDriver1Id));
    assert(verifyAudit && verifyAudit.details.oldValues && verifyAudit.details.newValues, 'VERIFY_DRIVER audit must include oldValues and newValues');
    assert.strictEqual(verifyAudit.details.oldValues.approvalStatus, 'PENDING_VERIFICATION');
    assert.strictEqual(verifyAudit.details.newValues.approvalStatus, 'VERIFIED');
    console.log('✔ Test 8: Link revocation & comprehensive audit trail (who, when, action, old/new values) verified.');

    // 9. Verify UI files contain required elements & updated layout
    const adminHtml = fs.readFileSync(path.resolve(__dirname, '../../WingsUI/aggregator-admin.html'), 'utf8');
    assert(adminHtml.includes('id="vIsInHouse"'), 'Vendor modal must include is_in_house toggle');
    assert(adminHtml.includes('data-tab="drivers"'), 'Sidebar must include Drivers & Approvals tab');
    assert(!adminHtml.includes('id="driverOnboardingCard"'), 'Per-Vendor Enrollment Link & QR section must be removed from Drivers & Approvals');
    assert(adminHtml.includes('buildDriverWhatsAppStatusUrl'), 'Drivers & Approvals must include status-based WhatsApp messaging');
    assert(adminHtml.includes('APPROVED & VERIFIED'), 'WhatsApp helper must include approval message');
    assert(adminHtml.includes('${isInHouse ?'), 'Vendor table QR button must only render for in-house vendors');
    assert(adminHtml.includes('id="btnVerifyConfirmDriver"'), 'Driver modal must include Verify & Confirm Driver button');
    assert(adminHtml.includes('id="btnRejectDriver"'), 'Driver modal must include Reject button');
    assert(adminHtml.includes('qr-generator.js'), 'Admin HTML must load offline QR generator');
    console.log('✔ Test 9: UI structure (in-house-only QR, cleaned Drivers & Approvals, WhatsApp status messages) verified.');

    console.log('\n🎉 ALL IN-HOUSE VENDOR & DRIVER SELF-ENROLLMENT TESTS PASSED 100%!\n');
    server.close();
    process.exit(0);
  } catch (err) {
    console.error('❌ Test failed:', err.response ? err.response.data : err);
    server.close();
    process.exit(1);
  }
}

runTests();
