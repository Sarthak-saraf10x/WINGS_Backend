const express = require('express');
const router = express.Router();
const mongoose = require('mongoose');
const crypto = require('crypto');

const BrokerProfile = require('../models/BrokerProfile');
const Admin = require('../models/Admin');
const Company = require('../models/Company');
const Vendor = require('../models/Vendor');
const AggregatorBooking = require('../models/AggregatorBooking');
const AggregatorPackage = require('../models/AggregatorPackage');
const AuditLog = require('../models/AuditLog');
const { protect, requireAdmin } = require('../middleware/auth');
const { logAudit, getAuditLogs } = require('../services/auditService');
const { calculateInvoiceForBooking, parseFlexibleRateString } = require('../services/invoiceService');
const upload = require('../middleware/multer');
const {
  mockBrokerProfile,
  mockUsers,
  mockCompanies,
  mockVendors,
  mockBookings,
  mockAggregatorPackages
} = require('../config/aggregatorMockStore');

const isDb = () => mongoose.connection.readyState === 1;

// Safe document lookup helpers to prevent Cast to ObjectId errors
async function findBookingDoc(id) {
  if (!id) return null;
  if (mongoose.Types.ObjectId.isValid(id)) {
    const b = await AggregatorBooking.findById(id);
    if (b) return b;
  }
  const rawId = String(id).replace('mock_bk_', '');
  return await AggregatorBooking.findOne({
    $or: [
      { bookingNo: String(id) },
      { dutySlipNo: String(id) },
      { bookingNo: rawId },
      { dutySlipNo: rawId }
    ]
  });
}

async function findCompanyDoc(id, name) {
  if (id && mongoose.Types.ObjectId.isValid(id)) {
    const c = await Company.findById(id);
    if (c) return c;
  }
  if (name) {
    const trimmed = String(name).trim();
    const c = await Company.findOne({ companyName: trimmed });
    if (c) return c;
    const escaped = trimmed.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
    const cInsensitive = await Company.findOne({ companyName: { $regex: `^${escaped}$`, $options: 'i' } });
    if (cInsensitive) return cInsensitive;
  }
  return null;
}

function findMockCompany(id, name) {
  if (id) {
    const byId = mockCompanies.find(c => String(c._id) === String(id));
    if (byId) return byId;
  }
  if (name) {
    const nameLower = String(name).trim().toLowerCase();
    const byName = mockCompanies.find(c => String(c.companyName || '').trim().toLowerCase() === nameLower);
    if (byName) return byName;
  }
  return null;
}

async function findVendorDoc(id, name) {
  if (id && mongoose.Types.ObjectId.isValid(id)) {
    const v = await Vendor.findById(id);
    if (v) return v;
  }
  if (name) {
    const v = await Vendor.findOne({ vendorName: name });
    if (v) return v;
  }
  return null;
}

// Helper: Calculate document expiry alert level
// red = expired, amber = expiring in <= 7 days, green = safe, null = no date
const getExpiryStatus = (dateStr) => {
  if (!dateStr) return null;
  const expiry = new Date(dateStr);
  if (isNaN(expiry.getTime())) return null;

  const now = new Date();
  const diffDays = Math.ceil((expiry.getTime() - now.getTime()) / (1000 * 60 * 60 * 24));

  if (diffDays < 0) {
    return { level: 'red', text: 'Expired', days: diffDays };
  } else if (diffDays <= 7) {
    return { level: 'amber', text: `Expiring in ${diffDays} day${diffDays === 1 ? '' : 's'}`, days: diffDays };
  }
  return { level: 'green', text: 'Valid', days: diffDays };
};

function generateVendorInviteToken() {
  return 'vnd_' + crypto.randomBytes(12).toString('hex');
}

function parseBooleanInput(val) {
  if (typeof val === 'boolean') return val;
  if (val === 1 || val === '1') return true;
  if (val === 0 || val === '0') return false;
  if (typeof val === 'string') {
    const s = val.trim().toLowerCase();
    if (s === 'true' || s === 'yes') return true;
    if (s === 'false' || s === 'no') return false;
  }
  return null;
}

function normalizePhoneDigits(phone) {
  return String(phone || '').replace(/\D/g, '');
}

function isValidPhone(phone) {
  const raw = String(phone || '').trim();
  const digits = normalizePhoneDigits(raw);
  if (digits.length < 10 || digits.length > 15) return false;
  if (digits.length === 10) return /^[6-9]\d{9}$/.test(digits);
  if (digits.length === 12 && digits.startsWith('91')) return /^91[6-9]\d{9}$/.test(digits);
  return true;
}

function isValidEmail(email) {
  return /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(String(email || '').trim());
}

function normalizeComparableValue(val) {
  if (val === undefined || val === null) return null;
  if (val instanceof Date) return isNaN(val.getTime()) ? null : val.toISOString().split('T')[0];
  return val;
}

function diffFields(beforeObj, afterObj, fields) {
  const oldValues = {};
  const newValues = {};
  fields.forEach((f) => {
    const prev = normalizeComparableValue(beforeObj[f]);
    const next = normalizeComparableValue(afterObj[f]);
    if (JSON.stringify(prev) !== JSON.stringify(next)) {
      oldValues[f] = prev;
      newValues[f] = next;
    }
  });
  return { oldValues, newValues };
}

function snapshotDriver(drv) {
  if (!drv) return {};
  return {
    driverName: drv.driverName || '',
    phone: drv.phone || '',
    email: drv.email || '',
    address: drv.address || '',
    hasTrLicense: drv.hasTrLicense ?? null,
    licenseNumber: drv.licenseNumber || '',
    licenseExpiryDate: drv.licenseExpiryDate || null,
    hasPoliceVerification: drv.hasPoliceVerification ?? null,
    policeVerificationStatus: drv.policeVerificationStatus || 'NOT_PROVIDED',
    policeVerificationRef: drv.policeVerificationRef || '',
    policeVerificationDate: drv.policeVerificationDate || null,
    hasAadhaarCard: drv.hasAadhaarCard ?? null,
    aadhaarNumber: drv.aadhaarNumber || '',
    hasPanCard: drv.hasPanCard ?? null,
    panNumber: drv.panNumber || '',
    badgeStatus: drv.badgeStatus || 'NOT_PROVIDED',
    approvalStatus: drv.approvalStatus || 'VERIFIED',
    verificationNotes: drv.verificationNotes || '',
    rejectionReason: drv.rejectionReason || '',
    status: Boolean(drv.status)
  };
}

function applyDriverUpdates(driver, body = {}) {
  if (body.driverName !== undefined && String(body.driverName).trim()) {
    driver.driverName = String(body.driverName).trim();
  }
  if (body.phone !== undefined && String(body.phone).trim()) {
    driver.phone = String(body.phone).trim();
  }
  if (body.email !== undefined) {
    driver.email = String(body.email || '').trim().toLowerCase();
  }
  if (body.address !== undefined) {
    driver.address = String(body.address || '').trim();
  }
  if (body.hasTrLicense !== undefined) {
    const parsed = parseBooleanInput(body.hasTrLicense);
    if (parsed !== null) driver.hasTrLicense = parsed;
  }
  if (body.licenseNumber !== undefined) {
    driver.licenseNumber = String(body.licenseNumber || '').trim().toUpperCase();
  }
  if (body.licenseExpiryDate !== undefined) {
    driver.licenseExpiryDate = body.licenseExpiryDate ? new Date(body.licenseExpiryDate) : null;
  }
  if (body.hasPoliceVerification !== undefined) {
    const parsed = parseBooleanInput(body.hasPoliceVerification);
    if (parsed !== null) driver.hasPoliceVerification = parsed;
  }
  if (body.policeVerificationStatus !== undefined) {
    const pvStatus = String(body.policeVerificationStatus || '').toUpperCase();
    if (['COMPLETED', 'IN_PROCESS', 'PENDING', 'NOT_PROVIDED'].includes(pvStatus)) {
      driver.policeVerificationStatus = pvStatus;
      if (pvStatus === 'COMPLETED') driver.badgeStatus = 'VERIFIED';
      else if (pvStatus === 'IN_PROCESS' || pvStatus === 'PENDING') driver.badgeStatus = 'PENDING';
      else driver.badgeStatus = 'NOT_PROVIDED';
    }
  }
  if (body.badgeStatus !== undefined && body.policeVerificationStatus === undefined) {
    const bs = String(body.badgeStatus || '').toUpperCase();
    if (['VERIFIED', 'PENDING', 'NOT_PROVIDED'].includes(bs)) {
      driver.badgeStatus = bs;
      if (bs === 'VERIFIED') driver.policeVerificationStatus = 'COMPLETED';
      else if (bs === 'PENDING' && driver.policeVerificationStatus === 'NOT_PROVIDED') {
        driver.policeVerificationStatus = 'PENDING';
      }
    }
  }
  if (body.policeVerificationRef !== undefined) {
    driver.policeVerificationRef = String(body.policeVerificationRef || '').trim();
  }
  if (body.policeVerificationDate !== undefined) {
    driver.policeVerificationDate = body.policeVerificationDate ? new Date(body.policeVerificationDate) : null;
  }
  if (body.hasAadhaarCard !== undefined) {
    const parsed = parseBooleanInput(body.hasAadhaarCard);
    if (parsed !== null) driver.hasAadhaarCard = parsed;
  }
  if (body.aadhaarNumber !== undefined) {
    driver.aadhaarNumber = String(body.aadhaarNumber || '').trim();
  }
  if (body.hasPanCard !== undefined) {
    const parsed = parseBooleanInput(body.hasPanCard);
    if (parsed !== null) driver.hasPanCard = parsed;
  }
  if (body.panNumber !== undefined) {
    driver.panNumber = String(body.panNumber || '').trim().toUpperCase();
  }
  if (body.verificationNotes !== undefined) {
    driver.verificationNotes = String(body.verificationNotes || '').trim();
  }
  if (body.status !== undefined) {
    driver.status = Boolean(body.status);
  }
}

async function findVendorByInviteToken(token) {
  const cleanToken = String(token || '').trim();
  if (!cleanToken) return null;
  if (!isDb()) {
    return mockVendors.find(v => v.inviteToken === cleanToken && Boolean(v.is_in_house) === true && !v.inviteTokenRevoked && v.status !== false) || null;
  }
  return await Vendor.findOne({
    inviteToken: cleanToken,
    is_in_house: true,
    inviteTokenRevoked: { $ne: true },
    status: { $ne: false }
  });
}

async function validateDriverAssignable(booking) {
  if (!booking || !booking.driverName) return null;
  const drvNameLower = String(booking.driverName || '').trim().toLowerCase();
  const drvPhoneDigits = normalizePhoneDigits(booking.driverPhone || '');
  if (!drvNameLower && !drvPhoneDigits) return null;

  let vendor = null;
  if (booking.vendorId || booking.vendorName) {
    if (!isDb()) {
      vendor = mockVendors.find(v => String(v._id) === String(booking.vendorId) || v.vendorName === booking.vendorName);
    } else {
      vendor = await findVendorDoc(booking.vendorId, booking.vendorName);
    }
  }
  if (!vendor || !Array.isArray(vendor.drivers)) return null;

  const matchedDriver = vendor.drivers.find(d => {
    const nameMatch = drvNameLower && String(d.driverName || '').trim().toLowerCase() === drvNameLower;
    const dDigits = normalizePhoneDigits(d.phone || '');
    const phoneMatch = drvPhoneDigits && dDigits && dDigits.slice(-10) === drvPhoneDigits.slice(-10);
    return nameMatch || phoneMatch;
  });

  if (!matchedDriver) return null;
  const approvalStatus = matchedDriver.approvalStatus || 'VERIFIED';
  if (approvalStatus === 'PENDING_VERIFICATION') {
    return `Driver "${matchedDriver.driverName}" is currently Pending Verification and cannot be assigned to a booking until confirmed by operations staff.`;
  }
  if (approvalStatus === 'REJECTED') {
    return `Driver "${matchedDriver.driverName}" was Rejected and cannot be assigned to a booking.`;
  }
  if (matchedDriver.status === false) {
    return `Driver "${matchedDriver.driverName}" is currently inactive and cannot be assigned to a booking.`;
  }
  return null;
}

// Auto-derive booking status from field completeness and progress
function computeBookingStatus(b) {
  // 1. Manual Cancellation:
  if (b.status === 'STATUS_CANCEL' || b.cancelled) {
    if (b.cancelReason && b.cancelReason.trim().length > 0) {
      return 'STATUS_CANCEL';
    }
  }

  // 2. Duty Closed:
  if (b.dutyClosed || b.dutySlipUploaded || b.status === 'DR_DUTY_CLOSE') {
    return 'DR_DUTY_CLOSE';
  }

  // 3. Duty Started:
  if (b.dutyStarted || b.status === 'DR_DUTY_START') {
    return 'DR_DUTY_START';
  }

  // 4. Driver Duty Accepted:
  const hasPlotting = Boolean(
    (b.vendorName || b.vendorId) &&
    b.vehicleNumber && b.vehicleNumber.trim().length > 0 &&
    b.driverName && b.driverName.trim().length > 0
  );

  if (hasPlotting && (b.driverAccepted === true || String(b.driverAccepted).toUpperCase() === 'YES')) {
    return 'DR_DUTY_ACCPT';
  }

  // 5. Missing Timing (Auto-detected):
  const hasTiming = Boolean(
    (b.reqTime && String(b.reqTime).trim().length > 0 && String(b.reqTime).trim() !== ':') ||
    (b.repHours && String(b.repHours).trim().length > 0)
  );
  if (!hasTiming) {
    return 'NO_TIMING';
  }

  // 6. Incomplete Core / Unconfirmed Details (STATUS_NO):
  const hasCore = Boolean(
    (b.clientName || b.clientId) &&
    b.travelDate &&
    b.guestName && b.guestName.trim().length > 0 &&
    b.vehicleType && b.vehicleType.trim().length > 0 &&
    b.packageType && b.packageType.trim().length > 0
  );

  if (!hasCore || !hasPlotting) {
    return 'STATUS_NO';
  }

  // 7. Complete & Ready (STATUS_YES):
  return 'STATUS_YES';
}

// =========================================================================
// 1. MY COMPANY / BROKER PROFILE SETTINGS
// =========================================================================

router.get('/profile', protect, async (req, res) => {
  try {
    if (!isDb()) {
      return res.json({ success: true, data: mockBrokerProfile });
    }
    let profile = await BrokerProfile.findOne();
    if (!profile) {
      profile = await BrokerProfile.create({});
      await logAudit({
        req,
        action: 'INIT_BROKER_PROFILE',
        entityType: 'BROKER_PROFILE',
        entityId: profile._id,
        entityName: profile.companyLegalName,
        details: { note: 'Initial default broker profile generated' }
      });
    }
    res.json({ success: true, data: profile });
  } catch (err) {
    console.error('Error fetching broker profile:', err);
    res.status(500).json({ success: false, message: err.message });
  }
});

router.put('/profile', protect, requireAdmin, async (req, res) => {
  try {
    const {
      companyLegalName,
      address,
      city,
      state,
      stateCode,
      phone,
      email,
      gstin,
      pan,
      tan,
      sacCode,
      bankName,
      accountName,
      accountNumber,
      ifscCode,
      branchName,
      jurisdictionCity,
      invoicePrefix,
      invoiceNextSequence,
      dutySlipPrefix,
      dutySlipNextSequence
    } = req.body;

    if (!companyLegalName || !address || !city || !state || !stateCode || !phone || !email || !gstin || !pan || !bankName || !accountName || !accountNumber || !ifscCode) {
      return res.status(400).json({ success: false, message: 'Please provide all required broker profile fields' });
    }

    const cleanGstin = gstin.trim().toUpperCase();
    if (cleanGstin.length !== 15) {
      return res.status(400).json({ success: false, message: 'GSTIN must be exactly 15 alphanumeric characters' });
    }

    const cleanPan = pan.trim().toUpperCase();
    if (cleanPan.length !== 10) {
      return res.status(400).json({ success: false, message: 'PAN must be exactly 10 alphanumeric characters' });
    }

    const profileData = {
      companyLegalName: companyLegalName.trim(),
      address: address.trim(),
      city: city.trim(),
      state: state.trim(),
      stateCode: stateCode.trim().toUpperCase(),
      phone: phone.trim(),
      email: email.trim().toLowerCase(),
      gstin: cleanGstin,
      pan: cleanPan,
      tan: (tan || '').trim().toUpperCase(),
      sacCode: (sacCode || '996601').trim(),
      bankName: bankName.trim(),
      accountName: accountName.trim(),
      accountNumber: accountNumber.trim(),
      ifscCode: ifscCode.trim().toUpperCase(),
      branchName: (branchName || '').trim(),
      jurisdictionCity: (jurisdictionCity || 'Pune').trim(),
      invoicePrefix: (invoicePrefix || 'INV-').trim(),
      invoiceNextSequence: Number(invoiceNextSequence) || 1,
      dutySlipPrefix: (dutySlipPrefix || 'DS-').trim(),
      dutySlipNextSequence: Number(dutySlipNextSequence) || 1,
      updatedBy: req.admin.username || 'admin',
      updatedAt: new Date()
    };

    if (!isDb()) {
      Object.assign(mockBrokerProfile, profileData);
      await logAudit({
        req,
        action: 'UPDATE_BROKER_PROFILE',
        entityType: 'BROKER_PROFILE',
        entityId: mockBrokerProfile._id,
        entityName: mockBrokerProfile.companyLegalName,
        details: profileData
      });
      return res.json({ success: true, message: 'Broker profile updated successfully', data: mockBrokerProfile });
    }

    let profile = await BrokerProfile.findOne();
    const isNew = !profile;
    if (!profile) profile = new BrokerProfile();

    Object.assign(profile, profileData);
    await profile.save();

    await logAudit({
      req,
      action: isNew ? 'CREATE_BROKER_PROFILE' : 'UPDATE_BROKER_PROFILE',
      entityType: 'BROKER_PROFILE',
      entityId: profile._id,
      entityName: profile.companyLegalName,
      details: profileData
    });

    res.json({ success: true, message: 'Broker profile updated successfully', data: profile });
  } catch (err) {
    console.error('Error updating broker profile:', err);
    res.status(500).json({ success: false, message: err.message });
  }
});

// =========================================================================
// 2. USER MANAGEMENT (DISPATCHER & ADMIN ACCOUNTS)
// =========================================================================

router.get('/users', protect, requireAdmin, async (req, res) => {
  try {
    if (!isDb()) {
      return res.json({ success: true, count: mockUsers.length, data: mockUsers });
    }
    const users = await Admin.find().select('-password').sort({ createdAt: -1 });
    res.json({ success: true, count: users.length, data: users });
  } catch (err) {
    console.error('Error fetching users:', err);
    res.status(500).json({ success: false, message: err.message });
  }
});

router.post('/users', protect, requireAdmin, async (req, res) => {
  try {
    const { fullName, username, email, phoneNumber, password, role, status } = req.body;

    if (!fullName || !username || !phoneNumber || !password) {
      return res.status(400).json({
        success: false,
        message: 'Full Name, Username / Email, Phone Number, and Password are required'
      });
    }

    if (password.length < 6) {
      return res.status(400).json({ success: false, message: 'Password must be at least 6 characters' });
    }

    const cleanUsername = username.trim().toLowerCase();
    const cleanEmail = email ? email.trim().toLowerCase() : cleanUsername;
    const formattedRole = (role || 'DISPATCHER').toUpperCase() === 'ADMIN' ? 'ADMIN' : 'DISPATCHER';

    if (!isDb()) {
      const existing = mockUsers.find(u => u.username === cleanUsername || u.email === cleanEmail);
      if (existing) {
        return res.status(400).json({ success: false, message: 'Username or Email is already registered' });
      }
      const newUser = {
        _id: 'mock_u_' + Date.now(),
        fullName: fullName.trim(),
        username: cleanUsername,
        email: cleanEmail,
        phoneNumber: phoneNumber.trim(),
        password: password,
        role: formattedRole,
        status: status !== undefined ? Boolean(status) : true,
        createdBy: req.admin.username || 'admin',
        createdAt: new Date(),
        updatedAt: new Date()
      };
      mockUsers.unshift(newUser);

      await logAudit({
        req,
        action: 'CREATE_USER',
        entityType: 'USER',
        entityId: newUser._id,
        entityName: `${newUser.fullName} (${newUser.username})`,
        details: { role: newUser.role, phone: newUser.phoneNumber, status: newUser.status }
      });

      return res.status(201).json({ success: true, message: `${formattedRole} account created successfully`, data: newUser });
    }

    const existing = await Admin.findOne({
      $or: [{ username: cleanUsername }, { email: cleanEmail }]
    });

    if (existing) {
      return res.status(400).json({ success: false, message: 'Username or Email is already registered' });
    }

    const newUser = new Admin({
      fullName: fullName.trim(),
      username: cleanUsername,
      email: cleanEmail,
      phoneNumber: phoneNumber.trim(),
      password,
      role: formattedRole,
      status: status !== undefined ? Boolean(status) : true,
      createdBy: req.admin.username || 'admin'
    });

    await newUser.save();

    await logAudit({
      req,
      action: 'CREATE_USER',
      entityType: 'USER',
      entityId: newUser._id,
      entityName: `${newUser.fullName} (${newUser.username})`,
      details: { role: newUser.role, phoneNumber: newUser.phoneNumber, status: newUser.status }
    });

    const sanitized = newUser.toObject();
    delete sanitized.password;

    res.status(201).json({
      success: true,
      message: `${formattedRole} account created successfully`,
      data: sanitized
    });
  } catch (err) {
    console.error('Error creating user:', err);
    res.status(500).json({ success: false, message: err.message });
  }
});

router.put('/users/:id', protect, requireAdmin, async (req, res) => {
  try {
    const { fullName, phoneNumber, role, status, email, password } = req.body;

    if (!isDb()) {
      const user = mockUsers.find(u => String(u._id) === String(req.params.id));
      if (!user) return res.status(404).json({ success: false, message: 'User not found' });
      if (fullName) user.fullName = fullName.trim();
      if (phoneNumber) user.phoneNumber = phoneNumber.trim();
      if (email) user.email = email.trim().toLowerCase();
      if (role) user.role = role.toUpperCase() === 'ADMIN' ? 'ADMIN' : 'DISPATCHER';
      if (status !== undefined) user.status = Boolean(status);
      user.updatedAt = new Date();

      await logAudit({
        req,
        action: 'UPDATE_USER',
        entityType: 'USER',
        entityId: user._id,
        entityName: `${user.fullName} (${user.username})`,
        details: { role: user.role, status: user.status }
      });

      return res.json({ success: true, message: 'User updated successfully', data: user });
    }

    const user = await Admin.findById(req.params.id);
    if (!user) return res.status(404).json({ success: false, message: 'User not found' });

    if (fullName) user.fullName = fullName.trim();
    if (phoneNumber) user.phoneNumber = phoneNumber.trim();
    if (email) user.email = email.trim().toLowerCase();
    if (role) user.role = role.toUpperCase() === 'ADMIN' ? 'ADMIN' : 'DISPATCHER';
    if (status !== undefined) user.status = Boolean(status);
    if (password && password.trim().length >= 6) user.password = password.trim();

    await user.save();

    await logAudit({
      req,
      action: 'UPDATE_USER',
      entityType: 'USER',
      entityId: user._id,
      entityName: `${user.fullName} (${user.username})`,
      details: { role: user.role, status: user.status, phone: user.phoneNumber }
    });

    const sanitized = user.toObject();
    delete sanitized.password;
    res.json({ success: true, message: 'User updated successfully', data: sanitized });
  } catch (err) {
    console.error('Error updating user:', err);
    res.status(500).json({ success: false, message: err.message });
  }
});

router.patch('/users/:id/status', protect, requireAdmin, async (req, res) => {
  try {
    if (!isDb()) {
      const user = mockUsers.find(u => String(u._id) === String(req.params.id));
      if (!user) return res.status(404).json({ success: false, message: 'User not found' });
      user.status = req.body.status !== undefined ? Boolean(req.body.status) : !user.status;
      user.updatedAt = new Date();

      await logAudit({
        req,
        action: user.status ? 'ACTIVATE_USER' : 'DEACTIVATE_USER',
        entityType: 'USER',
        entityId: user._id,
        entityName: `${user.fullName} (${user.username})`,
        details: { status: user.status }
      });

      return res.json({ success: true, message: `User ${user.status ? 'activated' : 'deactivated'} successfully`, data: { id: user._id, status: user.status } });
    }

    const user = await Admin.findById(req.params.id);
    if (!user) return res.status(404).json({ success: false, message: 'User not found' });

    user.status = req.body.status !== undefined ? Boolean(req.body.status) : !user.status;
    await user.save();

    await logAudit({
      req,
      action: user.status ? 'ACTIVATE_USER' : 'DEACTIVATE_USER',
      entityType: 'USER',
      entityId: user._id,
      entityName: `${user.fullName} (${user.username})`,
      details: { status: user.status }
    });

    res.json({ success: true, message: `User ${user.status ? 'activated' : 'deactivated'} successfully`, data: { id: user._id, status: user.status } });
  } catch (err) {
    console.error('Error toggling user status:', err);
    res.status(500).json({ success: false, message: err.message });
  }
});

router.post('/users/:id/reset-password', protect, requireAdmin, async (req, res) => {
  try {
    const { newPassword } = req.body;
    if (!newPassword || newPassword.length < 6) {
      return res.status(400).json({ success: false, message: 'New password must be at least 6 characters' });
    }

    if (!isDb()) {
      const user = mockUsers.find(u => String(u._id) === String(req.params.id));
      if (!user) return res.status(404).json({ success: false, message: 'User not found' });
      user.password = newPassword;
      user.updatedAt = new Date();
      await logAudit({
        req,
        action: 'RESET_PASSWORD',
        entityType: 'USER',
        entityId: user._id,
        entityName: `${user.fullName} (${user.username})`,
        details: { resetBy: req.admin.username }
      });
      return res.json({ success: true, message: `Password reset successfully for ${user.username}` });
    }

    const user = await Admin.findById(req.params.id);
    if (!user) return res.status(404).json({ success: false, message: 'User not found' });

    user.password = newPassword;
    await user.save();

    await logAudit({
      req,
      action: 'RESET_PASSWORD',
      entityType: 'USER',
      entityId: user._id,
      entityName: `${user.fullName} (${user.username})`,
      details: { resetBy: req.admin.username }
    });

    res.json({ success: true, message: `Password reset successfully for ${user.username}` });
  } catch (err) {
    console.error('Error resetting password:', err);
    res.status(500).json({ success: false, message: err.message });
  }
});

// =========================================================================
// 3. CLIENT COMPANIES & RATE CARDS
// =========================================================================

router.get('/companies', protect, async (req, res) => {
  try {
    const { search, status } = req.query;

    if (!isDb()) {
      let filtered = [...mockCompanies];
      if (status !== undefined && status !== '') {
        const boolStatus = status === 'true';
        filtered = filtered.filter(c => c.status === boolStatus);
      }
      if (search) {
        const s = search.toLowerCase();
        filtered = filtered.filter(c =>
          c.companyName.toLowerCase().includes(s) ||
          c.gstin.toLowerCase().includes(s) ||
          c.state.toLowerCase().includes(s)
        );
      }
      return res.json({ success: true, count: filtered.length, data: filtered });
    }

    let query = {};
    if (status !== undefined && status !== '') query.status = status === 'true';
    if (search) {
      query.$or = [
        { companyName: { $regex: search, $options: 'i' } },
        { gstin: { $regex: search, $options: 'i' } },
        { state: { $regex: search, $options: 'i' } },
        { contactPersonName: { $regex: search, $options: 'i' } }
      ];
    }

    const companies = await Company.find(query).sort({ createdAt: -1 });
    res.json({ success: true, count: companies.length, data: companies });
  } catch (err) {
    console.error('Error fetching companies:', err);
    res.status(500).json({ success: false, message: err.message });
  }
});

router.get('/companies/:id', protect, async (req, res) => {
  try {
    if (!isDb()) {
      const comp = mockCompanies.find(c => String(c._id) === String(req.params.id));
      if (!comp) return res.status(404).json({ success: false, message: 'Company not found' });
      return res.json({ success: true, data: comp });
    }

    const company = await Company.findById(req.params.id);
    if (!company) return res.status(404).json({ success: false, message: 'Company not found' });
    res.json({ success: true, data: company });
  } catch (err) {
    console.error('Error fetching company:', err);
    res.status(500).json({ success: false, message: err.message });
  }
});

router.post('/companies', protect, requireAdmin, async (req, res) => {
  try {
    const {
      companyName,
      billingAddress,
      state,
      stateCode,
      gstin,
      creditPeriodDays,
      gstRate,
      billingCalculationMode,
      extraHourRoundingRule,
      fuelSurchargeRule,
      tollParkingTaxable,
      contactPersonName,
      contactPersonPhone,
      contactPersonEmail,
      status,
      rateCards
    } = req.body;

    if (!companyName || !billingAddress || !state || !stateCode || !gstin) {
      return res.status(400).json({
        success: false,
        message: 'Company Name, Billing Address, State, State Code, and GSTIN are required'
      });
    }

    const cleanGstin = gstin.trim().toUpperCase();
    if (cleanGstin.length !== 15) {
      return res.status(400).json({ success: false, message: 'GSTIN must be exactly 15 alphanumeric characters' });
    }

    const companyData = {
      companyName: companyName.trim(),
      billingAddress: billingAddress.trim(),
      state: state.trim(),
      stateCode: stateCode.trim().toUpperCase(),
      gstin: cleanGstin,
      creditPeriodDays: Number(creditPeriodDays) || 30,
      gstRate: gstRate !== undefined ? Number(gstRate) : 18.0,
      billingCalculationMode: billingCalculationMode || 'GARAGE_TO_GARAGE',
      extraHourRoundingRule: extraHourRoundingRule || 'ROUND_60_MIN',
      fuelSurchargeRule: fuelSurchargeRule || { ruleType: 'NONE', value: 0 },
      tollParkingTaxable: Boolean(tollParkingTaxable),
      contactPersonName: (contactPersonName || '').trim(),
      contactPersonPhone: (contactPersonPhone || '').trim(),
      contactPersonEmail: (contactPersonEmail || '').trim().toLowerCase(),
      status: status !== undefined ? Boolean(status) : true,
      rateCards: Array.isArray(rateCards) ? rateCards : [],
      createdBy: req.admin.username || 'admin',
      createdAt: new Date(),
      updatedAt: new Date()
    };

    if (!isDb()) {
      delete companyData._id;
      const newComp = { ...companyData, _id: 'mock_comp_' + Date.now() };
      mockCompanies.unshift(newComp);

      await logAudit({
        req,
        action: 'CREATE_COMPANY',
        entityType: 'COMPANY',
        entityId: newComp._id,
        entityName: newComp.companyName,
        details: { gstin: newComp.gstin, stateCode: newComp.stateCode, creditPeriodDays: newComp.creditPeriodDays }
      });

      return res.status(201).json({ success: true, message: 'Client company created successfully', data: newComp });
    }

    const newCompany = new Company(companyData);
    await newCompany.save();

    await logAudit({
      req,
      action: 'CREATE_COMPANY',
      entityType: 'COMPANY',
      entityId: newCompany._id,
      entityName: newCompany.companyName,
      details: {
        gstin: newCompany.gstin,
        stateCode: newCompany.stateCode,
        creditPeriodDays: newCompany.creditPeriodDays,
        rateCardsCount: newCompany.rateCards.length
      }
    });

    res.status(201).json({ success: true, message: 'Client company created successfully', data: newCompany });
  } catch (err) {
    console.error('Error creating company:', err);
    res.status(500).json({ success: false, message: err.message });
  }
});

router.put('/companies/:id', protect, requireAdmin, async (req, res) => {
  try {
    const {
      companyName,
      billingAddress,
      state,
      stateCode,
      gstin,
      creditPeriodDays,
      gstRate,
      billingCalculationMode,
      extraHourRoundingRule,
      fuelSurchargeRule,
      tollParkingTaxable,
      contactPersonName,
      contactPersonPhone,
      contactPersonEmail,
      status
    } = req.body;

    if (!isDb()) {
      const comp = mockCompanies.find(c => String(c._id) === String(req.params.id));
      if (!comp) return res.status(404).json({ success: false, message: 'Company not found' });

      if (companyName) comp.companyName = companyName.trim();
      if (billingAddress) comp.billingAddress = billingAddress.trim();
      if (state) comp.state = state.trim();
      if (stateCode) comp.stateCode = stateCode.trim().toUpperCase();
      if (gstin) comp.gstin = gstin.trim().toUpperCase();
      if (creditPeriodDays !== undefined) comp.creditPeriodDays = Number(creditPeriodDays);
      if (gstRate !== undefined) comp.gstRate = Number(gstRate);
      if (billingCalculationMode) comp.billingCalculationMode = billingCalculationMode;
      if (extraHourRoundingRule) comp.extraHourRoundingRule = extraHourRoundingRule;
      if (fuelSurchargeRule) comp.fuelSurchargeRule = fuelSurchargeRule;
      if (tollParkingTaxable !== undefined) comp.tollParkingTaxable = Boolean(tollParkingTaxable);
      if (contactPersonName !== undefined) comp.contactPersonName = contactPersonName.trim();
      if (contactPersonPhone !== undefined) comp.contactPersonPhone = contactPersonPhone.trim();
      if (contactPersonEmail !== undefined) comp.contactPersonEmail = contactPersonEmail.trim().toLowerCase();
      if (status !== undefined) comp.status = Boolean(status);
      comp.updatedAt = new Date();

      await logAudit({
        req,
        action: 'UPDATE_COMPANY',
        entityType: 'COMPANY',
        entityId: comp._id,
        entityName: comp.companyName,
        details: { gstin: comp.gstin, stateCode: comp.stateCode, status: comp.status }
      });

      return res.json({ success: true, message: 'Company updated successfully', data: comp });
    }

    const company = await Company.findById(req.params.id);
    if (!company) return res.status(404).json({ success: false, message: 'Company not found' });

    if (companyName) company.companyName = companyName.trim();
    if (billingAddress) company.billingAddress = billingAddress.trim();
    if (state) company.state = state.trim();
    if (stateCode) company.stateCode = stateCode.trim().toUpperCase();
    if (gstin) company.gstin = gstin.trim().toUpperCase();
    if (creditPeriodDays !== undefined) company.creditPeriodDays = Number(creditPeriodDays);
    if (gstRate !== undefined) company.gstRate = Number(gstRate);
    if (billingCalculationMode) company.billingCalculationMode = billingCalculationMode;
    if (extraHourRoundingRule) company.extraHourRoundingRule = extraHourRoundingRule;
    if (fuelSurchargeRule) company.fuelSurchargeRule = fuelSurchargeRule;
    if (tollParkingTaxable !== undefined) company.tollParkingTaxable = Boolean(tollParkingTaxable);
    if (contactPersonName !== undefined) company.contactPersonName = contactPersonName.trim();
    if (contactPersonPhone !== undefined) company.contactPersonPhone = contactPersonPhone.trim();
    if (contactPersonEmail !== undefined) company.contactPersonEmail = contactPersonEmail.trim().toLowerCase();
    if (status !== undefined) company.status = Boolean(status);

    await company.save();

    await logAudit({
      req,
      action: 'UPDATE_COMPANY',
      entityType: 'COMPANY',
      entityId: company._id,
      entityName: company.companyName,
      details: { gstin: company.gstin, stateCode: company.stateCode, status: company.status }
    });

    res.json({ success: true, message: 'Company updated successfully', data: company });
  } catch (err) {
    console.error('Error updating company:', err);
    res.status(500).json({ success: false, message: err.message });
  }
});

router.patch('/companies/:id/status', protect, requireAdmin, async (req, res) => {
  try {
    if (!isDb()) {
      const comp = mockCompanies.find(c => String(c._id) === String(req.params.id));
      if (!comp) return res.status(404).json({ success: false, message: 'Company not found' });
      comp.status = req.body.status !== undefined ? Boolean(req.body.status) : !comp.status;
      comp.updatedAt = new Date();

      await logAudit({
        req,
        action: comp.status ? 'ACTIVATE_COMPANY' : 'DEACTIVATE_COMPANY',
        entityType: 'COMPANY',
        entityId: comp._id,
        entityName: comp.companyName,
        details: { status: comp.status }
      });

      return res.json({ success: true, message: `Company ${comp.status ? 'activated' : 'deactivated'} successfully`, data: { id: comp._id, status: comp.status } });
    }

    const company = await Company.findById(req.params.id);
    if (!company) return res.status(404).json({ success: false, message: 'Company not found' });

    company.status = req.body.status !== undefined ? Boolean(req.body.status) : !company.status;
    await company.save();

    await logAudit({
      req,
      action: company.status ? 'ACTIVATE_COMPANY' : 'DEACTIVATE_COMPANY',
      entityType: 'COMPANY',
      entityId: company._id,
      entityName: company.companyName,
      details: { status: company.status }
    });

    res.json({ success: true, message: `Company ${company.status ? 'activated' : 'deactivated'} successfully`, data: { id: company._id, status: company.status } });
  } catch (err) {
    console.error('Error toggling company status:', err);
    res.status(500).json({ success: false, message: err.message });
  }
});

router.delete('/companies/:id', protect, requireAdmin, async (req, res) => {
  try {
    if (!isDb()) {
      const idx = mockCompanies.findIndex(c => String(c._id) === String(req.params.id));
      if (idx === -1) return res.status(404).json({ success: false, message: 'Company not found' });
      const name = mockCompanies[idx].companyName;
      mockCompanies.splice(idx, 1);

      await logAudit({
        req,
        action: 'DELETE_COMPANY',
        entityType: 'COMPANY',
        entityId: req.params.id,
        entityName: name,
        details: { deletedCompany: name }
      });

      return res.json({ success: true, message: 'Company deleted successfully' });
    }

    const company = await Company.findById(req.params.id);
    if (!company) return res.status(404).json({ success: false, message: 'Company not found' });

    await Company.findByIdAndDelete(req.params.id);

    await logAudit({
      req,
      action: 'DELETE_COMPANY',
      entityType: 'COMPANY',
      entityId: req.params.id,
      entityName: company.companyName,
      details: { deletedCompany: company.companyName }
    });

    res.json({ success: true, message: 'Company deleted successfully' });
  } catch (err) {
    console.error('Error deleting company:', err);
    res.status(500).json({ success: false, message: err.message });
  }
});

// --- Rate Card Sub-routes ---

router.post('/companies/:id/rate-cards', protect, requireAdmin, async (req, res) => {
  try {
    const {
      vehicleCategory,
      packageName,
      baseHours,
      baseKms,
      basePackageRate,
      extraKmRate,
      extraHourRate,
      driverDayAllowance,
      nightLateAllowance
    } = req.body;

    if (!vehicleCategory || !packageName || baseHours === undefined || baseKms === undefined || basePackageRate === undefined || extraKmRate === undefined || extraHourRate === undefined) {
      return res.status(400).json({
        success: false,
        message: 'Vehicle Category, Package Name, Base Hours, Base KMs, Base Rate, Extra KM Rate, and Extra Hour Rate are required'
      });
    }

    const rateCard = {
      vehicleCategory: vehicleCategory.trim(),
      packageName: packageName.trim(),
      baseHours: Number(baseHours),
      baseKms: Number(baseKms),
      basePackageRate: Number(basePackageRate),
      extraKmRate: Number(extraKmRate),
      extraHourRate: Number(extraHourRate),
      driverDayAllowance: Number(driverDayAllowance) || 0,
      nightLateAllowance: Number(nightLateAllowance) || 0
    };

    if (!isDb()) {
      const comp = mockCompanies.find(c => String(c._id) === String(req.params.id));
      if (!comp) return res.status(404).json({ success: false, message: 'Company not found' });
      delete rateCard._id;
      const newCard = { ...rateCard, _id: 'mock_rc_' + Date.now() };
      comp.rateCards.push(newCard);

      await logAudit({
        req,
        action: 'ADD_RATE_CARD',
        entityType: 'RATE_CARD',
        entityId: newCard._id,
        entityName: `${comp.companyName} - ${rateCard.vehicleCategory} (${rateCard.packageName})`,
        details: { companyId: comp._id, ...rateCard }
      });

      return res.status(201).json({ success: true, message: 'Rate card added successfully', data: newCard });
    }

    const company = await Company.findById(req.params.id);
    if (!company) return res.status(404).json({ success: false, message: 'Company not found' });

    company.rateCards.push(rateCard);
    await company.save();

    const createdCard = company.rateCards[company.rateCards.length - 1];

    await logAudit({
      req,
      action: 'ADD_RATE_CARD',
      entityType: 'RATE_CARD',
      entityId: createdCard._id,
      entityName: `${company.companyName} - ${rateCard.vehicleCategory} (${rateCard.packageName})`,
      details: { companyId: company._id, ...rateCard }
    });

    res.status(201).json({ success: true, message: 'Rate card added successfully', data: createdCard });
  } catch (err) {
    console.error('Error adding rate card:', err);
    res.status(500).json({ success: false, message: err.message });
  }
});

router.put('/companies/:id/rate-cards/:rateCardId', protect, requireAdmin, async (req, res) => {
  try {
    const {
      vehicleCategory,
      packageName,
      baseHours,
      baseKms,
      basePackageRate,
      extraKmRate,
      extraHourRate,
      driverDayAllowance,
      nightLateAllowance
    } = req.body;

    if (!isDb()) {
      const comp = mockCompanies.find(c => String(c._id) === String(req.params.id));
      if (!comp) return res.status(404).json({ success: false, message: 'Company not found' });
      const card = comp.rateCards.find(rc => String(rc._id) === String(req.params.rateCardId));
      if (!card) return res.status(404).json({ success: false, message: 'Rate card not found' });

      if (vehicleCategory) card.vehicleCategory = vehicleCategory.trim();
      if (packageName) card.packageName = packageName.trim();
      if (baseHours !== undefined) card.baseHours = Number(baseHours);
      if (baseKms !== undefined) card.baseKms = Number(baseKms);
      if (basePackageRate !== undefined) card.basePackageRate = Number(basePackageRate);
      if (extraKmRate !== undefined) card.extraKmRate = Number(extraKmRate);
      if (extraHourRate !== undefined) card.extraHourRate = Number(extraHourRate);
      if (driverDayAllowance !== undefined) card.driverDayAllowance = Number(driverDayAllowance);
      if (nightLateAllowance !== undefined) card.nightLateAllowance = Number(nightLateAllowance);

      await logAudit({
        req,
        action: 'UPDATE_RATE_CARD',
        entityType: 'RATE_CARD',
        entityId: card._id,
        entityName: `${comp.companyName} - ${card.vehicleCategory} (${card.packageName})`,
        details: { companyId: comp._id, ...card }
      });

      return res.json({ success: true, message: 'Rate card updated successfully', data: card });
    }

    const company = await Company.findById(req.params.id);
    if (!company) return res.status(404).json({ success: false, message: 'Company not found' });

    const card = company.rateCards.id(req.params.rateCardId);
    if (!card) return res.status(404).json({ success: false, message: 'Rate card not found' });

    if (vehicleCategory) card.vehicleCategory = vehicleCategory.trim();
    if (packageName) card.packageName = packageName.trim();
    if (baseHours !== undefined) card.baseHours = Number(baseHours);
    if (baseKms !== undefined) card.baseKms = Number(baseKms);
    if (basePackageRate !== undefined) card.basePackageRate = Number(basePackageRate);
    if (extraKmRate !== undefined) card.extraKmRate = Number(extraKmRate);
    if (extraHourRate !== undefined) card.extraHourRate = Number(extraHourRate);
    if (driverDayAllowance !== undefined) card.driverDayAllowance = Number(driverDayAllowance);
    if (nightLateAllowance !== undefined) card.nightLateAllowance = Number(nightLateAllowance);

    await company.save();

    await logAudit({
      req,
      action: 'UPDATE_RATE_CARD',
      entityType: 'RATE_CARD',
      entityId: card._id,
      entityName: `${company.companyName} - ${card.vehicleCategory} (${card.packageName})`,
      details: { companyId: company._id, ...card.toObject() }
    });

    res.json({ success: true, message: 'Rate card updated successfully', data: card });
  } catch (err) {
    console.error('Error updating rate card:', err);
    res.status(500).json({ success: false, message: err.message });
  }
});

router.delete('/companies/:id/rate-cards/:rateCardId', protect, requireAdmin, async (req, res) => {
  try {
    if (!isDb()) {
      const comp = mockCompanies.find(c => String(c._id) === String(req.params.id));
      if (!comp) return res.status(404).json({ success: false, message: 'Company not found' });
      const idx = comp.rateCards.findIndex(rc => String(rc._id) === String(req.params.rateCardId));
      if (idx === -1) return res.status(404).json({ success: false, message: 'Rate card not found' });
      const card = comp.rateCards[idx];
      comp.rateCards.splice(idx, 1);

      await logAudit({
        req,
        action: 'DELETE_RATE_CARD',
        entityType: 'RATE_CARD',
        entityId: req.params.rateCardId,
        entityName: `${comp.companyName} - ${card.vehicleCategory} (${card.packageName})`,
        details: { companyId: comp._id }
      });

      return res.json({ success: true, message: 'Rate card deleted successfully' });
    }

    const company = await Company.findById(req.params.id);
    if (!company) return res.status(404).json({ success: false, message: 'Company not found' });

    const card = company.rateCards.id(req.params.rateCardId);
    if (!card) return res.status(404).json({ success: false, message: 'Rate card not found' });

    const cardName = `${card.vehicleCategory} - ${card.packageName}`;
    company.rateCards.pull(req.params.rateCardId);
    await company.save();

    await logAudit({
      req,
      action: 'DELETE_RATE_CARD',
      entityType: 'RATE_CARD',
      entityId: req.params.rateCardId,
      entityName: `${company.companyName} - ${cardName}`,
      details: { companyId: company._id }
    });

    res.json({ success: true, message: 'Rate card deleted successfully' });
  } catch (err) {
    console.error('Error deleting rate card:', err);
    res.status(500).json({ success: false, message: err.message });
  }
});

// =========================================================================
// 4. VENDORS & OPTIONAL FLEET (VEHICLES & DRIVERS)
// =========================================================================

router.get('/vendors', protect, async (req, res) => {
  try {
    const { search, status, is_in_house } = req.query;

    let list = [];
    if (!isDb()) {
      list = [...mockVendors];
      if (status !== undefined && status !== '') {
        const boolStatus = status === 'true';
        list = list.filter(v => v.status === boolStatus);
      }
      if (is_in_house !== undefined && is_in_house !== '') {
        const boolInHouse = is_in_house === 'true';
        list = list.filter(v => Boolean(v.is_in_house) === boolInHouse);
      }
      if (search) {
        const s = search.toLowerCase();
        list = list.filter(v =>
          v.vendorName.toLowerCase().includes(s) ||
          v.contactPerson.toLowerCase().includes(s) ||
          v.phone.includes(s)
        );
      }
    } else {
      let query = {};
      if (status !== undefined && status !== '') query.status = status === 'true';
      if (is_in_house !== undefined && is_in_house !== '') query.is_in_house = is_in_house === 'true';
      if (search) {
        query.$or = [
          { vendorName: { $regex: search, $options: 'i' } },
          { contactPerson: { $regex: search, $options: 'i' } },
          { phone: { $regex: search, $options: 'i' } },
          { gstin: { $regex: search, $options: 'i' } }
        ];
      }
      const dbVendors = await Vendor.find(query).sort({ createdAt: -1 });
      list = dbVendors.map(v => v.toObject());
    }

    const enriched = list.map(v => {
      let alertCount = 0;
      let expiredCount = 0;
      let expiringSoonCount = 0;
      let pendingDriverCount = 0;
      let verifiedDriverCount = 0;

      (v.vehicles || []).forEach(veh => {
        ['insuranceExpiryDate', 'fitnessExpiryDate', 'permitExpiryDate'].forEach(field => {
          const exp = getExpiryStatus(veh[field]);
          if (exp) {
            if (exp.level === 'red') { alertCount++; expiredCount++; }
            if (exp.level === 'amber') { alertCount++; expiringSoonCount++; }
          }
        });
      });

      (v.drivers || []).forEach(drv => {
        const appStatus = drv.approvalStatus || 'VERIFIED';
        if (appStatus === 'PENDING_VERIFICATION') pendingDriverCount++;
        if (appStatus === 'VERIFIED' && drv.status !== false) verifiedDriverCount++;
        const exp = getExpiryStatus(drv.licenseExpiryDate);
        if (exp) {
          if (exp.level === 'red') { alertCount++; expiredCount++; }
          if (exp.level === 'amber') { alertCount++; expiringSoonCount++; }
        }
      });

      return {
        ...v,
        is_in_house: Boolean(v.is_in_house),
        inviteToken: v.inviteToken || '',
        inviteTokenRevoked: Boolean(v.inviteTokenRevoked),
        summary: {
          vehicleCount: (v.vehicles || []).length,
          driverCount: (v.drivers || []).length,
          verifiedDriverCount,
          pendingDriverCount,
          alertCount,
          expiredCount,
          expiringSoonCount
        }
      };
    });

    res.json({ success: true, count: enriched.length, data: enriched });
  } catch (err) {
    console.error('Error fetching vendors:', err);
    res.status(500).json({ success: false, message: err.message });
  }
});

router.get('/vendors/:id', protect, async (req, res) => {
  try {
    let doc = null;
    if (!isDb()) {
      const vendor = mockVendors.find(v => String(v._id) === String(req.params.id));
      if (!vendor) return res.status(404).json({ success: false, message: 'Vendor not found' });
      doc = JSON.parse(JSON.stringify(vendor));
    } else {
      const vendor = await Vendor.findById(req.params.id);
      if (!vendor) return res.status(404).json({ success: false, message: 'Vendor not found' });
      doc = vendor.toObject();
    }

    doc.is_in_house = Boolean(doc.is_in_house);
    doc.inviteToken = doc.inviteToken || '';
    doc.inviteTokenRevoked = Boolean(doc.inviteTokenRevoked);

    // Attach computed expiry alert badges
    doc.vehicles = (doc.vehicles || []).map(v => ({
      ...v,
      insuranceAlert: getExpiryStatus(v.insuranceExpiryDate),
      fitnessAlert: getExpiryStatus(v.fitnessExpiryDate),
      permitAlert: getExpiryStatus(v.permitExpiryDate),
      pucAlert: getExpiryStatus(v.pucExpiryDate)
    }));

    doc.drivers = (doc.drivers || []).map(d => ({
      ...d,
      approvalStatus: d.approvalStatus || 'VERIFIED',
      licenseAlert: getExpiryStatus(d.licenseExpiryDate)
    }));

    res.json({ success: true, data: doc });
  } catch (err) {
    console.error('Error fetching vendor:', err);
    res.status(500).json({ success: false, message: err.message });
  }
});

router.post('/vendors', protect, requireAdmin, async (req, res) => {
  try {
    const {
      vendorName,
      contactPerson,
      phone,
      email,
      address,
      gstin,
      pan,
      bankDetails,
      defaultCommissionNotes,
      is_in_house,
      status,
      vehicles,
      drivers
    } = req.body;

    if (!vendorName || !contactPerson || !phone) {
      return res.status(400).json({
        success: false,
        message: 'Vendor / Agency Name, Contact Person Name, and Phone / WhatsApp Number are required'
      });
    }

    const cleanGstin = (gstin || '').trim().toUpperCase();
    const cleanPan = (pan || '').trim().toUpperCase();

    const isInHouseBool = parseBooleanInput(is_in_house) === true;

    const vendorData = {
      vendorName: vendorName.trim(),
      is_in_house: isInHouseBool,
      inviteToken: isInHouseBool ? generateVendorInviteToken() : '',
      inviteTokenCreatedAt: isInHouseBool ? new Date() : null,
      inviteTokenRevoked: false,
      contactPerson: contactPerson.trim(),
      phone: phone.trim(),
      email: (email || '').trim().toLowerCase(),
      address: (address || '').trim(),
      gstin: cleanGstin,
      pan: cleanPan,
      bankDetails: bankDetails || { accountNumber: '', ifsc: '', bankName: '' },
      defaultCommissionNotes: (defaultCommissionNotes || '').trim(),
      status: status !== undefined ? Boolean(status) : true,
      vehicles: Array.isArray(vehicles) ? vehicles : [],
      drivers: Array.isArray(drivers) ? drivers : [],
      createdBy: req.admin.username || 'admin',
      createdAt: new Date(),
      updatedAt: new Date()
    };

    if (!isDb()) {
      delete vendorData._id;
      const newV = { ...vendorData, _id: 'mock_v_' + Date.now() };
      mockVendors.unshift(newV);

      await logAudit({
        req,
        action: 'CREATE_VENDOR',
        entityType: 'VENDOR',
        entityId: newV._id,
        entityName: newV.vendorName,
        details: {
          contactPerson: newV.contactPerson,
          phone: newV.phone,
          is_in_house: newV.is_in_house,
          vehiclesCount: newV.vehicles.length,
          driversCount: newV.drivers.length
        }
      });

      return res.status(201).json({
        success: true,
        message: 'Vendor created successfully (with optional vehicles and drivers)',
        data: newV
      });
    }

    const newVendor = new Vendor(vendorData);
    await newVendor.save();

    await logAudit({
      req,
      action: 'CREATE_VENDOR',
      entityType: 'VENDOR',
      entityId: newVendor._id,
      entityName: newVendor.vendorName,
      details: {
        contactPerson: newVendor.contactPerson,
        phone: newVendor.phone,
        is_in_house: newVendor.is_in_house,
        vehiclesCount: newVendor.vehicles.length,
        driversCount: newVendor.drivers.length
      }
    });

    res.status(201).json({
      success: true,
      message: 'Vendor created successfully (with optional vehicles and drivers)',
      data: newVendor
    });
  } catch (err) {
    console.error('Error creating vendor:', err);
    res.status(500).json({ success: false, message: err.message });
  }
});

router.put('/vendors/:id', protect, requireAdmin, async (req, res) => {
  try {
    const {
      vendorName,
      contactPerson,
      phone,
      email,
      address,
      gstin,
      pan,
      bankDetails,
      defaultCommissionNotes,
      is_in_house,
      status
    } = req.body;

    const trackedFields = ['vendorName', 'contactPerson', 'phone', 'email', 'address', 'gstin', 'pan', 'defaultCommissionNotes', 'is_in_house', 'status'];

    if (!isDb()) {
      const vendor = mockVendors.find(v => String(v._id) === String(req.params.id));
      if (!vendor) return res.status(404).json({ success: false, message: 'Vendor not found' });

      const beforeSnap = { ...vendor, is_in_house: Boolean(vendor.is_in_house) };

      if (vendorName) vendor.vendorName = vendorName.trim();
      if (contactPerson) vendor.contactPerson = contactPerson.trim();
      if (phone) vendor.phone = phone.trim();
      if (email !== undefined) vendor.email = email.trim().toLowerCase();
      if (address !== undefined) vendor.address = address.trim();
      if (gstin !== undefined) vendor.gstin = gstin.trim().toUpperCase();
      if (pan !== undefined) vendor.pan = pan.trim().toUpperCase();
      if (bankDetails) vendor.bankDetails = bankDetails;
      if (defaultCommissionNotes !== undefined) vendor.defaultCommissionNotes = defaultCommissionNotes.trim();
      if (is_in_house !== undefined) {
        vendor.is_in_house = parseBooleanInput(is_in_house) === true;
        if (!vendor.is_in_house) {
          vendor.inviteToken = '';
          vendor.inviteTokenCreatedAt = null;
          vendor.inviteTokenRevoked = false;
        }
      }
      if (status !== undefined) vendor.status = Boolean(status);
      vendor.updatedAt = new Date();

      const { oldValues, newValues } = diffFields(beforeSnap, vendor, trackedFields);

      await logAudit({
        req,
        action: 'UPDATE_VENDOR',
        entityType: 'VENDOR',
        entityId: vendor._id,
        entityName: vendor.vendorName,
        details: { contactPerson: vendor.contactPerson, phone: vendor.phone, is_in_house: vendor.is_in_house, status: vendor.status, oldValues, newValues }
      });

      return res.json({ success: true, message: 'Vendor updated successfully', data: vendor });
    }

    const vendor = await Vendor.findById(req.params.id);
    if (!vendor) return res.status(404).json({ success: false, message: 'Vendor not found' });

    const beforeSnap = { ...vendor.toObject(), is_in_house: Boolean(vendor.is_in_house) };

    if (vendorName) vendor.vendorName = vendorName.trim();
    if (contactPerson) vendor.contactPerson = contactPerson.trim();
    if (phone) vendor.phone = phone.trim();
    if (email !== undefined) vendor.email = email.trim().toLowerCase();
    if (address !== undefined) vendor.address = address.trim();
    if (gstin !== undefined) vendor.gstin = gstin.trim().toUpperCase();
    if (pan !== undefined) vendor.pan = pan.trim().toUpperCase();
    if (bankDetails) vendor.bankDetails = bankDetails;
    if (defaultCommissionNotes !== undefined) vendor.defaultCommissionNotes = defaultCommissionNotes.trim();
    if (is_in_house !== undefined) {
      vendor.is_in_house = parseBooleanInput(is_in_house) === true;
      if (!vendor.is_in_house) {
        vendor.inviteToken = '';
        vendor.inviteTokenCreatedAt = null;
        vendor.inviteTokenRevoked = false;
      }
    }
    if (status !== undefined) vendor.status = Boolean(status);

    await vendor.save();
    const { oldValues, newValues } = diffFields(beforeSnap, vendor.toObject(), trackedFields);

    await logAudit({
      req,
      action: 'UPDATE_VENDOR',
      entityType: 'VENDOR',
      entityId: vendor._id,
      entityName: vendor.vendorName,
      details: { contactPerson: vendor.contactPerson, phone: vendor.phone, is_in_house: vendor.is_in_house, status: vendor.status, oldValues, newValues }
    });

    res.json({ success: true, message: 'Vendor updated successfully', data: vendor });
  } catch (err) {
    console.error('Error updating vendor:', err);
    res.status(500).json({ success: false, message: err.message });
  }
});

router.patch('/vendors/:id/status', protect, requireAdmin, async (req, res) => {
  try {
    if (!isDb()) {
      const vendor = mockVendors.find(v => String(v._id) === String(req.params.id));
      if (!vendor) return res.status(404).json({ success: false, message: 'Vendor not found' });
      vendor.status = req.body.status !== undefined ? Boolean(req.body.status) : !vendor.status;
      vendor.updatedAt = new Date();

      await logAudit({
        req,
        action: vendor.status ? 'ACTIVATE_VENDOR' : 'DEACTIVATE_VENDOR',
        entityType: 'VENDOR',
        entityId: vendor._id,
        entityName: vendor.vendorName,
        details: { status: vendor.status }
      });

      return res.json({ success: true, message: `Vendor ${vendor.status ? 'activated' : 'deactivated'} successfully`, data: { id: vendor._id, status: vendor.status } });
    }

    const vendor = await Vendor.findById(req.params.id);
    if (!vendor) return res.status(404).json({ success: false, message: 'Vendor not found' });

    vendor.status = req.body.status !== undefined ? Boolean(req.body.status) : !vendor.status;
    await vendor.save();

    await logAudit({
      req,
      action: vendor.status ? 'ACTIVATE_VENDOR' : 'DEACTIVATE_VENDOR',
      entityType: 'VENDOR',
      entityId: vendor._id,
      entityName: vendor.vendorName,
      details: { status: vendor.status }
    });

    res.json({ success: true, message: `Vendor ${vendor.status ? 'activated' : 'deactivated'} successfully`, data: { id: vendor._id, status: vendor.status } });
  } catch (err) {
    console.error('Error toggling vendor status:', err);
    res.status(500).json({ success: false, message: err.message });
  }
});

router.delete('/vendors/:id', protect, requireAdmin, async (req, res) => {
  try {
    if (!isDb()) {
      const idx = mockVendors.findIndex(v => String(v._id) === String(req.params.id));
      if (idx === -1) return res.status(404).json({ success: false, message: 'Vendor not found' });
      const name = mockVendors[idx].vendorName;
      mockVendors.splice(idx, 1);

      await logAudit({
        req,
        action: 'DELETE_VENDOR',
        entityType: 'VENDOR',
        entityId: req.params.id,
        entityName: name,
        details: { deletedVendor: name }
      });

      return res.json({ success: true, message: 'Vendor deleted successfully' });
    }

    const vendor = await Vendor.findById(req.params.id);
    if (!vendor) return res.status(404).json({ success: false, message: 'Vendor not found' });

    await Vendor.findByIdAndDelete(req.params.id);

    await logAudit({
      req,
      action: 'DELETE_VENDOR',
      entityType: 'VENDOR',
      entityId: req.params.id,
      entityName: vendor.vendorName,
      details: { deletedVendor: vendor.vendorName }
    });

    res.json({ success: true, message: 'Vendor deleted successfully' });
  } catch (err) {
    console.error('Error deleting vendor:', err);
    res.status(500).json({ success: false, message: err.message });
  }
});

// --- Vendor Vehicles Sub-routes ---

router.post('/vendors/:id/vehicles', protect, requireAdmin, async (req, res) => {
  try {
    const {
      registrationNumber,
      vehicleCategory,
      vehicleModel,
      insuranceExpiryDate,
      fitnessExpiryDate,
      permitExpiryDate,
      pucExpiryDate,
      status
    } = req.body;

    if (!registrationNumber || !vehicleCategory) {
      return res.status(400).json({
        success: false,
        message: 'Vehicle Registration Number and Vehicle Category are required'
      });
    }

    const cleanReg = registrationNumber.trim().toUpperCase().replace(/\s+/g, ' ');

    const vehicleObj = {
      registrationNumber: cleanReg,
      vehicleCategory: vehicleCategory.trim(),
      vehicleModel: (vehicleModel || '').trim(),
      insuranceExpiryDate: insuranceExpiryDate ? new Date(insuranceExpiryDate) : null,
      fitnessExpiryDate: fitnessExpiryDate ? new Date(fitnessExpiryDate) : null,
      permitExpiryDate: permitExpiryDate ? new Date(permitExpiryDate) : null,
      pucExpiryDate: pucExpiryDate ? new Date(pucExpiryDate) : null,
      status: status !== undefined ? Boolean(status) : true
    };

    if (!isDb()) {
      const vendor = mockVendors.find(v => String(v._id) === String(req.params.id));
      if (!vendor) return res.status(404).json({ success: false, message: 'Vendor not found' });
      const dup = vendor.vehicles.find(v => v.registrationNumber === cleanReg);
      if (dup) return res.status(400).json({ success: false, message: `Vehicle ${cleanReg} already exists under this vendor` });

      delete vehicleObj._id;
      const createdVeh = { ...vehicleObj, _id: 'mock_veh_' + Date.now() };
      vendor.vehicles.push(createdVeh);

      await logAudit({
        req,
        action: 'ADD_VEHICLE',
        entityType: 'VEHICLE',
        entityId: createdVeh._id,
        entityName: `${cleanReg} (${vehicleObj.vehicleCategory})`,
        details: { vendorId: vendor._id, vendorName: vendor.vendorName, registrationNumber: cleanReg }
      });

      return res.status(201).json({ success: true, message: 'Vehicle added successfully', data: createdVeh });
    }

    const vendor = await Vendor.findById(req.params.id);
    if (!vendor) return res.status(404).json({ success: false, message: 'Vendor not found' });

    const duplicate = vendor.vehicles.find(v => v.registrationNumber === cleanReg);
    if (duplicate) return res.status(400).json({ success: false, message: `Vehicle ${cleanReg} already exists under this vendor` });

    vendor.vehicles.push(vehicleObj);
    await vendor.save();

    const createdVeh = vendor.vehicles[vendor.vehicles.length - 1];

    await logAudit({
      req,
      action: 'ADD_VEHICLE',
      entityType: 'VEHICLE',
      entityId: createdVeh._id,
      entityName: `${cleanReg} (${vehicleObj.vehicleCategory})`,
      details: { vendorId: vendor._id, vendorName: vendor.vendorName, registrationNumber: cleanReg, category: vehicleObj.vehicleCategory }
    });

    res.status(201).json({ success: true, message: 'Vehicle added successfully', data: createdVeh });
  } catch (err) {
    console.error('Error adding vehicle:', err);
    res.status(500).json({ success: false, message: err.message });
  }
});

router.put('/vendors/:id/vehicles/:vehicleId', protect, requireAdmin, async (req, res) => {
  try {
    const {
      registrationNumber,
      vehicleCategory,
      vehicleModel,
      insuranceExpiryDate,
      fitnessExpiryDate,
      permitExpiryDate,
      pucExpiryDate,
      status
    } = req.body;

    if (!isDb()) {
      const vendor = mockVendors.find(v => String(v._id) === String(req.params.id));
      if (!vendor) return res.status(404).json({ success: false, message: 'Vendor not found' });
      const vehicle = vendor.vehicles.find(v => String(v._id) === String(req.params.vehicleId));
      if (!vehicle) return res.status(404).json({ success: false, message: 'Vehicle not found' });

      if (registrationNumber) vehicle.registrationNumber = registrationNumber.trim().toUpperCase().replace(/\s+/g, ' ');
      if (vehicleCategory) vehicle.vehicleCategory = vehicleCategory.trim();
      if (vehicleModel !== undefined) vehicle.vehicleModel = vehicleModel.trim();
      if (insuranceExpiryDate !== undefined) vehicle.insuranceExpiryDate = insuranceExpiryDate ? new Date(insuranceExpiryDate) : null;
      if (fitnessExpiryDate !== undefined) vehicle.fitnessExpiryDate = fitnessExpiryDate ? new Date(fitnessExpiryDate) : null;
      if (permitExpiryDate !== undefined) vehicle.permitExpiryDate = permitExpiryDate ? new Date(permitExpiryDate) : null;
      if (pucExpiryDate !== undefined) vehicle.pucExpiryDate = pucExpiryDate ? new Date(pucExpiryDate) : null;
      if (status !== undefined) vehicle.status = Boolean(status);

      await logAudit({
        req,
        action: 'UPDATE_VEHICLE',
        entityType: 'VEHICLE',
        entityId: vehicle._id,
        entityName: `${vehicle.registrationNumber} (${vehicle.vehicleCategory})`,
        details: { vendorId: vendor._id, registrationNumber: vehicle.registrationNumber }
      });

      return res.json({ success: true, message: 'Vehicle updated successfully', data: vehicle });
    }

    const vendor = await Vendor.findById(req.params.id);
    if (!vendor) return res.status(404).json({ success: false, message: 'Vendor not found' });

    const vehicle = vendor.vehicles.id(req.params.vehicleId);
    if (!vehicle) return res.status(404).json({ success: false, message: 'Vehicle not found' });

    if (registrationNumber) vehicle.registrationNumber = registrationNumber.trim().toUpperCase().replace(/\s+/g, ' ');
    if (vehicleCategory) vehicle.vehicleCategory = vehicleCategory.trim();
    if (vehicleModel !== undefined) vehicle.vehicleModel = vehicleModel.trim();
    if (insuranceExpiryDate !== undefined) vehicle.insuranceExpiryDate = insuranceExpiryDate ? new Date(insuranceExpiryDate) : null;
    if (fitnessExpiryDate !== undefined) vehicle.fitnessExpiryDate = fitnessExpiryDate ? new Date(fitnessExpiryDate) : null;
    if (permitExpiryDate !== undefined) vehicle.permitExpiryDate = permitExpiryDate ? new Date(permitExpiryDate) : null;
    if (pucExpiryDate !== undefined) vehicle.pucExpiryDate = pucExpiryDate ? new Date(pucExpiryDate) : null;
    if (status !== undefined) vehicle.status = Boolean(status);

    await vendor.save();

    await logAudit({
      req,
      action: 'UPDATE_VEHICLE',
      entityType: 'VEHICLE',
      entityId: vehicle._id,
      entityName: `${vehicle.registrationNumber} (${vehicle.vehicleCategory})`,
      details: { vendorId: vendor._id, vendorName: vendor.vendorName, registrationNumber: vehicle.registrationNumber }
    });

    res.json({ success: true, message: 'Vehicle updated successfully', data: vehicle });
  } catch (err) {
    console.error('Error updating vehicle:', err);
    res.status(500).json({ success: false, message: err.message });
  }
});

router.delete('/vendors/:id/vehicles/:vehicleId', protect, requireAdmin, async (req, res) => {
  try {
    if (!isDb()) {
      const vendor = mockVendors.find(v => String(v._id) === String(req.params.id));
      if (!vendor) return res.status(404).json({ success: false, message: 'Vendor not found' });
      const idx = vendor.vehicles.findIndex(v => String(v._id) === String(req.params.vehicleId));
      if (idx === -1) return res.status(404).json({ success: false, message: 'Vehicle not found' });
      const reg = vendor.vehicles[idx].registrationNumber;
      vendor.vehicles.splice(idx, 1);

      await logAudit({
        req,
        action: 'DELETE_VEHICLE',
        entityType: 'VEHICLE',
        entityId: req.params.vehicleId,
        entityName: `${reg} under ${vendor.vendorName}`,
        details: { vendorId: vendor._id }
      });

      return res.json({ success: true, message: 'Vehicle removed successfully' });
    }

    const vendor = await Vendor.findById(req.params.id);
    if (!vendor) return res.status(404).json({ success: false, message: 'Vendor not found' });

    const vehicle = vendor.vehicles.id(req.params.vehicleId);
    if (!vehicle) return res.status(404).json({ success: false, message: 'Vehicle not found' });

    const reg = vehicle.registrationNumber;
    vendor.vehicles.pull(req.params.vehicleId);
    await vendor.save();

    await logAudit({
      req,
      action: 'DELETE_VEHICLE',
      entityType: 'VEHICLE',
      entityId: req.params.vehicleId,
      entityName: `${reg} under ${vendor.vendorName}`,
      details: { vendorId: vendor._id }
    });

    res.json({ success: true, message: 'Vehicle removed successfully' });
  } catch (err) {
    console.error('Error deleting vehicle:', err);
    res.status(500).json({ success: false, message: err.message });
  }
});

// --- Per-Vendor Driver Enrollment Link Management (Admin & Dispatcher) ---

router.post('/vendors/:id/enrollment-link', protect, async (req, res) => {
  try {
    const regenerate = Boolean(req.body && req.body.regenerate);

    if (!isDb()) {
      const vendor = mockVendors.find(v => String(v._id) === String(req.params.id));
      if (!vendor) return res.status(404).json({ success: false, message: 'Vendor not found' });
      if (!vendor.is_in_house) {
        return res.status(403).json({
          success: false,
          message: 'Driver enrollment links and QR codes are only available for In-House company vendors (is_in_house = true).'
        });
      }

      const oldToken = vendor.inviteToken || '';
      const oldRevoked = Boolean(vendor.inviteTokenRevoked);

      if (!vendor.inviteToken || vendor.inviteTokenRevoked || regenerate) {
        vendor.inviteToken = generateVendorInviteToken();
        vendor.inviteTokenCreatedAt = new Date();
        vendor.inviteTokenRevoked = false;
        vendor.updatedAt = new Date();
      }

      await logAudit({
        req,
        action: regenerate ? 'REGENERATE_DRIVER_INVITE_LINK' : 'GENERATE_DRIVER_INVITE_LINK',
        entityType: 'VENDOR',
        entityId: vendor._id,
        entityName: vendor.vendorName,
        summary: `${regenerate ? 'Regenerated' : 'Generated'} driver enrollment link for ${vendor.vendorName}`,
        details: {
          vendorId: vendor._id,
          oldValues: { hasToken: Boolean(oldToken), inviteTokenRevoked: oldRevoked },
          newValues: { hasToken: true, inviteTokenRevoked: false }
        }
      });

      return res.json({
        success: true,
        message: regenerate ? 'Driver enrollment link regenerated' : 'Driver enrollment link ready',
        data: {
          vendorId: vendor._id,
          vendorName: vendor.vendorName,
          is_in_house: Boolean(vendor.is_in_house),
          inviteToken: vendor.inviteToken,
          inviteTokenCreatedAt: vendor.inviteTokenCreatedAt,
          inviteTokenRevoked: false,
          enrollmentPath: `/join-driver?token=${vendor.inviteToken}`
        }
      });
    }

    const vendor = await Vendor.findById(req.params.id);
    if (!vendor) return res.status(404).json({ success: false, message: 'Vendor not found' });
    if (!vendor.is_in_house) {
      return res.status(403).json({
        success: false,
        message: 'Driver enrollment links and QR codes are only available for In-House company vendors (is_in_house = true).'
      });
    }

    const oldToken = vendor.inviteToken || '';
    const oldRevoked = Boolean(vendor.inviteTokenRevoked);

    if (!vendor.inviteToken || vendor.inviteTokenRevoked || regenerate) {
      vendor.inviteToken = generateVendorInviteToken();
      vendor.inviteTokenCreatedAt = new Date();
      vendor.inviteTokenRevoked = false;
      await vendor.save();
    }

    await logAudit({
      req,
      action: regenerate ? 'REGENERATE_DRIVER_INVITE_LINK' : 'GENERATE_DRIVER_INVITE_LINK',
      entityType: 'VENDOR',
      entityId: vendor._id,
      entityName: vendor.vendorName,
      summary: `${regenerate ? 'Regenerated' : 'Generated'} driver enrollment link for ${vendor.vendorName}`,
      details: {
        vendorId: vendor._id,
        oldValues: { hasToken: Boolean(oldToken), inviteTokenRevoked: oldRevoked },
        newValues: { hasToken: true, inviteTokenRevoked: false }
      }
    });

    res.json({
      success: true,
      message: regenerate ? 'Driver enrollment link regenerated' : 'Driver enrollment link ready',
      data: {
        vendorId: vendor._id,
        vendorName: vendor.vendorName,
        is_in_house: Boolean(vendor.is_in_house),
        inviteToken: vendor.inviteToken,
        inviteTokenCreatedAt: vendor.inviteTokenCreatedAt,
        inviteTokenRevoked: false,
        enrollmentPath: `/join-driver?token=${vendor.inviteToken}`
      }
    });
  } catch (err) {
    console.error('Error generating enrollment link:', err);
    res.status(500).json({ success: false, message: err.message });
  }
});

router.delete('/vendors/:id/enrollment-link', protect, async (req, res) => {
  try {
    if (!isDb()) {
      const vendor = mockVendors.find(v => String(v._id) === String(req.params.id));
      if (!vendor) return res.status(404).json({ success: false, message: 'Vendor not found' });
      if (!vendor.is_in_house) {
        return res.status(403).json({
          success: false,
          message: 'Driver enrollment links and QR codes are only available for In-House company vendors (is_in_house = true).'
        });
      }

      const hadToken = Boolean(vendor.inviteToken);
      vendor.inviteToken = '';
      vendor.inviteTokenRevoked = true;
      vendor.updatedAt = new Date();

      await logAudit({
        req,
        action: 'REVOKE_DRIVER_INVITE_LINK',
        entityType: 'VENDOR',
        entityId: vendor._id,
        entityName: vendor.vendorName,
        summary: `Revoked driver enrollment link for ${vendor.vendorName}`,
        details: {
          vendorId: vendor._id,
          oldValues: { hasToken: hadToken, inviteTokenRevoked: false },
          newValues: { hasToken: false, inviteTokenRevoked: true }
        }
      });

      return res.json({ success: true, message: 'Driver enrollment link revoked successfully' });
    }

    const vendor = await Vendor.findById(req.params.id);
    if (!vendor) return res.status(404).json({ success: false, message: 'Vendor not found' });
    if (!vendor.is_in_house) {
      return res.status(403).json({
        success: false,
        message: 'Driver enrollment links and QR codes are only available for In-House company vendors (is_in_house = true).'
      });
    }

    const hadToken = Boolean(vendor.inviteToken);
    vendor.inviteToken = '';
    vendor.inviteTokenRevoked = true;
    await vendor.save();

    await logAudit({
      req,
      action: 'REVOKE_DRIVER_INVITE_LINK',
      entityType: 'VENDOR',
      entityId: vendor._id,
      entityName: vendor.vendorName,
      summary: `Revoked driver enrollment link for ${vendor.vendorName}`,
      details: {
        vendorId: vendor._id,
        oldValues: { hasToken: hadToken, inviteTokenRevoked: false },
        newValues: { hasToken: false, inviteTokenRevoked: true }
      }
    });

    res.json({ success: true, message: 'Driver enrollment link revoked successfully' });
  } catch (err) {
    console.error('Error revoking enrollment link:', err);
    res.status(500).json({ success: false, message: err.message });
  }
});

// --- Public Driver Self-Enrollment Routes (No Login Required) ---

router.get('/public/driver-enroll/:token', async (req, res) => {
  try {
    const vendor = await findVendorByInviteToken(req.params.token);
    if (!vendor) {
      return res.status(404).json({
        success: false,
        message: 'This driver enrollment link is invalid, expired, or has been revoked.'
      });
    }

    res.json({
      success: true,
      data: {
        vendorId: vendor._id,
        vendorName: vendor.vendorName,
        is_in_house: Boolean(vendor.is_in_house),
        contactPerson: vendor.contactPerson
      }
    });
  } catch (err) {
    console.error('Error resolving public driver enrollment link:', err);
    res.status(500).json({ success: false, message: err.message });
  }
});

router.post('/public/driver-enroll/:token', async (req, res) => {
  try {
    const vendor = await findVendorByInviteToken(req.params.token);
    if (!vendor) {
      return res.status(404).json({
        success: false,
        message: 'This driver enrollment link is invalid, expired, or has been revoked.'
      });
    }

    const {
      fullName,
      driverName,
      email,
      phone,
      address,
      hasTrLicense,
      hasPoliceVerification,
      hasAadhaarCard,
      hasPanCard,
      preferredLanguage
    } = req.body || {};

    const cleanName = String(fullName || driverName || '').trim();
    const cleanPhone = String(phone || '').trim();
    const cleanEmail = String(email || '').trim().toLowerCase();
    const cleanAddress = String(address || '').trim();

    if (!cleanName || cleanName.length < 2) {
      return res.status(400).json({ success: false, message: 'Full Name is required' });
    }
    if (!cleanPhone || !isValidPhone(cleanPhone)) {
      return res.status(400).json({ success: false, message: 'Please enter a valid 10-digit mobile / WhatsApp number' });
    }
    if (cleanEmail && !isValidEmail(cleanEmail)) {
      return res.status(400).json({ success: false, message: 'Please enter a valid Email ID' });
    }
    if (!cleanAddress || cleanAddress.length < 5) {
      return res.status(400).json({ success: false, message: 'Full residential / current address is required' });
    }

    const trParsed = parseBooleanInput(hasTrLicense);
    const pvParsed = parseBooleanInput(hasPoliceVerification);
    const aadhaarParsed = parseBooleanInput(hasAadhaarCard);
    const panParsed = parseBooleanInput(hasPanCard);

    if (trParsed === null || pvParsed === null || aadhaarParsed === null || panParsed === null) {
      return res.status(400).json({
        success: false,
        message: 'Please select Yes or No for TR Licence, Police Verification, Aadhaar Card, and PAN Card'
      });
    }

    const incomingLast10 = normalizePhoneDigits(cleanPhone).slice(-10);
    const duplicate = (vendor.drivers || []).find(d => {
      const existingLast10 = normalizePhoneDigits(d.phone || '').slice(-10);
      const st = d.approvalStatus || 'VERIFIED';
      return existingLast10 === incomingLast10 && st !== 'REJECTED';
    });

    if (duplicate) {
      return res.status(409).json({
        success: false,
        message: `A driver profile with phone ${cleanPhone} is already registered or pending verification under ${vendor.vendorName}.`
      });
    }

    const lang = ['en', 'hi', 'mr'].includes(String(preferredLanguage || '').toLowerCase())
      ? String(preferredLanguage).toLowerCase()
      : 'en';

    const driverObj = {
      driverName: cleanName,
      phone: cleanPhone,
      email: cleanEmail,
      address: cleanAddress,
      hasTrLicense: trParsed,
      licenseNumber: '',
      licenseExpiryDate: null,
      hasPoliceVerification: pvParsed,
      policeVerificationStatus: pvParsed ? 'PENDING' : 'NOT_PROVIDED',
      policeVerificationRef: '',
      policeVerificationDate: null,
      hasAadhaarCard: aadhaarParsed,
      aadhaarNumber: '',
      hasPanCard: panParsed,
      panNumber: '',
      badgeStatus: pvParsed ? 'PENDING' : 'NOT_PROVIDED',
      approvalStatus: 'PENDING_VERIFICATION',
      enrollmentSource: 'SELF_ENROLLMENT',
      preferredLanguage: lang,
      submittedAt: new Date(),
      verifiedBy: '',
      verifiedAt: null,
      rejectedBy: '',
      rejectedAt: null,
      rejectionReason: '',
      verificationNotes: '',
      status: false
    };

    let createdDrv = null;
    if (!isDb()) {
      createdDrv = { ...driverObj, _id: 'mock_drv_' + Date.now() };
      vendor.drivers = vendor.drivers || [];
      vendor.drivers.push(createdDrv);
      vendor.updatedAt = new Date();
    } else {
      vendor.drivers.push(driverObj);
      await vendor.save();
      createdDrv = vendor.drivers[vendor.drivers.length - 1];
    }

    await logAudit({
      req: { admin: { _id: 'SELF_ENROLLMENT', username: cleanName, role: 'SYSTEM' } },
      action: 'DRIVER_SELF_ENROLLED',
      entityType: 'DRIVER',
      entityId: createdDrv._id,
      entityName: `${cleanName} (${cleanPhone})`,
      summary: `Driver ${cleanName} self-enrolled under ${vendor.vendorName} (Pending Verification)`,
      details: {
        vendorId: vendor._id,
        vendorName: vendor.vendorName,
        is_in_house: Boolean(vendor.is_in_house),
        phone: cleanPhone,
        hasTrLicense: trParsed,
        hasPoliceVerification: pvParsed,
        hasAadhaarCard: aadhaarParsed,
        hasPanCard: panParsed,
        approvalStatus: 'PENDING_VERIFICATION',
        preferredLanguage: lang
      }
    });

    res.status(201).json({
      success: true,
      message: `Application submitted under ${vendor.vendorName}. Operations staff will verify by phone.`,
      data: {
        driverId: createdDrv._id,
        driverName: createdDrv.driverName,
        phone: createdDrv.phone,
        vendorId: vendor._id,
        vendorName: vendor.vendorName,
        approvalStatus: 'PENDING_VERIFICATION'
      }
    });
  } catch (err) {
    console.error('Error submitting public driver enrollment:', err);
    res.status(500).json({ success: false, message: err.message });
  }
});

// --- Cross-Vendor Drivers & Pending Verification Queue (Admin & Dispatcher) ---

router.get('/drivers', protect, async (req, res) => {
  try {
    const { approvalStatus, vendorId, search } = req.query;
    let vendors = [];

    if (!isDb()) {
      vendors = [...mockVendors];
    } else {
      const dbVendors = await Vendor.find().sort({ createdAt: -1 });
      vendors = dbVendors.map(v => v.toObject());
    }

    if (vendorId && vendorId !== 'ALL') {
      vendors = vendors.filter(v => String(v._id) === String(vendorId));
    }

    let allDrivers = [];
    vendors.forEach(v => {
      (v.drivers || []).forEach(d => {
        const appStatus = d.approvalStatus || 'VERIFIED';
        allDrivers.push({
          ...d,
          approvalStatus: appStatus,
          vendorId: v._id,
          vendorName: v.vendorName,
          is_in_house: Boolean(v.is_in_house),
          licenseAlert: getExpiryStatus(d.licenseExpiryDate)
        });
      });
    });

    const counts = {
      all: allDrivers.length,
      pending: allDrivers.filter(d => d.approvalStatus === 'PENDING_VERIFICATION').length,
      verified: allDrivers.filter(d => d.approvalStatus === 'VERIFIED').length,
      rejected: allDrivers.filter(d => d.approvalStatus === 'REJECTED').length
    };

    if (approvalStatus && approvalStatus !== 'ALL') {
      const target = approvalStatus.trim().toUpperCase();
      allDrivers = allDrivers.filter(d => d.approvalStatus === target);
    }

    if (search) {
      const s = search.trim().toLowerCase();
      allDrivers = allDrivers.filter(d =>
        (d.driverName || '').toLowerCase().includes(s) ||
        (d.phone || '').toLowerCase().includes(s) ||
        (d.vendorName || '').toLowerCase().includes(s) ||
        (d.licenseNumber || '').toLowerCase().includes(s) ||
        (d.email || '').toLowerCase().includes(s)
      );
    }

    const orderRank = { PENDING_VERIFICATION: 0, VERIFIED: 1, REJECTED: 2 };
    allDrivers.sort((a, b) => {
      const rA = orderRank[a.approvalStatus] ?? 9;
      const rB = orderRank[b.approvalStatus] ?? 9;
      if (rA !== rB) return rA - rB;
      return new Date(b.submittedAt || b.createdAt || 0) - new Date(a.submittedAt || a.createdAt || 0);
    });

    res.json({ success: true, count: allDrivers.length, counts, data: allDrivers });
  } catch (err) {
    console.error('Error fetching drivers queue:', err);
    res.status(500).json({ success: false, message: err.message });
  }
});

// --- Vendor Drivers Sub-routes ---

router.post('/vendors/:id/drivers', protect, requireAdmin, async (req, res) => {
  try {
    const {
      driverName,
      phone,
      email,
      address,
      hasTrLicense,
      licenseNumber,
      licenseExpiryDate,
      hasPoliceVerification,
      policeVerificationStatus,
      policeVerificationRef,
      policeVerificationDate,
      hasAadhaarCard,
      aadhaarNumber,
      hasPanCard,
      panNumber,
      badgeStatus,
      verificationNotes,
      status
    } = req.body;

    if (!driverName || !phone) {
      return res.status(400).json({
        success: false,
        message: 'Driver Name and Phone / WhatsApp Number are required'
      });
    }

    const driverObj = {
      driverName: driverName.trim(),
      phone: phone.trim(),
      email: (email || '').trim().toLowerCase(),
      address: (address || '').trim(),
      hasTrLicense: parseBooleanInput(hasTrLicense),
      licenseNumber: (licenseNumber || '').trim().toUpperCase(),
      licenseExpiryDate: licenseExpiryDate ? new Date(licenseExpiryDate) : null,
      hasPoliceVerification: parseBooleanInput(hasPoliceVerification),
      policeVerificationStatus: ['COMPLETED', 'IN_PROCESS', 'PENDING', 'NOT_PROVIDED'].includes(policeVerificationStatus)
        ? policeVerificationStatus
        : (badgeStatus === 'VERIFIED' ? 'COMPLETED' : badgeStatus === 'PENDING' ? 'PENDING' : 'NOT_PROVIDED'),
      policeVerificationRef: (policeVerificationRef || '').trim(),
      policeVerificationDate: policeVerificationDate ? new Date(policeVerificationDate) : null,
      hasAadhaarCard: parseBooleanInput(hasAadhaarCard),
      aadhaarNumber: (aadhaarNumber || '').trim(),
      hasPanCard: parseBooleanInput(hasPanCard),
      panNumber: (panNumber || '').trim().toUpperCase(),
      badgeStatus: ['VERIFIED', 'PENDING', 'NOT_PROVIDED'].includes(badgeStatus) ? badgeStatus : 'NOT_PROVIDED',
      approvalStatus: 'VERIFIED',
      enrollmentSource: 'MANUAL',
      verifiedBy: req.admin ? req.admin.username : 'admin',
      verifiedAt: new Date(),
      verificationNotes: (verificationNotes || '').trim(),
      status: status !== undefined ? Boolean(status) : true
    };

    if (!isDb()) {
      const vendor = mockVendors.find(v => String(v._id) === String(req.params.id));
      if (!vendor) return res.status(404).json({ success: false, message: 'Vendor not found' });

      delete driverObj._id;
      const createdDrv = { ...driverObj, _id: 'mock_drv_' + Date.now() };
      vendor.drivers.push(createdDrv);

      await logAudit({
        req,
        action: 'ADD_DRIVER',
        entityType: 'DRIVER',
        entityId: createdDrv._id,
        entityName: `${driverObj.driverName} (${driverObj.phone})`,
        details: { vendorId: vendor._id, vendorName: vendor.vendorName, phone: driverObj.phone }
      });

      return res.status(201).json({ success: true, message: 'Driver added successfully', data: createdDrv });
    }

    const vendor = await Vendor.findById(req.params.id);
    if (!vendor) return res.status(404).json({ success: false, message: 'Vendor not found' });

    vendor.drivers.push(driverObj);
    await vendor.save();

    const createdDrv = vendor.drivers[vendor.drivers.length - 1];

    await logAudit({
      req,
      action: 'ADD_DRIVER',
      entityType: 'DRIVER',
      entityId: createdDrv._id,
      entityName: `${driverObj.driverName} (${driverObj.phone})`,
      details: { vendorId: vendor._id, vendorName: vendor.vendorName, phone: driverObj.phone, badgeStatus: driverObj.badgeStatus }
    });

    res.status(201).json({ success: true, message: 'Driver added successfully', data: createdDrv });
  } catch (err) {
    console.error('Error adding driver:', err);
    res.status(500).json({ success: false, message: err.message });
  }
});

router.put('/vendors/:id/drivers/:driverId', protect, async (req, res) => {
  try {
    const trackedDriverFields = [
      'driverName', 'phone', 'email', 'address', 'hasTrLicense', 'licenseNumber', 'licenseExpiryDate',
      'hasPoliceVerification', 'policeVerificationStatus', 'policeVerificationRef', 'policeVerificationDate',
      'hasAadhaarCard', 'aadhaarNumber', 'hasPanCard', 'panNumber', 'badgeStatus', 'approvalStatus', 'verificationNotes', 'status'
    ];

    if (!isDb()) {
      const vendor = mockVendors.find(v => String(v._id) === String(req.params.id));
      if (!vendor) return res.status(404).json({ success: false, message: 'Vendor not found' });
      const driver = vendor.drivers.find(d => String(d._id) === String(req.params.driverId));
      if (!driver) return res.status(404).json({ success: false, message: 'Driver not found' });

      const beforeSnap = snapshotDriver(driver);
      applyDriverUpdates(driver, req.body);
      const afterSnap = snapshotDriver(driver);
      const { oldValues, newValues } = diffFields(beforeSnap, afterSnap, trackedDriverFields);

      await logAudit({
        req,
        action: 'UPDATE_DRIVER',
        entityType: 'DRIVER',
        entityId: driver._id,
        entityName: `${driver.driverName} (${driver.phone})`,
        summary: `Updated driver details for ${driver.driverName} under ${vendor.vendorName}`,
        details: { vendorId: vendor._id, vendorName: vendor.vendorName, badgeStatus: driver.badgeStatus, oldValues, newValues }
      });

      return res.json({ success: true, message: 'Driver updated successfully', data: driver });
    }

    const vendor = await Vendor.findById(req.params.id);
    if (!vendor) return res.status(404).json({ success: false, message: 'Vendor not found' });

    const driver = vendor.drivers.id(req.params.driverId);
    if (!driver) return res.status(404).json({ success: false, message: 'Driver not found' });

    const beforeSnap = snapshotDriver(driver.toObject());
    applyDriverUpdates(driver, req.body);
    await vendor.save();
    const afterSnap = snapshotDriver(driver.toObject());
    const { oldValues, newValues } = diffFields(beforeSnap, afterSnap, trackedDriverFields);

    await logAudit({
      req,
      action: 'UPDATE_DRIVER',
      entityType: 'DRIVER',
      entityId: driver._id,
      entityName: `${driver.driverName} (${driver.phone})`,
      summary: `Updated driver details for ${driver.driverName} under ${vendor.vendorName}`,
      details: { vendorId: vendor._id, vendorName: vendor.vendorName, badgeStatus: driver.badgeStatus, oldValues, newValues }
    });

    res.json({ success: true, message: 'Driver updated successfully', data: driver });
  } catch (err) {
    console.error('Error updating driver:', err);
    res.status(500).json({ success: false, message: err.message });
  }
});

router.post('/vendors/:id/drivers/:driverId/verify', protect, async (req, res) => {
  try {
    const trackedDriverFields = [
      'driverName', 'phone', 'email', 'address', 'hasTrLicense', 'licenseNumber', 'licenseExpiryDate',
      'hasPoliceVerification', 'policeVerificationStatus', 'policeVerificationRef', 'policeVerificationDate',
      'hasAadhaarCard', 'aadhaarNumber', 'hasPanCard', 'panNumber', 'badgeStatus', 'approvalStatus', 'verificationNotes', 'status'
    ];
    const staffUser = req.admin ? (req.admin.username || req.admin.fullName || 'staff') : 'staff';

    if (!isDb()) {
      const vendor = mockVendors.find(v => String(v._id) === String(req.params.id));
      if (!vendor) return res.status(404).json({ success: false, message: 'Vendor not found' });
      const driver = vendor.drivers.find(d => String(d._id) === String(req.params.driverId));
      if (!driver) return res.status(404).json({ success: false, message: 'Driver not found' });

      const beforeSnap = snapshotDriver(driver);
      applyDriverUpdates(driver, req.body || {});
      driver.approvalStatus = 'VERIFIED';
      driver.status = true;
      driver.verifiedBy = staffUser;
      driver.verifiedAt = new Date();
      driver.rejectionReason = '';
      vendor.updatedAt = new Date();

      const afterSnap = snapshotDriver(driver);
      const { oldValues, newValues } = diffFields(beforeSnap, afterSnap, trackedDriverFields);

      await logAudit({
        req,
        action: 'VERIFY_DRIVER',
        entityType: 'DRIVER',
        entityId: driver._id,
        entityName: `${driver.driverName} (${driver.phone})`,
        summary: `Verified & confirmed driver ${driver.driverName} under ${vendor.vendorName}`,
        details: { vendorId: vendor._id, vendorName: vendor.vendorName, verifiedBy: staffUser, oldValues, newValues }
      });

      return res.json({
        success: true,
        message: `Driver ${driver.driverName} verified and activated under ${vendor.vendorName}`,
        data: { ...driver, vendorId: vendor._id, vendorName: vendor.vendorName, licenseAlert: getExpiryStatus(driver.licenseExpiryDate) }
      });
    }

    const vendor = await Vendor.findById(req.params.id);
    if (!vendor) return res.status(404).json({ success: false, message: 'Vendor not found' });

    const driver = vendor.drivers.id(req.params.driverId);
    if (!driver) return res.status(404).json({ success: false, message: 'Driver not found' });

    const beforeSnap = snapshotDriver(driver.toObject());
    applyDriverUpdates(driver, req.body || {});
    driver.approvalStatus = 'VERIFIED';
    driver.status = true;
    driver.verifiedBy = staffUser;
    driver.verifiedAt = new Date();
    driver.rejectionReason = '';

    await vendor.save();
    const afterSnap = snapshotDriver(driver.toObject());
    const { oldValues, newValues } = diffFields(beforeSnap, afterSnap, trackedDriverFields);

    await logAudit({
      req,
      action: 'VERIFY_DRIVER',
      entityType: 'DRIVER',
      entityId: driver._id,
      entityName: `${driver.driverName} (${driver.phone})`,
      summary: `Verified & confirmed driver ${driver.driverName} under ${vendor.vendorName}`,
      details: { vendorId: vendor._id, vendorName: vendor.vendorName, verifiedBy: staffUser, oldValues, newValues }
    });

    res.json({
      success: true,
      message: `Driver ${driver.driverName} verified and activated under ${vendor.vendorName}`,
      data: { ...driver.toObject(), vendorId: vendor._id, vendorName: vendor.vendorName, licenseAlert: getExpiryStatus(driver.licenseExpiryDate) }
    });
  } catch (err) {
    console.error('Error verifying driver:', err);
    res.status(500).json({ success: false, message: err.message });
  }
});

router.post('/vendors/:id/drivers/:driverId/reject', protect, async (req, res) => {
  try {
    const reason = String((req.body && (req.body.rejectionReason || req.body.reason)) || '').trim();
    if (!reason) {
      return res.status(400).json({ success: false, message: 'Rejection reason is required' });
    }

    const trackedDriverFields = ['approvalStatus', 'status', 'rejectionReason', 'verificationNotes'];
    const staffUser = req.admin ? (req.admin.username || req.admin.fullName || 'staff') : 'staff';

    if (!isDb()) {
      const vendor = mockVendors.find(v => String(v._id) === String(req.params.id));
      if (!vendor) return res.status(404).json({ success: false, message: 'Vendor not found' });
      const driver = vendor.drivers.find(d => String(d._id) === String(req.params.driverId));
      if (!driver) return res.status(404).json({ success: false, message: 'Driver not found' });

      const beforeSnap = snapshotDriver(driver);
      if (req.body.verificationNotes !== undefined) {
        driver.verificationNotes = String(req.body.verificationNotes || '').trim();
      }
      driver.approvalStatus = 'REJECTED';
      driver.status = false;
      driver.rejectedBy = staffUser;
      driver.rejectedAt = new Date();
      driver.rejectionReason = reason;
      vendor.updatedAt = new Date();

      const afterSnap = snapshotDriver(driver);
      const { oldValues, newValues } = diffFields(beforeSnap, afterSnap, trackedDriverFields);

      await logAudit({
        req,
        action: 'REJECT_DRIVER',
        entityType: 'DRIVER',
        entityId: driver._id,
        entityName: `${driver.driverName} (${driver.phone})`,
        summary: `Rejected driver ${driver.driverName} under ${vendor.vendorName}: ${reason}`,
        details: { vendorId: vendor._id, vendorName: vendor.vendorName, rejectedBy: staffUser, rejectionReason: reason, oldValues, newValues }
      });

      return res.json({
        success: true,
        message: `Driver ${driver.driverName} rejected`,
        data: { ...driver, vendorId: vendor._id, vendorName: vendor.vendorName }
      });
    }

    const vendor = await Vendor.findById(req.params.id);
    if (!vendor) return res.status(404).json({ success: false, message: 'Vendor not found' });

    const driver = vendor.drivers.id(req.params.driverId);
    if (!driver) return res.status(404).json({ success: false, message: 'Driver not found' });

    const beforeSnap = snapshotDriver(driver.toObject());
    if (req.body.verificationNotes !== undefined) {
      driver.verificationNotes = String(req.body.verificationNotes || '').trim();
    }
    driver.approvalStatus = 'REJECTED';
    driver.status = false;
    driver.rejectedBy = staffUser;
    driver.rejectedAt = new Date();
    driver.rejectionReason = reason;

    await vendor.save();
    const afterSnap = snapshotDriver(driver.toObject());
    const { oldValues, newValues } = diffFields(beforeSnap, afterSnap, trackedDriverFields);

    await logAudit({
      req,
      action: 'REJECT_DRIVER',
      entityType: 'DRIVER',
      entityId: driver._id,
      entityName: `${driver.driverName} (${driver.phone})`,
      summary: `Rejected driver ${driver.driverName} under ${vendor.vendorName}: ${reason}`,
      details: { vendorId: vendor._id, vendorName: vendor.vendorName, rejectedBy: staffUser, rejectionReason: reason, oldValues, newValues }
    });

    res.json({
      success: true,
      message: `Driver ${driver.driverName} rejected`,
      data: { ...driver.toObject(), vendorId: vendor._id, vendorName: vendor.vendorName }
    });
  } catch (err) {
    console.error('Error rejecting driver:', err);
    res.status(500).json({ success: false, message: err.message });
  }
});

router.delete('/vendors/:id/drivers/:driverId', protect, requireAdmin, async (req, res) => {
  try {
    if (!isDb()) {
      const vendor = mockVendors.find(v => String(v._id) === String(req.params.id));
      if (!vendor) return res.status(404).json({ success: false, message: 'Vendor not found' });
      const idx = vendor.drivers.findIndex(d => String(d._id) === String(req.params.driverId));
      if (idx === -1) return res.status(404).json({ success: false, message: 'Driver not found' });
      const dName = vendor.drivers[idx].driverName;
      vendor.drivers.splice(idx, 1);

      await logAudit({
        req,
        action: 'DELETE_DRIVER',
        entityType: 'DRIVER',
        entityId: req.params.driverId,
        entityName: `${dName} under ${vendor.vendorName}`,
        details: { vendorId: vendor._id }
      });

      return res.json({ success: true, message: 'Driver removed successfully' });
    }

    const vendor = await Vendor.findById(req.params.id);
    if (!vendor) return res.status(404).json({ success: false, message: 'Vendor not found' });

    const driver = vendor.drivers.id(req.params.driverId);
    if (!driver) return res.status(404).json({ success: false, message: 'Driver not found' });

    const dName = driver.driverName;
    vendor.drivers.pull(req.params.driverId);
    await vendor.save();

    await logAudit({
      req,
      action: 'DELETE_DRIVER',
      entityType: 'DRIVER',
      entityId: req.params.driverId,
      entityName: `${dName} under ${vendor.vendorName}`,
      details: { vendorId: vendor._id }
    });

    res.json({ success: true, message: 'Driver removed successfully' });
  } catch (err) {
    console.error('Error deleting driver:', err);
    res.status(500).json({ success: false, message: err.message });
  }
});

// =========================================================================
// 5. BOOKINGS & DISPATCH CHART MODULE
// =========================================================================

// Helper: Get next sequence number from broker profile
async function getNextDutySlipSequence() {
  if (!isDb()) {
    const seq = mockBrokerProfile.dutySlipNextSequence || 73426;
    mockBrokerProfile.dutySlipNextSequence = seq + 1;
    return String(seq);
  }
  let profile = await BrokerProfile.findOne();
  if (!profile) profile = await BrokerProfile.create({});
  const seq = profile.dutySlipNextSequence || 73426;
  profile.dutySlipNextSequence = seq + 1;
  await profile.save();
  return String(seq);
}

// Helper: Check non-blocking warnings (overlaps and document expiry)
async function checkBookingWarnings(booking, currentBookingId = null) {
  const warnings = [];
  const targetDateStr = booking.travelDate ? new Date(booking.travelDate).toISOString().split('T')[0] : null;

  // 1. Overlapping booking check
  if (targetDateStr) {
    let existingBookings = [];
    if (!isDb()) {
      existingBookings = mockBookings.filter(b =>
        String(b._id) !== String(currentBookingId) &&
        b.status !== 'STATUS_CANCEL' &&
        b.travelDate &&
        new Date(b.travelDate).toISOString().split('T')[0] === targetDateStr
      );
    } else {
      const start = new Date(targetDateStr);
      const end = new Date(start.getTime() + 24 * 60 * 60 * 1000);
      existingBookings = await AggregatorBooking.find({
        _id: { $ne: currentBookingId },
        status: { $ne: 'STATUS_CANCEL' },
        travelDate: { $gte: start, $lt: end }
      });
    }

    if (booking.vehicleNumber) {
      const vMatch = existingBookings.find(b => (b.vehicleNumber || '').toUpperCase() === booking.vehicleNumber.toUpperCase());
      if (vMatch) {
        warnings.push(`Notice: Vehicle ${booking.vehicleNumber} is already plotted on another booking (#${vMatch.bookingNo || vMatch.dutySlipNo}) on this date.`);
      }
    }

    if (booking.driverName) {
      const dMatch = existingBookings.find(b => (b.driverName || '').toLowerCase() === booking.driverName.toLowerCase());
      if (dMatch) {
        warnings.push(`Notice: Driver ${booking.driverName} is already assigned on another booking (#${dMatch.bookingNo || dMatch.dutySlipNo}) on this date.`);
      }
    }
  }

  // 2. Document expiry check
  if (booking.vendorId || booking.vendorName) {
    let vendor = null;
    if (!isDb()) {
      vendor = mockVendors.find(v => String(v._id) === String(booking.vendorId) || v.vendorName === booking.vendorName);
    } else {
      vendor = await findVendorDoc(booking.vendorId, booking.vendorName);
    }

    if (vendor) {
      if (booking.vehicleNumber) {
        const veh = (vendor.vehicles || []).find(v => (v.registrationNumber || '').toUpperCase() === booking.vehicleNumber.toUpperCase());
        if (veh) {
          ['insuranceExpiryDate', 'fitnessExpiryDate', 'permitExpiryDate'].forEach(f => {
            const exp = getExpiryStatus(veh[f]);
            if (exp && exp.level === 'red') {
              warnings.push(`Warning: Vehicle ${veh.registrationNumber} has an EXPIRED ${f.replace('ExpiryDate', '')}!`);
            } else if (exp && exp.level === 'amber') {
              warnings.push(`Alert: Vehicle ${veh.registrationNumber} ${f.replace('ExpiryDate', '')} is expiring in ${exp.days} days.`);
            }
          });
        }
      }

      if (booking.driverName) {
        const drv = (vendor.drivers || []).find(d => (d.driverName || '').toLowerCase() === booking.driverName.toLowerCase());
        if (drv && drv.licenseExpiryDate) {
          const exp = getExpiryStatus(drv.licenseExpiryDate);
          if (exp && exp.level === 'red') {
            warnings.push(`Warning: Driver ${drv.driverName} has an EXPIRED Driving License!`);
          } else if (exp && exp.level === 'amber') {
            warnings.push(`Alert: Driver ${drv.driverName}'s Driving License expires in ${exp.days} days.`);
          }
        }
      }
    }
  }

  return warnings;
}

/**
 * @route   GET /api/aggregator/bookings
 * @desc    Get all corporate bookings with filters (Status, Date range, Client, Location, Search)
 * @access  Protected
 */
router.get('/bookings', protect, async (req, res) => {
  try {
    const { status, fromDate, toDate, clientId, location, search } = req.query;

    if (!isDb()) {
      let list = [...mockBookings];

      if (status && status !== 'ALL') {
        const statuses = status.split(',').map(s => s.trim().toUpperCase());
        list = list.filter(b => statuses.includes((b.status || '').toUpperCase()));
      }

      if (fromDate) {
        const from = new Date(fromDate);
        list = list.filter(b => b.travelDate && new Date(b.travelDate) >= from);
      }
      if (toDate) {
        const to = new Date(toDate);
        to.setHours(23, 59, 59, 999);
        list = list.filter(b => b.travelDate && new Date(b.travelDate) <= to);
      }

      if (clientId && clientId !== 'ALL') {
        list = list.filter(b => String(b.clientId) === String(clientId) || b.clientName === clientId);
      }

      if (location && location !== 'ALL') {
        list = list.filter(b => (b.location || '').toLowerCase() === location.toLowerCase());
      }

      if (search) {
        const s = search.toLowerCase();
        list = list.filter(b =>
          (b.bookingNo || '').toLowerCase().includes(s) ||
          (b.dutySlipNo || '').toLowerCase().includes(s) ||
          (b.clientName || '').toLowerCase().includes(s) ||
          (b.guestName || '').toLowerCase().includes(s) ||
          (b.vehicleNumber || '').toLowerCase().includes(s) ||
          (b.driverName || '').toLowerCase().includes(s) ||
          (b.vehicleType || '').toLowerCase().includes(s) ||
          (b.packageType || '').toLowerCase().includes(s)
        );
      }

      // Sort newest travel date first
      list.sort((a, b) => new Date(b.travelDate || 0) - new Date(a.travelDate || 0));
      return res.json({ success: true, count: list.length, data: list });
    }

    const conditions = [];

    if (status && status !== 'ALL') {
      const statuses = status.split(',').map(s => s.trim().toUpperCase());
      conditions.push({ status: { $in: statuses } });
    }

    if (fromDate || toDate) {
      const dateFilter = {};
      if (fromDate) dateFilter.$gte = new Date(fromDate);
      if (toDate) {
        const to = new Date(toDate);
        to.setHours(23, 59, 59, 999);
        dateFilter.$lte = to;
      }
      conditions.push({ travelDate: dateFilter });
    }

    if (clientId && clientId !== 'ALL') {
      conditions.push({ $or: [{ clientId }, { clientName: clientId }] });
    }

    if (location && location !== 'ALL') {
      conditions.push({ location: { $regex: location, $options: 'i' } });
    }

    if (search) {
      conditions.push({
        $or: [
          { bookingNo: { $regex: search, $options: 'i' } },
          { dutySlipNo: { $regex: search, $options: 'i' } },
          { clientName: { $regex: search, $options: 'i' } },
          { guestName: { $regex: search, $options: 'i' } },
          { vehicleNumber: { $regex: search, $options: 'i' } },
          { driverName: { $regex: search, $options: 'i' } },
          { vehicleType: { $regex: search, $options: 'i' } },
          { packageType: { $regex: search, $options: 'i' } }
        ]
      });
    }

    const query = conditions.length > 0 ? { $and: conditions } : {};
    const bookings = await AggregatorBooking.find(query).sort({ travelDate: -1, createdAt: -1 });
    res.json({ success: true, count: bookings.length, data: bookings });
  } catch (err) {
    console.error('Error fetching bookings:', err);
    res.status(500).json({ success: false, message: err.message });
  }
});

/**
 * @route   GET /api/aggregator/bookings/:id
 * @desc    Get single corporate booking detail
 * @access  Protected
 */
router.get('/bookings/:id', protect, async (req, res) => {
  try {
    if (!isDb()) {
      const b = mockBookings.find(x => String(x._id) === String(req.params.id) || x.bookingNo === String(req.params.id) || x.dutySlipNo === String(req.params.id));
      if (!b) return res.status(404).json({ success: false, message: 'Booking not found' });
      return res.json({ success: true, data: b });
    }

    const booking = await findBookingDoc(req.params.id);
    if (!booking) return res.status(404).json({ success: false, message: 'Booking not found' });
    res.json({ success: true, data: booking });
  } catch (err) {
    console.error('Error fetching booking:', err);
    res.status(500).json({ success: false, message: err.message });
  }
});

const TRACKED_POST_REVERT_FIELDS = [
  { key: 'garageOutKm', nested: 'dutyCloseReadings', label: 'Garage Out KM' },
  { key: 'garageOutTime', nested: 'dutyCloseReadings', label: 'Garage Out Time' },
  { key: 'reportingKm', nested: 'dutyCloseReadings', label: 'Reporting KM' },
  { key: 'reportingTime', nested: 'dutyCloseReadings', label: 'Start / Reporting Time' },
  { key: 'releasingKm', nested: 'dutyCloseReadings', label: 'Closing / Releasing KM' },
  { key: 'releasingTime', nested: 'dutyCloseReadings', label: 'End / Releasing Time' },
  { key: 'garageInKm', nested: 'dutyCloseReadings', label: 'Garage In KM' },
  { key: 'garageInTime', nested: 'dutyCloseReadings', label: 'Garage In Time' },
  { key: 'totalKms', nested: 'dutyCloseReadings', label: 'Total KMs' },
  { key: 'totalHours', nested: 'dutyCloseReadings', label: 'Total Hours' },
  { key: 'totalDays', nested: 'dutyCloseReadings', label: 'Total Days' },
  { key: 'totalNights', nested: 'dutyCloseReadings', label: 'Total Nights' },
  { key: 'driverAllowance', nested: 'dutyCloseReadings', label: 'Driver Allowance (₹)' },
  { key: 'lateNightCharges', nested: 'dutyCloseReadings', label: 'Night Charges (₹)' },
  { key: 'permitCharges', nested: 'dutyCloseReadings', label: 'Permit Charges (₹)' },
  { key: 'fuelSurcharge', nested: 'dutyCloseReadings', label: 'Fuel Surcharge (₹)' },
  { key: 'tollCharges', nested: 'dutyCloseReadings', label: 'Tolls (₹)' },
  { key: 'parkingCharges', nested: 'dutyCloseReadings', label: 'Parking (₹)' },
  { key: 'vehicleType', label: 'Vehicle Type' },
  { key: 'vehicleSeatingCapacity', label: 'Bus Seating Capacity' },
  { key: 'packageType', label: 'Package Type' },
  { key: 'packageRate', label: 'Package Rate' },
  { key: 'vendorPackage', label: 'Vendor Package' },
  { key: 'vendorRate', label: 'Vendor Rate' },
  { key: 'vendorFixRate', label: 'Vendor Fix Rate (₹)' },
  { key: 'vendorKmRate', label: 'Vendor KM Rate (₹/km)' }
];

function captureBookingDiffSnapshot(b) {
  const rd = b.dutyCloseReadings && b.dutyCloseReadings.toObject ? b.dutyCloseReadings.toObject() : (b.dutyCloseReadings || {});
  return {
    dutyCloseReadings: { ...rd },
    vehicleType: b.vehicleType || '',
    vehicleSeatingCapacity: b.vehicleSeatingCapacity ?? null,
    packageType: b.packageType || '',
    packageRate: b.packageRate || '',
    vendorPackage: b.vendorPackage || '',
    vendorRate: b.vendorRate || '',
    vendorFixRate: Number(b.vendorFixRate || 0),
    vendorKmRate: Number(b.vendorKmRate || 0),
    invoiceTotal: Number((b.invoiceDetails && b.invoiceDetails.grandTotal) || 0)
  };
}

function computePostRevertDiffs(beforeSnap = {}, afterBooking = {}, changedBy = 'admin', changedByRole = 'ADMIN', newInvoiceTotal = null) {
  const afterSnap = captureBookingDiffSnapshot(afterBooking);
  const now = new Date();
  const diffs = [];

  TRACKED_POST_REVERT_FIELDS.forEach(spec => {
    const oldRaw = spec.nested
      ? ((beforeSnap[spec.nested] || {})[spec.key])
      : beforeSnap[spec.key];
    const newRaw = spec.nested
      ? ((afterSnap[spec.nested] || {})[spec.key])
      : afterSnap[spec.key];

    const normOld = (oldRaw === undefined || oldRaw === null) ? '' : String(oldRaw).trim();
    const normNew = (newRaw === undefined || newRaw === null) ? '' : String(newRaw).trim();
    if (normOld !== normNew) {
      diffs.push({
        field: spec.nested ? `${spec.nested}.${spec.key}` : spec.key,
        label: spec.label,
        oldValue: oldRaw ?? '',
        newValue: newRaw ?? '',
        changedBy,
        changedByRole,
        changedAt: now
      });
    }
  });

  if (newInvoiceTotal !== null && newInvoiceTotal !== undefined) {
    const prevTot = Number(beforeSnap.invoiceTotal || 0);
    const nextTot = Number(newInvoiceTotal || 0);
    if (prevTot !== nextTot) {
      diffs.push({
        field: 'invoiceDetails.grandTotal',
        label: 'Final Invoice Amount (₹)',
        oldValue: prevTot,
        newValue: nextTot,
        changedBy,
        changedByRole,
        changedAt: now
      });
    }
  }

  return diffs;
}

function normalizeBookingVehicleAndRate(payload, existing = {}) {
  const out = { ...payload };
  const rawType = payload.vehicleType !== undefined ? String(payload.vehicleType || '').trim() : String(existing.vehicleType || '').trim();

  // Support legacy "Bus - 16 Seater" strings or clean "Bus" + seating capacity
  const legacyBusMatch = rawType.match(/^bus\s*-\s*(\d+)\s*seater/i);
  if (legacyBusMatch) {
    out.vehicleType = 'Bus';
    if (out.vehicleSeatingCapacity === undefined || out.vehicleSeatingCapacity === null || out.vehicleSeatingCapacity === '') {
      out.vehicleSeatingCapacity = Number(legacyBusMatch[1]);
    }
  } else if (rawType.toLowerCase() === 'bus') {
    out.vehicleType = 'Bus';
  }

  const finalType = out.vehicleType !== undefined ? out.vehicleType : rawType;
  if (finalType === 'Bus') {
    const rawSeats = out.vehicleSeatingCapacity !== undefined ? out.vehicleSeatingCapacity : existing.vehicleSeatingCapacity;
    if (rawSeats !== undefined && rawSeats !== null && rawSeats !== '') {
      const n = Number(rawSeats);
      if (!Number.isInteger(n) || n < 13 || n > 50) {
        return { error: 'Bus seating capacity must be an integer between 13 and 50' };
      }
      out.vehicleSeatingCapacity = n;
    } else if (payload.vehicleType === 'Bus' && out.vehicleSeatingCapacity === undefined) {
      out.vehicleSeatingCapacity = null;
    }
  } else if (payload.vehicleType !== undefined) {
    // Non-bus cab type clears Bus seaters
    out.vehicleSeatingCapacity = null;
  }

  if (payload.packageRate !== undefined) {
    out.packageRate = String(payload.packageRate || '').trim();
    const parsed = parseFlexibleRateString(out.packageRate);
    if (parsed) {
      const mergedBase = {
        ...(existing.packageRates || {}),
        ...(payload.packageRates || {})
      };
      // If switching a PER_KM template (e.g. OUTSTATION) to a flat/fixed rupee quote, don't carry old perKmRate into extra KMs
      if (mergedBase.pricingMode === 'PER_KM' && parsed.pricingMode === 'FIXED_PLUS_EXTRAS') {
        mergedBase.perKmRate = 0;
        mergedBase.baseHours = 0;
        mergedBase.baseKms = 0;
        mergedBase.extraHourRate = 0;
      }
      out.packageRates = {
        ...mergedBase,
        ...parsed
      };
    }
  }

  if (payload.vendorRate !== undefined) {
    out.vendorRate = String(payload.vendorRate || '').trim();
    const parsedV = parseFlexibleRateString(out.vendorRate);
    if (parsedV) {
      if (parsedV.pricingMode === 'PER_KM') {
        if (payload.vendorKmRate === undefined) out.vendorKmRate = parsedV.perKmRate;
        if (payload.vendorFixRate === undefined) out.vendorFixRate = 0;
      } else if (parsedV.basePackageRate !== undefined) {
        if (payload.vendorFixRate === undefined) out.vendorFixRate = parsedV.basePackageRate;
      }
    }
  }

  return { data: out };
}

/**
 * @route   POST /api/aggregator/bookings
 * @desc    Create new booking (supports partial WhatsApp/phone details, auto status)
 * @access  Protected
 */
router.post('/bookings', protect, async (req, res) => {
  try {
    const normRes = normalizeBookingVehicleAndRate(req.body || {});
    if (normRes.error) {
      return res.status(400).json({ success: false, message: normRes.error });
    }
    const payload = normRes.data;
    delete payload._id;

    // Sequence allocation
    let dutySlipNo = payload.dutySlipNo || payload.bookingNo;
    if (!dutySlipNo || String(dutySlipNo).trim() === '' || String(dutySlipNo).trim().toUpperCase() === 'AUTO') {
      dutySlipNo = await getNextDutySlipSequence();
    }
    const bookingNo = dutySlipNo;

    // Auto-detect whether timing is present: true if repHours or reqTime is filled
    const hasTiming = Boolean(
      (payload.reqTime && String(payload.reqTime).trim().length > 0 && String(payload.reqTime).trim() !== ':') ||
      (payload.repHours && String(payload.repHours).trim().length > 0)
    );
    payload.noTiming = !hasTiming;

    // Auto status computation if not manually set
    let computedStatus = payload.status;
    let isManualStatus = Boolean(payload.isManualStatus);

    if (!isManualStatus || !computedStatus) {
      computedStatus = computeBookingStatus({ ...payload, dutySlipNo, bookingNo });
      isManualStatus = false;
    }

    const username = req.admin ? (req.admin.username || 'admin') : 'admin';
    const userRole = req.admin ? String(req.admin.role || 'ADMIN').toUpperCase() : 'ADMIN';

    const bookingData = {
      ...payload,
      bookingNo,
      dutySlipNo,
      status: computedStatus,
      isManualStatus,
      createdBy: username,
      createdByRole: userRole,
      updatedBy: username,
      createdAt: new Date(),
      updatedAt: new Date()
    };
    delete bookingData._id;

    // Guard: Do not allow assigning Pending Verification / Rejected / Inactive registered drivers
    const assignErr = await validateDriverAssignable(bookingData);
    if (assignErr) {
      return res.status(400).json({ success: false, message: assignErr });
    }

    // Check non-blocking warnings
    const warnings = await checkBookingWarnings(bookingData);

    if (!isDb()) {
      const newB = { ...bookingData, _id: 'mock_bk_' + bookingNo };
      mockBookings.unshift(newB);

      await logAudit({
        req,
        action: 'CREATE_BOOKING',
        entityType: 'BOOKING',
        entityId: newB._id,
        entityName: `Booking #${bookingNo} (${newB.clientName || 'Partial'})`,
        details: {
          status: newB.status,
          guest: newB.guestName,
          vehicleType: newB.vehicleType,
          vehicleSeatingCapacity: newB.vehicleSeatingCapacity,
          packageType: newB.packageType,
          packageRate: newB.packageRate,
          vendorPackage: newB.vendorPackage,
          vendorRate: newB.vendorRate,
          vehicle: newB.vehicleNumber,
          warnings
        }
      });

      return res.status(201).json({
        success: true,
        message: `Booking #${bookingNo} created successfully with status ${newB.status}`,
        data: newB,
        warnings
      });
    }

    const newBooking = new AggregatorBooking(bookingData);
    await newBooking.save();

    await logAudit({
      req,
      action: 'CREATE_BOOKING',
      entityType: 'BOOKING',
      entityId: newBooking._id,
      entityName: `Booking #${bookingNo} (${newBooking.clientName || 'Partial'})`,
      details: {
        status: newBooking.status,
        guest: newBooking.guestName,
        vehicleType: newBooking.vehicleType,
        vehicleSeatingCapacity: newBooking.vehicleSeatingCapacity,
        packageType: newBooking.packageType,
        packageRate: newBooking.packageRate,
        vendorPackage: newBooking.vendorPackage,
        vendorRate: newBooking.vendorRate,
        vehicle: newBooking.vehicleNumber,
        warnings
      }
    });

    res.status(201).json({
      success: true,
      message: `Booking #${bookingNo} created successfully with status ${newBooking.status}`,
      data: newBooking,
      warnings
    });
  } catch (err) {
    console.error('Error creating booking:', err);
    res.status(500).json({ success: false, message: err.message });
  }
});

/**
 * @route   PUT /api/aggregator/bookings/:id
 * @desc    Update booking details or plotting
 * @access  Protected
 */
router.put('/bookings/:id', protect, async (req, res) => {
  try {
    if (!req.params.id || req.params.id === 'AUTO') {
      return res.status(400).json({ success: false, message: 'Invalid booking ID "AUTO". Use POST /api/aggregator/bookings to create a new booking.' });
    }
    const rawBody = { ...(req.body || {}) };
    delete rawBody._id;
    const username = req.admin ? (req.admin.username || 'admin') : 'admin';

    const buildRateAuditDiff = (beforeObj, afterObj) => {
      const fields = ['vehicleType', 'vehicleSeatingCapacity', 'packageType', 'packageRate', 'vendorPackage', 'vendorRate', 'vendorFixRate', 'vendorKmRate'];
      const oldValues = {};
      const newValues = {};
      let rateChanged = false;
      fields.forEach(f => {
        const a = beforeObj[f] ?? null;
        const bVal = afterObj[f] ?? null;
        if (String(a ?? '') !== String(bVal ?? '')) {
          oldValues[f] = a;
          newValues[f] = bVal;
          if (['packageRate', 'packageType', 'vendorRate', 'vendorPackage', 'vendorFixRate', 'vendorKmRate'].includes(f)) {
            rateChanged = true;
          }
        }
      });
      const br = beforeObj.packageRates || {};
      const ar = afterObj.packageRates || {};
      ['pricingMode', 'basePackageRate', 'perKmRate', 'baseHours', 'baseKms', 'extraHourRate'].forEach(k => {
        if (String(br[k] ?? '') !== String(ar[k] ?? '')) {
          oldValues[`packageRates.${k}`] = br[k] ?? null;
          newValues[`packageRates.${k}`] = ar[k] ?? null;
          rateChanged = true;
        }
      });
      return { hasAny: Object.keys(newValues).length > 0, rateChanged, oldValues, newValues };
    };

    if (!isDb()) {
      const rawId = String(req.params.id).replace('mock_bk_', '');
      const b = mockBookings.find(x => 
        String(x._id) === String(req.params.id) || 
        String(x.bookingNo) === String(req.params.id) ||
        String(x.dutySlipNo) === String(req.params.id) ||
        String(x.bookingNo) === rawId ||
        String(x._id).replace('mock_bk_', '') === rawId
      );
      if (!b) return res.status(404).json({ success: false, message: 'Booking not found' });

      const normRes = normalizeBookingVehicleAndRate(rawBody, b);
      if (normRes.error) {
        return res.status(400).json({ success: false, message: normRes.error });
      }
      const payload = normRes.data;

      // Guard: Do not allow assigning Pending Verification / Rejected / Inactive registered drivers
      const candidateBooking = { ...b, ...payload };
      const assignErr = await validateDriverAssignable(candidateBooking);
      if (assignErr) {
        return res.status(400).json({ success: false, message: assignErr });
      }

      const beforeSnapshot = {
        vehicleType: b.vehicleType,
        vehicleSeatingCapacity: b.vehicleSeatingCapacity,
        packageType: b.packageType,
        packageRate: b.packageRate,
        packageRates: b.packageRates ? { ...b.packageRates } : {},
        vendorPackage: b.vendorPackage,
        vendorRate: b.vendorRate,
        vendorFixRate: b.vendorFixRate,
        vendorKmRate: b.vendorKmRate
      };
      const beforeFullSnap = captureBookingDiffSnapshot(b);

      // Apply changes
      Object.assign(b, payload);
      b.updatedBy = username;
      b.updatedAt = new Date();

      if (payload.repHours !== undefined || payload.reqTime !== undefined) {
        const hasTiming = Boolean(
          (b.reqTime && String(b.reqTime).trim().length > 0 && String(b.reqTime).trim() !== ':') ||
          (b.repHours && String(b.repHours).trim().length > 0)
        );
        b.noTiming = !hasTiming;
      }

      // Check if status should be auto-recomputed
      if (payload.resetToAuto === true || !b.isManualStatus) {
        b.status = computeBookingStatus(b);
        b.isManualStatus = false;
      }

      const warnings = await checkBookingWarnings(b, b._id);
      const editDiff = buildRateAuditDiff(beforeSnapshot, b);

      // Track field-level Before/After edits if booking was previously reverted
      const userRole = req.admin ? String(req.admin.role || 'ADMIN').toUpperCase() : 'ADMIN';
      if (b.has_been_reverted) {
        const postRevertDiffs = computePostRevertDiffs(beforeFullSnap, b, username, userRole);
        if (postRevertDiffs.length > 0) {
          if (!Array.isArray(b.revertHistory)) b.revertHistory = [];
          const lastRev = b.revertHistory[b.revertHistory.length - 1];
          if (lastRev) {
            if (!Array.isArray(lastRev.postRevertEdits)) lastRev.postRevertEdits = [];
            lastRev.postRevertEdits.push(...postRevertDiffs);
          }
          await logAudit({
            req,
            action: 'POST_REVERT_EDIT',
            action_type: 'POST_REVERT_EDIT',
            entityType: 'BOOKING',
            entityId: b.dutySlipNo || b.bookingNo || b._id,
            entityName: `Booking #${b.bookingNo} (${b.clientName})`,
            summary: `Post-revert edit on #${b.bookingNo}: ${postRevertDiffs.map(d => `${d.label}: ${d.oldValue} → ${d.newValue}`).join(', ')}`,
            details: { bookingNo: b.bookingNo, revertCount: b.revert_count, diffs: postRevertDiffs }
          });
        }
      }

      await logAudit({
        req,
        action: 'UPDATE_BOOKING',
        entityType: 'BOOKING',
        entityId: b._id,
        entityName: `Booking #${b.bookingNo} (${b.clientName})`,
        details: {
          status: b.status,
          vehicle: b.vehicleNumber,
          driver: b.driverName,
          changes: editDiff.hasAny ? { oldValues: editDiff.oldValues, newValues: editDiff.newValues } : undefined,
          warnings
        }
      });

      if (editDiff.rateChanged) {
        await logAudit({
          req,
          action: 'UPDATE_BOOKING_RATES',
          entityType: 'BOOKING',
          entityId: b._id,
          entityName: `Booking #${b.bookingNo} (${b.clientName})`,
          summary: `Updated booking package/rate for #${b.bookingNo}: ${b.packageType || ''} (${b.packageRate || ''})`,
          details: { oldValues: editDiff.oldValues, newValues: editDiff.newValues }
        });
      }

      return res.json({
        success: true,
        message: `Booking #${b.bookingNo} updated successfully (Status: ${b.status})`,
        data: b,
        warnings
      });
    }

    const booking = await findBookingDoc(req.params.id);
    if (!booking) return res.status(404).json({ success: false, message: 'Booking not found' });

    const bookingObj = booking.toObject();
    const normRes = normalizeBookingVehicleAndRate(rawBody, bookingObj);
    if (normRes.error) {
      return res.status(400).json({ success: false, message: normRes.error });
    }
    const payload = normRes.data;

    const candidateBooking = { ...bookingObj, ...payload };
    const assignErr = await validateDriverAssignable(candidateBooking);
    if (assignErr) {
      return res.status(400).json({ success: false, message: assignErr });
    }

    const beforeSnapshot = {
      vehicleType: booking.vehicleType,
      vehicleSeatingCapacity: booking.vehicleSeatingCapacity,
      packageType: booking.packageType,
      packageRate: booking.packageRate,
      packageRates: booking.packageRates && booking.packageRates.toObject ? booking.packageRates.toObject() : { ...(booking.packageRates || {}) },
      vendorPackage: booking.vendorPackage,
      vendorRate: booking.vendorRate,
      vendorFixRate: booking.vendorFixRate,
      vendorKmRate: booking.vendorKmRate
    };
    const beforeFullSnap = captureBookingDiffSnapshot(bookingObj);

    Object.assign(booking, payload);
    booking.updatedBy = username;

    if (payload.repHours !== undefined || payload.reqTime !== undefined) {
      const hasTiming = Boolean(
        (booking.reqTime && String(booking.reqTime).trim().length > 0 && String(booking.reqTime).trim() !== ':') ||
        (booking.repHours && String(booking.repHours).trim().length > 0)
      );
      booking.noTiming = !hasTiming;
    }

    if (payload.resetToAuto === true || !booking.isManualStatus) {
      booking.status = computeBookingStatus(booking);
      booking.isManualStatus = false;
    }

    const userRole = req.admin ? String(req.admin.role || 'ADMIN').toUpperCase() : 'ADMIN';
    let postRevertDiffs = [];
    if (booking.has_been_reverted) {
      postRevertDiffs = computePostRevertDiffs(beforeFullSnap, booking.toObject(), username, userRole);
      if (postRevertDiffs.length > 0) {
        if (!Array.isArray(booking.revertHistory)) booking.revertHistory = [];
        const lastRev = booking.revertHistory[booking.revertHistory.length - 1];
        if (lastRev) {
          if (!Array.isArray(lastRev.postRevertEdits)) lastRev.postRevertEdits = [];
          lastRev.postRevertEdits.push(...postRevertDiffs);
        }
      }
    }

    await booking.save();
    const warnings = await checkBookingWarnings(booking, booking._id);
    const editDiff = buildRateAuditDiff(beforeSnapshot, booking.toObject());

    if (postRevertDiffs.length > 0) {
      await logAudit({
        req,
        action: 'POST_REVERT_EDIT',
        action_type: 'POST_REVERT_EDIT',
        entityType: 'BOOKING',
        entityId: booking.dutySlipNo || booking.bookingNo || booking._id,
        entityName: `Booking #${booking.bookingNo} (${booking.clientName})`,
        summary: `Post-revert edit on #${booking.bookingNo}: ${postRevertDiffs.map(d => `${d.label}: ${d.oldValue} → ${d.newValue}`).join(', ')}`,
        details: { bookingNo: booking.bookingNo, revertCount: booking.revert_count, diffs: postRevertDiffs }
      });
    }

    await logAudit({
      req,
      action: 'UPDATE_BOOKING',
      entityType: 'BOOKING',
      entityId: booking._id,
      entityName: `Booking #${booking.bookingNo} (${booking.clientName})`,
      details: {
        status: booking.status,
        vehicle: booking.vehicleNumber,
        driver: booking.driverName,
        changes: editDiff.hasAny ? { oldValues: editDiff.oldValues, newValues: editDiff.newValues } : undefined,
        warnings
      }
    });

    if (editDiff.rateChanged) {
      await logAudit({
        req,
        action: 'UPDATE_BOOKING_RATES',
        entityType: 'BOOKING',
        entityId: booking._id,
        entityName: `Booking #${booking.bookingNo} (${booking.clientName})`,
        summary: `Updated booking package/rate for #${booking.bookingNo}: ${booking.packageType || ''} (${booking.packageRate || ''})`,
        details: { oldValues: editDiff.oldValues, newValues: editDiff.newValues }
      });
    }

    res.json({
      success: true,
      message: `Booking #${booking.bookingNo} updated successfully (Status: ${booking.status})`,
      data: booking,
      warnings
    });
  } catch (err) {
    console.error('Error updating booking:', err);
    res.status(500).json({ success: false, message: err.message });
  }
});

/**
 * @route   POST /api/aggregator/bookings/:id/cancel
 * @desc    Cancel booking (requires non-empty cancellation reason)
 * @access  Protected
 */
router.post('/bookings/:id/cancel', protect, async (req, res) => {
  try {
    const { cancelReason } = req.body;
    if (!cancelReason || cancelReason.trim().length === 0) {
      return res.status(400).json({ success: false, message: 'Cancellation reason is required' });
    }

    const username = req.admin ? (req.admin.username || 'admin') : 'admin';

    if (!isDb()) {
      const b = mockBookings.find(x => String(x._id) === String(req.params.id) || x.bookingNo === req.params.id);
      if (!b) return res.status(404).json({ success: false, message: 'Booking not found' });

      b.status = 'STATUS_CANCEL';
      b.isManualStatus = true;
      b.cancelReason = cancelReason.trim();
      b.updatedBy = username;
      b.updatedAt = new Date();

      await logAudit({
        req,
        action: 'CANCEL_BOOKING',
        entityType: 'BOOKING',
        entityId: b._id,
        entityName: `Booking #${b.bookingNo}`,
        details: { reason: b.cancelReason }
      });

      return res.json({ success: true, message: `Booking #${b.bookingNo} cancelled`, data: b });
    }

    const booking = await findBookingDoc(req.params.id);
    if (!booking) return res.status(404).json({ success: false, message: 'Booking not found' });

    booking.status = 'STATUS_CANCEL';
    booking.isManualStatus = true;
    booking.cancelReason = cancelReason.trim();
    booking.updatedBy = username;
    await booking.save();

    await logAudit({
      req,
      action: 'CANCEL_BOOKING',
      entityType: 'BOOKING',
      entityId: booking._id,
      entityName: `Booking #${booking.bookingNo}`,
      details: { reason: booking.cancelReason }
    });

    res.json({ success: true, message: `Booking #${booking.bookingNo} cancelled`, data: booking });
  } catch (err) {
    console.error('Error cancelling booking:', err);
    res.status(500).json({ success: false, message: err.message });
  }
});

/**
 * @route   POST /api/aggregator/bookings/:id/copy
 * @desc    Copy / Clone booking for repeat rides
 * @access  Protected
 */
router.post('/bookings/:id/copy', protect, async (req, res) => {
  try {
    const username = req.admin ? (req.admin.username || 'admin') : 'admin';
    const nextSeq = await getNextDutySlipSequence();

    let source = null;
    if (!isDb()) {
      source = mockBookings.find(x => String(x._id) === String(req.params.id) || x.bookingNo === String(req.params.id) || x.dutySlipNo === String(req.params.id));
    } else {
      source = await findBookingDoc(req.params.id);
    }

    if (!source) return res.status(404).json({ success: false, message: 'Source booking not found' });

    const raw = typeof source.toObject === 'function' ? source.toObject() : { ...source };
    delete raw._id;
    delete raw.__v;

    // Reset status and progress on cloned ride
    raw.bookingNo = nextSeq;
    raw.dutySlipNo = nextSeq;
    raw.status = 'STATUS_NO';
    raw.isManualStatus = false;
    raw.cancelReason = '';
    raw.driverAccepted = false;
    raw.dutyStarted = false;
    raw.dutyClosed = false;
    raw.dutyCloseReadings = { totalKms: 0, totalHours: 0 };
    raw.dutySlipUploaded = false;
    raw.dutySlipFile = '';
    raw.dutySlipFileName = '';
    raw.isInvoiced = false;
    raw.invoiceDetails = {};
    raw.createdBy = username;
    raw.updatedBy = username;
    raw.createdAt = new Date();
    raw.updatedAt = new Date();

    // Recompute status for new copy
    raw.status = computeBookingStatus(raw);
    delete raw._id;

    if (!isDb()) {
      const cloned = { ...raw, _id: 'mock_bk_' + nextSeq };
      mockBookings.unshift(cloned);

      await logAudit({
        req,
        action: 'COPY_BOOKING',
        entityType: 'BOOKING',
        entityId: cloned._id,
        entityName: `Cloned #${nextSeq} from #${source.bookingNo}`,
        details: { originalBookingNo: source.bookingNo, newBookingNo: nextSeq }
      });

      return res.status(201).json({ success: true, message: `Booking copied as #${nextSeq}`, data: cloned });
    }

    const clonedBooking = new AggregatorBooking(raw);
    await clonedBooking.save();

    await logAudit({
      req,
      action: 'COPY_BOOKING',
      entityType: 'BOOKING',
      entityId: clonedBooking._id,
      entityName: `Cloned #${nextSeq} from #${source.bookingNo}`,
      details: { originalBookingNo: source.bookingNo, newBookingNo: nextSeq }
    });

    res.status(201).json({ success: true, message: `Booking copied as #${nextSeq}`, data: clonedBooking });
  } catch (err) {
    console.error('Error copying booking:', err);
    res.status(500).json({ success: false, message: err.message });
  }
});

/**
 * @route   POST /api/aggregator/bookings/:id/upload-duty-slip
 * @desc    Upload driver's returned paper duty slip (.jpg, .jpeg, .png, .pdf)
 * @access  Protected
 */
router.post('/bookings/:id/upload-duty-slip', protect, upload.single('dutySlip'), async (req, res) => {
  try {
    let fileData = '';
    let fileName = '';

    if (req.file) {
      const mime = req.file.mimetype;
      const base64 = req.file.buffer.toString('base64');
      fileData = `data:${mime};base64,${base64}`;
      fileName = req.file.originalname;
    } else if (req.body.fileData) {
      fileData = req.body.fileData;
      fileName = req.body.fileName || 'scanned_duty_slip.png';
    } else {
      return res.status(400).json({ success: false, message: 'Please select a duty slip image or PDF' });
    }

    const username = req.admin ? (req.admin.username || 'admin') : 'admin';

    if (!isDb()) {
      const b = mockBookings.find(x => String(x._id) === String(req.params.id) || x.bookingNo === req.params.id);
      if (!b) return res.status(404).json({ success: false, message: 'Booking not found' });

      b.dutySlipUploaded = true;
      b.dutySlipFile = fileData;
      b.dutySlipFileName = fileName;
      b.updatedBy = username;
      b.updatedAt = new Date();

      await logAudit({
        req,
        action: 'UPLOAD_DUTY_SLIP',
        entityType: 'BOOKING',
        entityId: b._id,
        entityName: `Duty Slip #${b.dutySlipNo}`,
        details: { fileName }
      });

      return res.json({ success: true, message: 'Duty slip uploaded successfully', data: b });
    }

    const booking = await findBookingDoc(req.params.id);
    if (!booking) return res.status(404).json({ success: false, message: 'Booking not found' });

    booking.dutySlipUploaded = true;
    booking.dutySlipFile = fileData;
    booking.dutySlipFileName = fileName;
    booking.updatedBy = username;
    await booking.save();

    await logAudit({
      req,
      action: 'UPLOAD_DUTY_SLIP',
      entityType: 'BOOKING',
      entityId: booking._id,
      entityName: `Duty Slip #${booking.dutySlipNo}`,
      details: { fileName }
    });

    res.json({ success: true, message: 'Duty slip uploaded successfully', data: booking });
  } catch (err) {
    console.error('Error uploading duty slip:', err);
    res.status(500).json({ success: false, message: err.message });
  }
});

/**
 * @route   POST /api/aggregator/bookings/:id/start-duty
 * @desc    Dispatcher manually starts duty after communicating with driver
 * @access  Protected
 */
router.post('/bookings/:id/start-duty', protect, async (req, res) => {
  try {
    const username = req.admin ? (req.admin.username || 'admin') : 'admin';
    let booking = null;

    if (!isDb()) {
      booking = mockBookings.find(x => 
        String(x._id) === String(req.params.id) || 
        String(x.bookingNo) === String(req.params.id) || 
        String(x.dutySlipNo) === String(req.params.id)
      );
      if (!booking) return res.status(404).json({ success: false, message: 'Booking not found' });

      booking.dutyStarted = true;
      if (req.body.driverAccepted !== undefined) {
        booking.driverAccepted = Boolean(req.body.driverAccepted);
      } else {
        booking.driverAccepted = true;
      }
      booking.dutyStartTime = req.body.dutyStartTime || new Date().toLocaleTimeString('en-IN', { hour: '2-digit', minute: '2-digit' });
      booking.status = computeBookingStatus(booking);
      booking.updatedBy = username;
      booking.updatedAt = new Date();

      await logAudit({
        req,
        action: 'DUTY_STARTED',
        action_type: 'DUTY_STARTED',
        entityType: 'BOOKING',
        entityId: booking._id,
        entityName: `Duty #${booking.dutySlipNo || booking.bookingNo}`,
        details: { status: booking.status, startedBy: username, dutyStartTime: booking.dutyStartTime }
      });

      return res.json({
        success: true,
        message: `Duty #${booking.dutySlipNo || booking.bookingNo} started successfully (Status: DR DUTY START)`,
        data: booking
      });
    }

    booking = await findBookingDoc(req.params.id);
    if (!booking) return res.status(404).json({ success: false, message: 'Booking not found' });

    booking.dutyStarted = true;
    if (req.body.driverAccepted !== undefined) {
      booking.driverAccepted = Boolean(req.body.driverAccepted);
    } else {
      booking.driverAccepted = true;
    }
    booking.dutyStartTime = req.body.dutyStartTime || new Date().toLocaleTimeString('en-IN', { hour: '2-digit', minute: '2-digit' });
    booking.status = computeBookingStatus(booking);
    booking.updatedBy = username;

    await booking.save();

    await logAudit({
      req,
      action: 'DUTY_STARTED',
      action_type: 'DUTY_STARTED',
      entityType: 'BOOKING',
      entityId: booking._id,
      entityName: `Duty #${booking.dutySlipNo || booking.bookingNo}`,
      details: { status: booking.status, startedBy: username, dutyStartTime: booking.dutyStartTime }
    });

    return res.json({
      success: true,
      message: `Duty #${booking.dutySlipNo || booking.bookingNo} started successfully (Status: DR DUTY START)`,
      data: booking
    });
  } catch (err) {
    console.error('Error starting duty:', err);
    res.status(500).json({ success: false, message: err.message });
  }
});

/**
 * @route   POST /api/aggregator/bookings/:id/close-duty
 * @desc    Enter returned duty figures, close duty, and AUTO-GENERATE TAX INVOICE WITH EXACT SAME NUMBER
 * @access  Protected
 */
router.post('/bookings/:id/close-duty', protect, async (req, res) => {
  try {
    const {
      garageOutKm,
      garageOutTime,
      reportingKm,
      reportingTime,
      releasingKm,
      releasingTime,
      garageInKm,
      garageInTime,
      totalKms,
      totalHours,
      totalDays,
      totalNights,
      driverAllowance,
      lateNightCharges,
      permitCharges,
      fuelSurcharge,
      tollCharges,
      parkingCharges,
      guestSignatureConfirmed
    } = req.body;

    const username = req.admin ? (req.admin.username || 'admin') : 'admin';

    // Retrieve booking, company, brokerProfile
    let booking = null;
    let company = null;
    let brokerProfile = null;

    if (!isDb()) {
      booking = mockBookings.find(x => String(x._id) === String(req.params.id) || x.bookingNo === String(req.params.id) || x.dutySlipNo === String(req.params.id));
      if (!booking) return res.status(404).json({ success: false, message: 'Booking not found' });

      company = findMockCompany(booking.clientId, booking.clientName);
      brokerProfile = mockBrokerProfile;
    } else {
      booking = await findBookingDoc(req.params.id);
      if (!booking) return res.status(404).json({ success: false, message: 'Booking not found' });

      company = await findCompanyDoc(booking.clientId, booking.clientName);
      brokerProfile = await BrokerProfile.findOne();
    }

    if (!company) company = {};
    if (!brokerProfile) brokerProfile = {};

    // Action rule: Close duty & generate invoice is only applicable when booking status is DR Duty Started
    const currentStatus = computeBookingStatus(booking);
    if (!booking.dutyStarted && currentStatus !== 'DR_DUTY_START' && currentStatus !== 'DR_DUTY_CLOSE' && !booking.isInvoiced) {
      return res.status(400).json({
        success: false,
        message: `Close Duty & Generate Invoice is only applicable when booking status is "DR Duty Started". Current status: ${currentStatus.replace(/_/g, ' ')}.`
      });
    }

    const hasReadingFields = !req.body.skipReadings && [
      garageOutKm, reportingKm, releasingKm, garageInKm,
      totalKms, totalHours, totalDays, totalNights,
      driverAllowance, lateNightCharges, permitCharges, fuelSurcharge, tollCharges, parkingCharges
    ].some(v => v !== undefined);

    booking.dutyClosed = true;
    booking.status = 'DR_DUTY_CLOSE';
    booking.updatedBy = username;

    const nowTs = new Date();
    const userRole = req.admin ? String(req.admin.role || 'ADMIN').toUpperCase() : 'ADMIN';
    let readings = booking.dutyCloseReadings || {};
    let invoiceData = null;
    let postRecloseDiffs = [];

    if (hasReadingFields) {
      // 1. Save duty close readings (when supplied directly via API)
      readings = {
        garageOutKm: Number(garageOutKm || 0),
        garageOutTime: garageOutTime || '',
        reportingKm: Number(reportingKm || 0),
        reportingTime: reportingTime || '',
        releasingKm: Number(releasingKm || 0),
        releasingTime: releasingTime || '',
        garageInKm: Number(garageInKm || 0),
        garageInTime: garageInTime || '',
        totalKms: Number(totalKms || 0),
        totalHours: Number(totalHours || 0),
        totalDays: Number(totalDays || 1),
        totalNights: Number(totalNights || 0),
        driverAllowance: Number(driverAllowance || 0),
        lateNightCharges: Number(lateNightCharges || 0),
        permitCharges: Number(permitCharges || 0),
        fuelSurcharge: Number(fuelSurcharge || 0),
        tollCharges: Number(tollCharges || 0),
        parkingCharges: Number(parkingCharges || 0),
        guestSignatureConfirmed: Boolean(guestSignatureConfirmed)
      };

      booking.dutyCloseReadings = readings;

      // 2. AUTO-GENERATE TAX INVOICE WITH EXACT SAME DUTY SLIP / BOOKING NUMBER
      invoiceData = calculateInvoiceForBooking(booking, company, brokerProfile);
      invoiceData.invoiceStatus = 'ACTIVE';
      booking.isInvoiced = true;
      booking.paymentStatus = booking.isPaid ? 'PAID' : 'INVOICED';
      booking.invoiceDetails = invoiceData;

      if (!booking.slipClosedBy) {
        booking.slipClosedBy = username;
        booking.slipClosedAt = nowTs;
        booking.slipClosedInitialTotals = {
          totalKms: readings.totalKms,
          totalHours: readings.totalHours,
          taxableAmount: invoiceData.taxableAmount,
          grandTotal: invoiceData.grandTotal
        };
      }

      if (booking.has_been_reverted && Array.isArray(booking.revertHistory) && booking.revertHistory.length > 0) {
        const openRev = booking.revertHistory[booking.revertHistory.length - 1];
        if (openRev && !openRev.reClosedAt) {
          const baselineSnap = {
            dutyCloseReadings: openRev.previousReadings || {},
            ...(openRev.previousRateSnapshot || {}),
            invoiceTotal: Number(openRev.previousInvoiceTotal || 0)
          };
          const cycleDiffs = computePostRevertDiffs(baselineSnap, booking.toObject ? booking.toObject() : booking, username, userRole, invoiceData.grandTotal);
          if (!Array.isArray(openRev.postRevertEdits)) openRev.postRevertEdits = [];
          const existingFields = new Set(openRev.postRevertEdits.map(e => `${e.field}|${e.oldValue}|${e.newValue}`));
          cycleDiffs.forEach(d => {
            const sig = `${d.field}|${d.oldValue}|${d.newValue}`;
            if (!existingFields.has(sig)) openRev.postRevertEdits.push(d);
          });
          openRev.reClosedBy = username;
          openRev.reClosedAt = nowTs;
          openRev.reClosedInvoiceTotal = invoiceData.grandTotal;
          postRecloseDiffs = openRev.postRevertEdits;
        }
      }
    } else {
      // Duty closure without readings: leave all Billing reading fields empty & send to Billing queue
      if (guestSignatureConfirmed !== undefined) {
        booking.dutyCloseReadings = {
          ...(booking.dutyCloseReadings && booking.dutyCloseReadings.toObject ? booking.dutyCloseReadings.toObject() : (booking.dutyCloseReadings || {})),
          guestSignatureConfirmed: Boolean(guestSignatureConfirmed)
        };
      }
      booking.isInvoiced = false;
      booking.paymentStatus = booking.isPaid ? 'PAID' : 'PENDING';
      if (!booking.slipClosedBy) {
        booking.slipClosedBy = username;
        booking.slipClosedAt = nowTs;
      }
    }

    if (!isDb()) {
      booking.updatedAt = nowTs;

      await logAudit({
        req,
        action: 'DUTY_CLOSED',
        action_type: 'DUTY_CLOSED',
        entityType: 'BOOKING',
        entityId: booking._id,
        entityName: `Duty Slip #${booking.dutySlipNo}`,
        details: invoiceData
          ? { totalKms: readings.totalKms, totalHours: readings.totalHours, invoiceNo: invoiceData.invoiceNo, grandTotal: invoiceData.grandTotal }
          : { handedToBilling: true }
      });

      if (invoiceData) {
        await logAudit({
          req,
          action: 'GENERATE_INVOICE',
          entityType: 'INVOICE',
          entityId: invoiceData.invoiceNo,
          entityName: `Invoice #${invoiceData.invoiceNo} for ${company.companyName || booking.clientName}`,
          details: { grandTotal: invoiceData.grandTotal, taxableAmount: invoiceData.taxableAmount }
        });
      }

      if (postRecloseDiffs.length > 0 && invoiceData) {
        await logAudit({
          req,
          action: 'POST_REVERT_RECLOSE',
          action_type: 'POST_REVERT_RECLOSE',
          entityType: 'BOOKING',
          entityId: booking.dutySlipNo || booking.bookingNo || booking._id,
          entityName: `Booking #${booking.bookingNo} Re-Closed`,
          summary: `Post-revert re-close on #${booking.bookingNo} (${postRecloseDiffs.length} field change(s), New Total: ₹${invoiceData.grandTotal})`,
          details: { bookingNo: booking.bookingNo, revertCount: booking.revert_count, diffs: postRecloseDiffs, reClosedInvoiceTotal: invoiceData.grandTotal }
        });
      }

      return res.json({
        success: true,
        message: invoiceData
          ? `Duty #${booking.dutySlipNo} closed and Invoice #${invoiceData.invoiceNo} generated successfully!`
          : `Duty #${booking.dutySlipNo} closed and sent to Billing to enter readings & generate invoice.`,
        data: booking,
        ...(invoiceData ? { invoice: invoiceData } : {})
      });
    }

    await booking.save();

    await logAudit({
      req,
      action: 'DUTY_CLOSED',
      action_type: 'DUTY_CLOSED',
      entityType: 'BOOKING',
      entityId: booking._id,
      entityName: `Duty Slip #${booking.dutySlipNo}`,
      details: invoiceData
        ? { totalKms: readings.totalKms, totalHours: readings.totalHours, invoiceNo: invoiceData.invoiceNo, grandTotal: invoiceData.grandTotal }
        : { handedToBilling: true }
    });

    if (invoiceData) {
      await logAudit({
        req,
        action: 'GENERATE_INVOICE',
        entityType: 'INVOICE',
        entityId: invoiceData.invoiceNo,
        entityName: `Invoice #${invoiceData.invoiceNo} for ${company.companyName || booking.clientName}`,
        details: { grandTotal: invoiceData.grandTotal, taxableAmount: invoiceData.taxableAmount }
      });
    }

    if (postRecloseDiffs.length > 0 && invoiceData) {
      await logAudit({
        req,
        action: 'POST_REVERT_RECLOSE',
        action_type: 'POST_REVERT_RECLOSE',
        entityType: 'BOOKING',
        entityId: booking.dutySlipNo || booking.bookingNo || booking._id,
        entityName: `Booking #${booking.bookingNo} Re-Closed`,
        summary: `Post-revert re-close on #${booking.bookingNo} (${postRecloseDiffs.length} field change(s), New Total: ₹${invoiceData.grandTotal})`,
        details: { bookingNo: booking.bookingNo, revertCount: booking.revert_count, diffs: postRecloseDiffs, reClosedInvoiceTotal: invoiceData.grandTotal }
      });
    }

    res.json({
      success: true,
      message: invoiceData
        ? `Duty #${booking.dutySlipNo} closed and Invoice #${invoiceData.invoiceNo} generated successfully!`
        : `Duty #${booking.dutySlipNo} closed and sent to Billing to enter readings & generate invoice.`,
      data: booking,
      ...(invoiceData ? { invoice: invoiceData } : {})
    });
  } catch (err) {
    console.error('Error closing duty and generating invoice:', err);
    res.status(500).json({ success: false, message: err.message });
  }
});

/**
 * @route   GET /api/aggregator/bookings/:id/invoice
 * @desc    Get full invoice printable bundle for a booking
 * @access  Protected
 */
router.get('/bookings/:id/invoice', protect, async (req, res) => {
  try {
    let booking = null;
    let company = null;
    let brokerProfile = null;

    if (!isDb()) {
      booking = mockBookings.find(x => String(x._id) === String(req.params.id) || x.bookingNo === String(req.params.id) || x.dutySlipNo === String(req.params.id));
      if (!booking) return res.status(404).json({ success: false, message: 'Booking not found' });
      company = findMockCompany(booking.clientId, booking.clientName);
      brokerProfile = mockBrokerProfile;
    } else {
      booking = await findBookingDoc(req.params.id);
      if (!booking) return res.status(404).json({ success: false, message: 'Booking not found' });
      company = await findCompanyDoc(booking.clientId, booking.clientName);
      brokerProfile = await BrokerProfile.findOne();
    }

    if (!company) company = {};
    if (!brokerProfile) brokerProfile = {};

    // Action rule: Close duty & generate invoice is only applicable when booking status is DR Duty Started
    const currentStatus = computeBookingStatus(booking);
    if (!booking.dutyStarted && currentStatus !== 'DR_DUTY_START' && currentStatus !== 'DR_DUTY_CLOSE' && !booking.isInvoiced) {
      return res.status(400).json({
        success: false,
        message: `Close Duty & Generate Invoice is only applicable when booking status is "DR Duty Started". Current status: ${currentStatus.replace(/_/g, ' ')}.`
      });
    }

    let invoice = booking.invoiceDetails;
    if (!invoice || !invoice.invoiceNo || !booking.isInvoiced) {
      invoice = calculateInvoiceForBooking(booking, company, brokerProfile);
    }

    res.json({
      success: true,
      data: {
        invoice,
        booking,
        company,
        brokerProfile
      }
    });
  } catch (err) {
    console.error('Error fetching invoice bundle:', err);
    res.status(500).json({ success: false, message: err.message });
  }
});

/**
 * @route   POST /api/aggregator/bookings/:id/email-invoice
 * @desc    Dispatch or simulate invoice email to corporate client
 * @access  Protected
 */
router.post('/bookings/:id/email-invoice', protect, async (req, res) => {
  try {
    const { email } = req.body;
    let booking = null;

    if (!isDb()) {
      booking = mockBookings.find(x => String(x._id) === String(req.params.id) || x.bookingNo === String(req.params.id) || x.dutySlipNo === String(req.params.id));
    } else {
      booking = await findBookingDoc(req.params.id);
    }

    if (!booking) return res.status(404).json({ success: false, message: 'Booking not found' });

    const targetEmail = email || booking.contactPersonEmail || 'billing@client.com';

    await logAudit({
      req,
      action: 'EMAIL_INVOICE',
      entityType: 'INVOICE',
      entityId: booking.dutySlipNo,
      entityName: `Invoice #${booking.dutySlipNo} sent to ${targetEmail}`,
      details: { recipient: targetEmail, bookingNo: booking.bookingNo }
    });

    res.json({
      success: true,
      message: `Invoice #${booking.dutySlipNo} & Duty Slip successfully emailed to ${targetEmail}`
    });
  } catch (err) {
    console.error('Error emailing invoice:', err);
    res.status(500).json({ success: false, message: err.message });
  }
});

/**
 * @route   POST /api/aggregator/bookings/:id/generate-invoice
 * @desc    Generate same-number tax invoice from Billing section
 * @access  Protected
 */
router.post('/bookings/:id/generate-invoice', protect, async (req, res) => {
  try {
    const username = req.admin ? (req.admin.username || 'admin') : 'admin';
    let booking = null;
    let company = null;
    let brokerProfile = null;

    if (!isDb()) {
      booking = mockBookings.find(x => String(x._id) === String(req.params.id) || x.bookingNo === String(req.params.id) || x.dutySlipNo === String(req.params.id));
      if (!booking) return res.status(404).json({ success: false, message: 'Booking not found' });
      company = findMockCompany(booking.clientId, booking.clientName);
      brokerProfile = mockBrokerProfile;
    } else {
      booking = await findBookingDoc(req.params.id);
      if (!booking) return res.status(404).json({ success: false, message: 'Booking not found' });
      company = await findCompanyDoc(booking.clientId, booking.clientName);
      brokerProfile = await BrokerProfile.findOne();
    }

    if (!company) company = {};
    if (!brokerProfile) brokerProfile = {};

    // Allow updating readings if passed in body
    const userRole = req.admin ? String(req.admin.role || 'ADMIN').toUpperCase() : 'ADMIN';
    const beforeGenSnap = captureBookingDiffSnapshot(booking.toObject ? booking.toObject() : booking);
    if (req.body.dutyCloseReadings) {
      booking.dutyCloseReadings = Object.assign(booking.dutyCloseReadings || {}, req.body.dutyCloseReadings);
    }

    const invoiceData = calculateInvoiceForBooking(booking, company, brokerProfile);
    invoiceData.invoiceStatus = 'ACTIVE';
    booking.isInvoiced = true;
    booking.paymentStatus = booking.isPaid ? 'PAID' : 'INVOICED';
    booking.invoiceDetails = invoiceData;
    booking.updatedBy = username;
    booking.updatedAt = new Date();

    if (!booking.slipClosedBy || !booking.slipClosedInitialTotals) {
      if (!booking.slipClosedBy) booking.slipClosedBy = username;
      if (!booking.slipClosedAt) booking.slipClosedAt = new Date();
      const rd = booking.dutyCloseReadings || {};
      booking.slipClosedInitialTotals = {
        totalKms: Number(rd.totalKms || 0),
        totalHours: Number(rd.totalHours || 0),
        taxableAmount: invoiceData.taxableAmount,
        grandTotal: invoiceData.grandTotal
      };
    }

    if (booking.has_been_reverted && Array.isArray(booking.revertHistory) && booking.revertHistory.length > 0) {
      const lastRev = booking.revertHistory[booking.revertHistory.length - 1];
      if (lastRev) {
        const baselineSnap = !lastRev.reClosedAt
          ? {
              dutyCloseReadings: lastRev.previousReadings || {},
              ...(lastRev.previousRateSnapshot || {}),
              invoiceTotal: Number(lastRev.previousInvoiceTotal || 0)
            }
          : beforeGenSnap;
        const postGenDiffs = computePostRevertDiffs(baselineSnap, booking.toObject ? booking.toObject() : booking, username, userRole, invoiceData.grandTotal);
        if (!Array.isArray(lastRev.postRevertEdits)) lastRev.postRevertEdits = [];
        const seenSigs = new Set(lastRev.postRevertEdits.map(e => `${e.field}|${e.oldValue}|${e.newValue}`));
        postGenDiffs.forEach(d => {
          const sig = `${d.field}|${d.oldValue}|${d.newValue}`;
          if (!seenSigs.has(sig)) lastRev.postRevertEdits.push(d);
        });
        if (!lastRev.reClosedAt) {
          lastRev.reClosedBy = username;
          lastRev.reClosedAt = new Date();
        }
        lastRev.reClosedInvoiceTotal = invoiceData.grandTotal;
      }
    }

    if (isDb()) {
      await booking.save();
    }

    await logAudit({
      req,
      action: 'GENERATE_INVOICE',
      action_type: 'GENERATE_INVOICE',
      entityType: 'INVOICE',
      entityId: invoiceData.invoiceNo,
      entityName: `Tax Invoice #${invoiceData.invoiceNo} for ${company.companyName || booking.clientName}`,
      details: { grandTotal: invoiceData.grandTotal, taxableAmount: invoiceData.taxableAmount, dutySlipNo: booking.dutySlipNo }
    });

    res.json({
      success: true,
      message: `Tax Invoice #${invoiceData.invoiceNo} generated successfully!`,
      data: booking,
      invoice: invoiceData
    });
  } catch (err) {
    console.error('Error generating invoice from billing:', err);
    res.status(500).json({ success: false, message: err.message });
  }
});

/**
 * @route   POST /api/aggregator/bookings/:id/record-payment
 * @desc    Record client payment and mark invoice paid
 * @access  Protected
 */
router.post('/bookings/:id/record-payment', protect, async (req, res) => {
  try {
    const username = req.admin ? (req.admin.username || 'admin') : 'admin';
    const { mode, utr, date, amount, notes } = req.body;

    let booking = null;
    if (!isDb()) {
      booking = mockBookings.find(x => String(x._id) === String(req.params.id) || x.bookingNo === String(req.params.id) || x.dutySlipNo === String(req.params.id));
      if (!booking) return res.status(404).json({ success: false, message: 'Booking not found' });
    } else {
      booking = await findBookingDoc(req.params.id);
      if (!booking) return res.status(404).json({ success: false, message: 'Booking not found' });
    }

    booking.isPaid = true;
    booking.paymentStatus = 'PAID';
    booking.paymentDetails = {
      mode: mode || 'NEFT/RTGS',
      utr: utr || '',
      date: date ? new Date(date) : new Date(),
      amount: Number(amount || (booking.invoiceDetails && booking.invoiceDetails.grandTotal) || 0),
      notes: notes || '',
      recordedBy: username
    };
    booking.updatedBy = username;
    booking.updatedAt = new Date();

    if (isDb()) {
      await booking.save();
    }

    await logAudit({
      req,
      action: 'PAYMENT_RECORDED',
      action_type: 'PAYMENT_RECORDED',
      entityType: 'INVOICE',
      entityId: booking.dutySlipNo,
      entityName: `Payment for Invoice #${booking.dutySlipNo} (${booking.clientName})`,
      details: { amount: booking.paymentDetails.amount, mode: booking.paymentDetails.mode, utr: booking.paymentDetails.utr }
    });

    res.json({
      success: true,
      message: `Payment of ₹${booking.paymentDetails.amount} recorded for Invoice #${booking.dutySlipNo}!`,
      data: booking
    });
  } catch (err) {
    console.error('Error recording payment:', err);
    res.status(500).json({ success: false, message: err.message });
  }
});

/**
 * @route   POST /api/aggregator/bookings/:id/revert
 * @desc    Controlled Revert Duty Slip / Billing back to Slip Pending with accountability & voiding
 * @access  Protected (Ready-to-invoice: Admin & Dispatcher; Already-Invoiced: Admin only; Paid: Locked)
 */
router.post('/bookings/:id/revert', protect, async (req, res) => {
  try {
    const username = req.admin ? (req.admin.username || 'admin') : 'admin';
    const userRole = req.admin ? String(req.admin.role || 'ADMIN').toUpperCase() : 'ADMIN';
    const cleanReason = String((req.body && (req.body.revertReason || req.body.reason)) || '').trim();

    if (cleanReason.length < 10) {
      return res.status(400).json({
        success: false,
        message: 'Revert reason is mandatory and must be at least 10 characters long.'
      });
    }

    let booking = null;
    if (!isDb()) {
      booking = mockBookings.find(x =>
        String(x._id) === String(req.params.id) ||
        String(x.bookingNo) === String(req.params.id) ||
        String(x.dutySlipNo) === String(req.params.id)
      );
    } else {
      booking = await findBookingDoc(req.params.id);
    }

    if (!booking) {
      return res.status(404).json({ success: false, message: 'Booking not found' });
    }

    // 1. Paid bookings are completely locked
    if (booking.isPaid || booking.paymentStatus === 'PAID') {
      return res.status(400).json({
        success: false,
        message: 'Paid bookings are completely locked and cannot be reverted.'
      });
    }

    // 2. Must currently be closed ('Ready to invoice') or 'Invoiced'
    const isCurrentlyInvoiced = Boolean(booking.isInvoiced || booking.paymentStatus === 'INVOICED');
    const isCurrentlyClosed = Boolean(booking.dutyClosed || booking.status === 'DR_DUTY_CLOSE' || isCurrentlyInvoiced);
    if (!isCurrentlyClosed) {
      return res.status(400).json({
        success: false,
        message: 'Only closed (Ready to invoice) or Invoiced bookings can be reverted to Slip pending.'
      });
    }

    // 3. Invoiced bookings can ONLY be reverted by Admin
    if (isCurrentlyInvoiced && userRole !== 'ADMIN') {
      return res.status(403).json({
        success: false,
        message: 'Restricted: Only Admin users can revert an already-invoiced booking.'
      });
    }

    const now = new Date();
    const rawSnap = captureBookingDiffSnapshot(booking.toObject ? booking.toObject() : booking);
    const revertedFromStage = isCurrentlyInvoiced ? 'INVOICED' : 'READY_TO_INVOICE';
    let voidedInvoiceNo = '';

    // Mark unpaid / draft invoice as VOIDED_REVERTED rather than deleting
    if (isCurrentlyInvoiced) {
      if (!Array.isArray(booking.voidedInvoices)) booking.voidedInvoices = [];
      const invDet = booking.invoiceDetails && booking.invoiceDetails.toObject ? booking.invoiceDetails.toObject() : (booking.invoiceDetails || {});
      voidedInvoiceNo = String(invDet.invoiceNo || booking.dutySlipNo || booking.bookingNo || '');
      booking.voidedInvoices.push({
        invoiceNo: voidedInvoiceNo,
        invoiceDate: invDet.invoiceDate || now,
        taxableAmount: Number(invDet.taxableAmount || 0),
        grandTotal: Number(invDet.grandTotal || 0),
        invoiceStatus: 'VOIDED_REVERTED',
        voidedAt: now,
        voidedBy: username,
        voidedByRole: userRole,
        voidReason: cleanReason,
        lineItems: Array.isArray(invDet.lineItems) ? [...invDet.lineItems] : []
      });
      if (!booking.invoiceDetails) booking.invoiceDetails = {};
      booking.invoiceDetails.invoiceStatus = 'VOIDED_REVERTED';
      booking.isInvoiced = false;
      booking.paymentStatus = 'PENDING';
    }

    // Ensure initial close metadata exists if booking was created directly closed
    if (!booking.slipClosedBy) {
      booking.slipClosedBy = booking.updatedBy || booking.createdBy || 'staff';
      booking.slipClosedAt = booking.updatedAt || now;
      const rd = booking.dutyCloseReadings || {};
      booking.slipClosedInitialTotals = {
        totalKms: Number(rd.totalKms || 0),
        totalHours: Number(rd.totalHours || 0),
        taxableAmount: Number((booking.invoiceDetails && booking.invoiceDetails.taxableAmount) || 0),
        grandTotal: Number((booking.invoiceDetails && booking.invoiceDetails.grandTotal) || 0)
      };
    }

    // Transition back to Slip pending (DR_DUTY_START with dutyClosed = false)
    booking.dutyClosed = false;
    booking.dutyStarted = true;
    booking.status = 'DR_DUTY_START';
    booking.isManualStatus = false;

    const nextRevertCount = Number(booking.revert_count || 0) + 1;
    booking.revert_count = nextRevertCount;
    booking.has_been_reverted = true;
    booking.lastRevertReason = cleanReason;
    booking.lastRevertedBy = username;
    booking.lastRevertedByRole = userRole;
    booking.lastRevertedAt = now;
    booking.updatedBy = username;
    booking.updatedAt = now;

    if (!Array.isArray(booking.revertHistory)) booking.revertHistory = [];
    booking.revertHistory.push({
      revertNumber: nextRevertCount,
      revertedFromStage,
      revertedBy: username,
      revertedByRole: userRole,
      revertedAt: now,
      revertReason: cleanReason,
      previousReadings: rawSnap.dutyCloseReadings,
      previousRateSnapshot: {
        vehicleType: rawSnap.vehicleType,
        vehicleSeatingCapacity: rawSnap.vehicleSeatingCapacity,
        packageType: rawSnap.packageType,
        packageRate: rawSnap.packageRate,
        vendorPackage: rawSnap.vendorPackage,
        vendorRate: rawSnap.vendorRate,
        vendorFixRate: rawSnap.vendorFixRate,
        vendorKmRate: rawSnap.vendorKmRate
      },
      previousInvoiceTotal: rawSnap.invoiceTotal,
      postRevertEdits: []
    });

    if (isDb()) {
      await booking.save();
    }

    await logAudit({
      req,
      action: 'REVERT_BOOKING',
      action_type: 'BOOKING_REVERTED',
      entityType: 'BOOKING',
      entityId: booking.dutySlipNo || booking.bookingNo || booking._id,
      entityName: `Duty Slip #${booking.dutySlipNo || booking.bookingNo} (${booking.clientName || 'Client'})`,
      summary: `Reverted #${booking.bookingNo} from ${revertedFromStage} to Slip Pending (x${nextRevertCount})${voidedInvoiceNo ? ` — Voided Invoice #${voidedInvoiceNo}` : ''}: "${cleanReason}"`,
      details: {
        bookingNo: booking.bookingNo,
        revertedFromStage,
        revertCount: nextRevertCount,
        revertReason: cleanReason,
        voidedInvoiceNo: voidedInvoiceNo || undefined,
        createdBy: booking.createdBy,
        slipClosedBy: booking.slipClosedBy,
        previousInvoiceTotal: rawSnap.invoiceTotal
      }
    });

    res.json({
      success: true,
      message: `Booking #${booking.dutySlipNo || booking.bookingNo} reverted to Slip Pending (Reverted x${nextRevertCount})${voidedInvoiceNo ? ` — Invoice #${voidedInvoiceNo} marked Voided/Reverted` : ''}`,
      data: booking
    });
  } catch (err) {
    console.error('Error reverting booking:', err);
    res.status(500).json({ success: false, message: err.message });
  }
});

/**
 * @route   GET /api/aggregator/reverted-bookings
 * @desc    Admin-only Reverted Bookings / Mistakes Accountability Log with full Before/After diffs
 * @access  Admin Only
 */
router.get('/reverted-bookings', protect, requireAdmin, async (req, res) => {
  try {
    const { createdBy, revertedBy, search } = req.query || {};
    let list = [];
    if (!isDb()) {
      list = mockBookings.filter(b => b.has_been_reverted || Number(b.revert_count || 0) > 0);
    } else {
      list = await AggregatorBooking.find({
        $or: [{ has_been_reverted: true }, { revert_count: { $gt: 0 } }]
      }).sort({ lastRevertedAt: -1, updatedAt: -1 }).lean();
    }

    if (createdBy) {
      const cLower = String(createdBy).trim().toLowerCase();
      list = list.filter(b => String(b.createdBy || '').toLowerCase() === cLower);
    }
    if (revertedBy) {
      const rLower = String(revertedBy).trim().toLowerCase();
      list = list.filter(b =>
        String(b.lastRevertedBy || '').toLowerCase() === rLower ||
        (Array.isArray(b.revertHistory) && b.revertHistory.some(h => String(h.revertedBy || '').toLowerCase() === rLower))
      );
    }
    if (search) {
      const sLower = String(search).trim().toLowerCase();
      list = list.filter(b => {
        const hay = [
          b.bookingNo,
          b.dutySlipNo,
          b.clientName,
          b.guestName,
          b.lastRevertReason,
          b.createdBy,
          b.lastRevertedBy
        ].filter(Boolean).join(' ').toLowerCase();
        return hay.includes(sLower);
      });
    }

    list.sort((a, b) => new Date(b.lastRevertedAt || b.updatedAt || 0) - new Date(a.lastRevertedAt || a.updatedAt || 0));
    res.json({ success: true, count: list.length, data: list });
  } catch (err) {
    console.error('Error fetching reverted bookings log:', err);
    res.status(500).json({ success: false, message: err.message });
  }
});

// =========================================================================
// 6. AUDIT LOGS
// =========================================================================

router.get('/audit-logs', protect, async (req, res) => {
  try {
    const currentRole = String(req.admin.role || 'ADMIN').toUpperCase();
    const currentUserId = String(req.admin._id || req.admin.id);
    const currentUsername = String(req.admin.username || '');
    const { entityType, action, role, user, search, fromDate, toDate, limit = 200 } = req.query;

    const { memoryAuditLogs } = require('../services/auditService');

    if (!isDb()) {
      let logs = [...memoryAuditLogs];

      // 1. Strict Role Scoping
      if (currentRole === 'DISPATCHER') {
        logs = logs.filter(l => 
          String(l.userId) === currentUserId ||
          String(l.actor_id) === currentUserId ||
          String(l.username || '').toLowerCase() === currentUsername.toLowerCase() ||
          String(l.actor_name || '').toLowerCase() === currentUsername.toLowerCase()
        );
      } else {
        // Admin Filters
        if (user) {
          const uLower = String(user).trim().toLowerCase();
          logs = logs.filter(l => 
            String(l.userId || '').toLowerCase() === uLower ||
            String(l.actor_id || '').toLowerCase() === uLower ||
            String(l.username || '').toLowerCase() === uLower ||
            String(l.actor_name || '').toLowerCase() === uLower
          );
        }
        if (role) {
          const rUpper = String(role).trim().toUpperCase();
          logs = logs.filter(l => 
            (l.userRole && String(l.userRole).toUpperCase() === rUpper) ||
            (l.actor_role && String(l.actor_role).toUpperCase() === rUpper)
          );
        }
      }

      // 2. Entity Type Filter
      if (entityType) {
        const entUpper = entityType.trim().toUpperCase();
        logs = logs.filter(l => 
          (l.entityType && l.entityType.toUpperCase() === entUpper) ||
          (l.target_entity && l.target_entity.toUpperCase() === entUpper)
        );
      }

      // 3. Action Filter
      if (action) {
        const actUpper = action.trim().toUpperCase();
        logs = logs.filter(l => 
          (l.action && l.action.toUpperCase().includes(actUpper)) ||
          (l.action_type && l.action_type.toUpperCase().includes(actUpper))
        );
      }

      // 4. Target / Search Filter (Booking/DS No, Target ID, Name, Summary)
      if (search) {
        const sLower = search.trim().toLowerCase();
        logs = logs.filter(l => 
          (l.entityId && String(l.entityId).toLowerCase().includes(sLower)) ||
          (l.target_id && String(l.target_id).toLowerCase().includes(sLower)) ||
          (l.entityName && String(l.entityName).toLowerCase().includes(sLower)) ||
          (l.summary && String(l.summary).toLowerCase().includes(sLower))
        );
      }

      // 5. Date Range Filters
      if (fromDate) {
        const from = new Date(fromDate);
        logs = logs.filter(l => new Date(l.timestamp) >= from);
      }
      if (toDate) {
        const to = new Date(new Date(toDate).setHours(23, 59, 59, 999));
        logs = logs.filter(l => new Date(l.timestamp) <= to);
      }

      logs.sort((a, b) => new Date(b.timestamp) - new Date(a.timestamp));
      return res.json({ success: true, count: logs.length, data: logs.slice(0, Number(limit)) });
    }

    // Database Mode (MongoDB Connected)
    let filter = {};

    // 1. Strict Role Scoping
    if (currentRole === 'DISPATCHER') {
      filter.$or = [
        { userId: currentUserId },
        { actor_id: currentUserId },
        { username: currentUsername },
        { actor_name: currentUsername }
      ];
    } else {
      if (user) {
        filter.$or = [
          { userId: user },
          { actor_id: user },
          { username: user },
          { actor_name: user }
        ];
      }
      if (role) {
        filter.$or = [
          { userRole: role.toUpperCase() },
          { actor_role: role.toUpperCase() }
        ];
      }
    }

    if (entityType) {
      filter.entityType = entityType.toUpperCase();
    }

    if (action) {
      filter.action = new RegExp(action, 'i');
    }

    if (search) {
      const regex = new RegExp(search, 'i');
      filter.$and = filter.$and || [];
      filter.$and.push({
        $or: [
          { entityId: regex },
          { target_id: regex },
          { entityName: regex },
          { summary: regex }
        ]
      });
    }

    if (fromDate || toDate) {
      filter.timestamp = {};
      if (fromDate) filter.timestamp.$gte = new Date(fromDate);
      if (toDate) filter.timestamp.$lte = new Date(new Date(toDate).setHours(23, 59, 59, 999));
    }

    const logs = await getAuditLogs(filter, Number(limit));
    res.json({ success: true, count: logs.length, data: logs });
  } catch (err) {
    console.error('Error fetching audit logs:', err);
    res.status(500).json({ success: false, message: err.message });
  }
});

router.post('/audit-logs', protect, async (req, res) => {
  try {
    const { action, action_type, entityType = 'BOOKING', target_entity, entityId, target_id, entityName, summary, details } = req.body;
    const finalAction = action_type || action || 'COMMUNICATION_SENT';
    const finalEntityId = target_id || entityId || '';
    const log = await logAudit({
      req,
      action: finalAction,
      action_type: finalAction,
      entityType: (target_entity || entityType || 'BOOKING').toUpperCase(),
      target_entity: (target_entity || entityType || 'BOOKING').toUpperCase(),
      entityId: finalEntityId,
      target_id: finalEntityId,
      entityName: entityName || `Booking #${finalEntityId}`,
      summary: summary || `${finalAction} on ${finalEntityId}`,
      details: details || {}
    });
    return res.status(201).json({ success: true, message: 'Audit log recorded', data: log });
  } catch (err) {
    console.error('Error logging audit from client:', err);
    return res.status(500).json({ success: false, message: err.message });
  }
});

// =========================================================================
// 7. VENDOR PAYOUTS & REPORTS (EXCLUDES is_in_house = true FROM EXTERNAL PAYOUTS)
// =========================================================================

router.get('/vendor-payouts', protect, async (req, res) => {
  try {
    const { fromDate, toDate, vendorId, includeInHouse } = req.query;

    let vendors = [];
    let bookings = [];

    if (!isDb()) {
      vendors = [...mockVendors];
      bookings = [...mockBookings];
    } else {
      const [dbVendors, dbBookings] = await Promise.all([
        Vendor.find().lean(),
        AggregatorBooking.find({ status: { $ne: 'STATUS_CANCEL' } }).lean()
      ]);
      vendors = dbVendors;
      bookings = dbBookings;
    }

    const vendorById = new Map();
    const vendorByName = new Map();
    vendors.forEach(v => {
      vendorById.set(String(v._id), v);
      if (v.vendorName) vendorByName.set(v.vendorName.trim().toLowerCase(), v);
    });

    let filtered = bookings.filter(b => b.status !== 'STATUS_CANCEL' && !b.cancelled && (b.vendorId || b.vendorName));

    if (fromDate) {
      const from = new Date(fromDate);
      filtered = filtered.filter(b => b.travelDate && new Date(b.travelDate) >= from);
    }
    if (toDate) {
      const to = new Date(toDate);
      to.setHours(23, 59, 59, 999);
      filtered = filtered.filter(b => b.travelDate && new Date(b.travelDate) <= to);
    }
    if (vendorId && vendorId !== 'ALL') {
      filtered = filtered.filter(b => String(b.vendorId) === String(vendorId) || b.vendorName === vendorId);
    }

    const vendorTotalsMap = new Map();
    const externalRows = [];
    const inHouseRows = [];

    let externalTripCount = 0;
    let externalGrossTotal = 0;
    let externalPenaltyTotal = 0;
    let externalCashGivenTotal = 0;
    let externalNetPayable = 0;

    let inHouseTripCount = 0;
    let inHouseExcludedTotal = 0;

    filtered.forEach(b => {
      const matchedVendor =
        (b.vendorId && vendorById.get(String(b.vendorId))) ||
        (b.vendorName && vendorByName.get(String(b.vendorName).trim().toLowerCase())) ||
        null;

      const isInHouse = matchedVendor ? Boolean(matchedVendor.is_in_house) : false;
      const vKey = matchedVendor ? String(matchedVendor._id) : `name:${b.vendorName || 'Ad-hoc'}`;
      const vName = matchedVendor ? matchedVendor.vendorName : (b.vendorName || 'Ad-hoc Vendor');

      const parsedVendorText = b.vendorRate ? parseFlexibleRateString(b.vendorRate) : null;
      const fixRate = Number(b.vendorFixRate || (parsedVendorText && parsedVendorText.basePackageRate) || 0);
      const kmRate = Number(b.vendorKmRate || (parsedVendorText && parsedVendorText.perKmRate) || 0);
      const totalKms = Number((b.dutyCloseReadings && b.dutyCloseReadings.totalKms) || 0);
      const grossRate = fixRate > 0 ? fixRate : (kmRate > 0 && totalKms > 0 ? kmRate * totalKms : 0);
      const penalty = Number(b.vendorPenalty || 0);
      const cashGiven = Number(b.cashToVendor || 0);
      const netPayable = Math.max(0, grossRate - penalty - cashGiven);

      const row = {
        bookingId: b._id,
        bookingNo: b.bookingNo,
        dutySlipNo: b.dutySlipNo,
        travelDate: b.travelDate,
        clientName: b.clientName,
        vehicleNumber: b.vehicleNumber,
        driverName: b.driverName,
        status: b.status,
        vendorId: matchedVendor ? matchedVendor._id : (b.vendorId || ''),
        vendorName: vName,
        vendorPackage: b.vendorPackage || '',
        vendorRate: b.vendorRate || '',
        vendorKmRate: kmRate,
        is_in_house: isInHouse,
        grossRate,
        penalty,
        cashGiven,
        netPayable
      };

      if (!vendorTotalsMap.has(vKey)) {
        vendorTotalsMap.set(vKey, {
          vendorId: matchedVendor ? matchedVendor._id : '',
          vendorName: vName,
          is_in_house: isInHouse,
          tripCount: 0,
          grossTotal: 0,
          penaltyTotal: 0,
          cashGivenTotal: 0,
          netPayable: 0
        });
      }
      const agg = vendorTotalsMap.get(vKey);
      agg.tripCount += 1;
      agg.grossTotal += grossRate;
      agg.penaltyTotal += penalty;
      agg.cashGivenTotal += cashGiven;
      agg.netPayable += netPayable;

      if (isInHouse) {
        inHouseTripCount += 1;
        inHouseExcludedTotal += netPayable;
        inHouseRows.push(row);
      } else {
        externalTripCount += 1;
        externalGrossTotal += grossRate;
        externalPenaltyTotal += penalty;
        externalCashGivenTotal += cashGiven;
        externalNetPayable += netPayable;
        externalRows.push(row);
      }
    });

    const allAgg = Array.from(vendorTotalsMap.values());
    const externalVendors = allAgg.filter(v => !v.is_in_house).sort((a, b) => b.netPayable - a.netPayable);
    const inHouseVendors = allAgg.filter(v => v.is_in_house);

    const includeInHouseBool = String(includeInHouse || 'false').toLowerCase() === 'true';

    res.json({
      success: true,
      data: {
        summary: {
          externalVendorCount: externalVendors.length,
          externalTripCount,
          externalGrossTotal,
          externalPenaltyTotal,
          externalCashGivenTotal,
          externalNetPayable,
          inHouseVendorCount: inHouseVendors.length,
          inHouseTripCount,
          inHouseExcludedTotal
        },
        externalVendors,
        inHouseVendors,
        bookings: includeInHouseBool ? [...externalRows, ...inHouseRows] : externalRows,
        inHouseBookings: inHouseRows
      }
    });
  } catch (err) {
    console.error('Error computing vendor payouts:', err);
    res.status(500).json({ success: false, message: err.message });
  }
});

// =========================================================================
// 8. BOOKING PACKAGES & DEFAULT RATES (ACCESSIBLE TO DISPATCHER & ADMIN)
// =========================================================================

let defaultPackagesSeeded = false;

async function ensureDefaultPackagesSeeded() {
  if (!isDb() || defaultPackagesSeeded) return;
  defaultPackagesSeeded = true;
  const count = await AggregatorPackage.countDocuments();
  if (count === 0) {
    const docs = mockAggregatorPackages.map(p => {
      const copy = { ...p };
      delete copy._id;
      return copy;
    });
    await AggregatorPackage.insertMany(docs);
  }
}

router.get('/packages', protect, async (req, res) => {
  try {
    let list = [];
    if (!isDb()) {
      list = mockAggregatorPackages.filter(p => p.status !== false);
    } else {
      await ensureDefaultPackagesSeeded();
      list = await AggregatorPackage.find({ status: { $ne: false } }).sort({ isDefault: -1, createdAt: 1 }).lean();
    }
    res.json({ success: true, count: list.length, data: list });
  } catch (err) {
    console.error('Error fetching aggregator packages:', err);
    res.status(500).json({ success: false, message: err.message });
  }
});

router.post('/packages', protect, async (req, res) => {
  try {
    const {
      packageName,
      defaultRateText = '',
      description = ''
    } = req.body || {};

    const cleanName = String(packageName || '').trim();
    if (!cleanName) {
      return res.status(400).json({ success: false, message: 'Package name is required' });
    }

    const rateText = String(defaultRateText || '').trim();
    const parsed = parseFlexibleRateString(rateText) || {};
    const pricingMode = parsed.pricingMode || (req.body.pricingMode === 'PER_KM' ? 'PER_KM' : 'FIXED_PLUS_EXTRAS');
    const perKmRate = parsed.perKmRate !== undefined ? parsed.perKmRate : Math.max(0, Number(req.body.perKmRate) || 0);
    const basePackageRate = parsed.basePackageRate !== undefined ? parsed.basePackageRate : Math.max(0, Number(req.body.basePackageRate) || 0);

    const pkgData = {
      packageName: cleanName,
      defaultRateText: rateText || (pricingMode === 'PER_KM' && perKmRate > 0 ? `${perKmRate}rs/km` : (basePackageRate > 0 ? String(basePackageRate) : '')),
      pricingMode,
      baseHours: parsed.baseHours !== undefined ? parsed.baseHours : Math.max(0, Number(req.body.baseHours) || 0),
      baseKms: parsed.baseKms !== undefined ? parsed.baseKms : Math.max(0, Number(req.body.baseKms) || 0),
      basePackageRate,
      perKmRate,
      extraHourRate: parsed.extraHourRate !== undefined ? parsed.extraHourRate : Math.max(0, Number(req.body.extraHourRate) || 0),
      driverAllowance: Math.max(0, Number(req.body.driverAllowance) || 0),
      nightAllowance: Math.max(0, Number(req.body.nightAllowance) || 0),
      description: String(description || '').trim(),
      isDefault: false,
      status: true,
      createdBy: req.admin ? (req.admin.username || 'staff') : 'staff',
      updatedBy: req.admin ? (req.admin.username || 'staff') : 'staff'
    };

    if (!isDb()) {
      const dup = mockAggregatorPackages.find(p => p.packageName.toLowerCase() === cleanName.toLowerCase());
      if (dup) {
        return res.status(409).json({ success: false, message: `Package "${cleanName}" already exists` });
      }
      const created = { _id: 'mock_pkg_' + Date.now(), ...pkgData, createdAt: new Date(), updatedAt: new Date() };
      mockAggregatorPackages.push(created);

      await logAudit({
        req,
        action: 'CREATE_AGGREGATOR_PACKAGE',
        entityType: 'PACKAGE',
        entityId: created._id,
        entityName: created.packageName,
        summary: `Added booking package "${created.packageName}" (Default rate: ${created.defaultRateText || 'None'})`,
        details: { packageName: created.packageName, defaultRateText: created.defaultRateText, pricingMode: created.pricingMode }
      });

      return res.status(201).json({ success: true, message: `Package "${created.packageName}" added successfully`, data: created });
    }

    await ensureDefaultPackagesSeeded();
    const existing = await AggregatorPackage.findOne({ packageName: new RegExp(`^${cleanName.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}$`, 'i') });
    if (existing) {
      return res.status(409).json({ success: false, message: `Package "${cleanName}" already exists` });
    }

    const created = await AggregatorPackage.create(pkgData);
    await logAudit({
      req,
      action: 'CREATE_AGGREGATOR_PACKAGE',
      entityType: 'PACKAGE',
      entityId: created._id,
      entityName: created.packageName,
      summary: `Added booking package "${created.packageName}" (Default rate: ${created.defaultRateText || 'None'})`,
      details: { packageName: created.packageName, defaultRateText: created.defaultRateText, pricingMode: created.pricingMode }
    });

    res.status(201).json({ success: true, message: `Package "${created.packageName}" added successfully`, data: created });
  } catch (err) {
    console.error('Error creating aggregator package:', err);
    res.status(500).json({ success: false, message: err.message });
  }
});

router.put('/packages/:id', protect, async (req, res) => {
  try {
    const staffUser = req.admin ? (req.admin.username || 'staff') : 'staff';
    const body = req.body || {};
    const tracked = ['packageName', 'defaultRateText', 'pricingMode', 'baseHours', 'baseKms', 'basePackageRate', 'perKmRate', 'extraHourRate', 'description'];

    const applyUpdate = (pkg) => {
      if (body.packageName !== undefined && String(body.packageName).trim()) {
        pkg.packageName = String(body.packageName).trim();
      }
      if (body.defaultRateText !== undefined) {
        const rateText = String(body.defaultRateText || '').trim();
        pkg.defaultRateText = rateText;
        const parsed = parseFlexibleRateString(rateText);
        if (parsed) {
          pkg.pricingMode = parsed.pricingMode;
          if (parsed.perKmRate !== undefined) pkg.perKmRate = parsed.perKmRate;
          if (parsed.basePackageRate !== undefined) pkg.basePackageRate = parsed.basePackageRate;
          if (parsed.pricingMode === 'PER_KM') {
            pkg.baseHours = body.baseHours !== undefined ? Math.max(0, Number(body.baseHours) || 0) : 0;
            pkg.baseKms = body.baseKms !== undefined ? Math.max(0, Number(body.baseKms) || 0) : 0;
            pkg.extraHourRate = body.extraHourRate !== undefined ? Math.max(0, Number(body.extraHourRate) || 0) : 0;
          }
        }
      }
      if (body.baseHours !== undefined) pkg.baseHours = Math.max(0, Number(body.baseHours) || 0);
      if (body.baseKms !== undefined) pkg.baseKms = Math.max(0, Number(body.baseKms) || 0);
      if (body.extraHourRate !== undefined) pkg.extraHourRate = Math.max(0, Number(body.extraHourRate) || 0);
      if (body.description !== undefined) pkg.description = String(body.description || '').trim();
      pkg.updatedBy = staffUser;
    };

    if (!isDb()) {
      const pkg = mockAggregatorPackages.find(p => String(p._id) === String(req.params.id));
      if (!pkg) return res.status(404).json({ success: false, message: 'Package not found' });

      if (body.packageName !== undefined && String(body.packageName).trim()) {
        const cleanName = String(body.packageName).trim();
        const dup = mockAggregatorPackages.find(p => String(p._id) !== String(req.params.id) && p.packageName.toLowerCase() === cleanName.toLowerCase());
        if (dup) return res.status(409).json({ success: false, message: `Package "${cleanName}" already exists` });
      }

      const before = { ...pkg };
      applyUpdate(pkg);
      pkg.updatedAt = new Date();
      const { oldValues, newValues } = diffFields(before, pkg, tracked);

      await logAudit({
        req,
        action: 'UPDATE_AGGREGATOR_PACKAGE',
        entityType: 'PACKAGE',
        entityId: pkg._id,
        entityName: pkg.packageName,
        summary: `Updated package "${pkg.packageName}" (Rate: ${pkg.defaultRateText || 'None'})`,
        details: { oldValues, newValues }
      });

      return res.json({ success: true, message: `Package "${pkg.packageName}" updated successfully`, data: pkg });
    }

    const pkg = await AggregatorPackage.findById(req.params.id);
    if (!pkg) return res.status(404).json({ success: false, message: 'Package not found' });

    if (body.packageName !== undefined && String(body.packageName).trim()) {
      const cleanName = String(body.packageName).trim();
      const dup = await AggregatorPackage.findOne({
        _id: { $ne: pkg._id },
        packageName: new RegExp(`^${cleanName.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}$`, 'i')
      });
      if (dup) return res.status(409).json({ success: false, message: `Package "${cleanName}" already exists` });
    }

    const before = pkg.toObject();
    applyUpdate(pkg);
    await pkg.save();
    const { oldValues, newValues } = diffFields(before, pkg.toObject(), tracked);

    await logAudit({
      req,
      action: 'UPDATE_AGGREGATOR_PACKAGE',
      entityType: 'PACKAGE',
      entityId: pkg._id,
      entityName: pkg.packageName,
      summary: `Updated package "${pkg.packageName}" (Rate: ${pkg.defaultRateText || 'None'})`,
      details: { oldValues, newValues }
    });

    res.json({ success: true, message: `Package "${pkg.packageName}" updated successfully`, data: pkg });
  } catch (err) {
    console.error('Error updating aggregator package:', err);
    res.status(500).json({ success: false, message: err.message });
  }
});

router.delete('/packages/:id', protect, async (req, res) => {
  try {
    if (!isDb()) {
      const idx = mockAggregatorPackages.findIndex(p => String(p._id) === String(req.params.id));
      if (idx === -1) return res.status(404).json({ success: false, message: 'Package not found' });
      const removed = mockAggregatorPackages.splice(idx, 1)[0];
      await logAudit({
        req,
        action: 'DELETE_AGGREGATOR_PACKAGE',
        entityType: 'PACKAGE',
        entityId: removed._id,
        entityName: removed.packageName,
        summary: `Deleted saved package "${removed.packageName}"`
      });
      return res.json({ success: true, message: 'Package deleted successfully' });
    }

    const pkg = await AggregatorPackage.findById(req.params.id);
    if (!pkg) return res.status(404).json({ success: false, message: 'Package not found' });
    await AggregatorPackage.findByIdAndDelete(req.params.id);
    await logAudit({
      req,
      action: 'DELETE_AGGREGATOR_PACKAGE',
      entityType: 'PACKAGE',
      entityId: pkg._id,
      entityName: pkg.packageName,
      summary: `Deleted saved package "${pkg.packageName}"`
    });
    res.json({ success: true, message: 'Package deleted successfully' });
  } catch (err) {
    console.error('Error deleting aggregator package:', err);
    res.status(500).json({ success: false, message: err.message });
  }
});

module.exports = router;

