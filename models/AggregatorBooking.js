  const mongoose = require('mongoose');

const ExtraGuestSchema = new mongoose.Schema({
  srNo: { type: Number, default: 1 },
  guestName: { type: String, trim: true, default: '' },
  reporting: { type: String, trim: true, default: '' },
  drop: { type: String, trim: true, default: '' },
  phone: { type: String, trim: true, default: '' },
  email: { type: String, trim: true, default: '' },
  empId: { type: String, trim: true, default: '' },
  costCenter: { type: String, trim: true, default: '' },
  taskCode: { type: String, trim: true, default: '' },
  reqId: { type: String, trim: true, default: '' }
}, { _id: true });

const AggregatorBookingSchema = new mongoose.Schema({
  bookingNo: {
    type: String,
    required: true,
    unique: true,
    trim: true,
    index: true
  },
  dutySlipNo: {
    type: String,
    required: true,
    trim: true,
    index: true
  },
  status: {
    type: String,
    enum: [
      'NO_TIMING',
      'STATUS_NO',
      'STATUS_YES',
      'STATUS_CANCEL',
      'DR_DUTY_ACCPT',
      'DR_DUTY_START',
      'DR_DUTY_CLOSE'
    ],
    default: 'NO_TIMING'
  },
  isManualStatus: {
    type: Boolean,
    default: false
  },
  cancelReason: {
    type: String,
    trim: true,
    default: ''
  },

  // Dates & Timings
  travelDate: {
    type: Date,
    default: null
  },
  endDate: {
    type: Date,
    default: null
  },
  reqTime: {
    type: String,
    trim: true,
    default: ''
  },
  repHours: {
    type: String,
    trim: true,
    default: ''
  },
  repMinutes: {
    type: String,
    trim: true,
    default: ''
  },
  offHours: {
    type: String,
    trim: true,
    default: ''
  },
  offMinutes: {
    type: String,
    trim: true,
    default: ''
  },
  noTiming: {
    type: Boolean,
    default: false
  },
  timingNotes: {
    type: String,
    trim: true,
    default: ''
  },

  // Client info
  clientId: {
    type: String,
    default: ''
  },
  clientName: {
    type: String,
    trim: true,
    default: ''
  },
  location: {
    type: String,
    trim: true,
    default: 'Pune'
  },
  bookedBy: {
    type: String,
    trim: true,
    default: ''
  },
  bookedByPhone: {
    type: String,
    trim: true,
    default: ''
  },

  // Vehicle requested & Package
  vehicleType: {
    type: String,
    trim: true,
    default: ''
  },
  vehicleSeatingCapacity: {
    type: Number,
    default: null
  },
  packageType: {
    type: String,
    trim: true,
    default: ''
  },
  packageRate: {
    type: String,
    trim: true,
    default: ''
  },
  packageRates: {
    pricingMode: { type: String, enum: ['FIXED_PLUS_EXTRAS', 'PER_KM', ''], default: '' },
    basePackageRate: { type: Number, default: null },
    baseHours: { type: Number, default: null },
    baseKms: { type: Number, default: null },
    perKmRate: { type: Number, default: null },
    extraHourRate: { type: Number, default: null },
    driverAllowance: { type: Number, default: null },
    nightAllowance: { type: Number, default: null }
  },
  destination: {
    type: String,
    trim: true,
    default: 'Local Disposal'
  },
  dutyRefNo: {
    type: String,
    trim: true,
    default: ''
  },
  remarks: {
    type: String,
    trim: true,
    default: ''
  },

  // Primary Guest info
  guestName: {
    type: String,
    trim: true,
    default: ''
  },
  guestPhone: {
    type: String,
    trim: true,
    default: ''
  },
  reportingAddress: {
    type: String,
    trim: true,
    default: ''
  },
  dropAddress: {
    type: String,
    trim: true,
    default: ''
  },

  // Extra Guests
  extraGuests: [ExtraGuestSchema],

  // Plotting Details (Vendor, Vehicle, Driver)
  vendorId: {
    type: String,
    default: ''
  },
  vendorName: {
    type: String,
    trim: true,
    default: ''
  },
  vendorPackage: {
    type: String,
    trim: true,
    default: ''
  },
  vendorRate: {
    type: String,
    trim: true,
    default: ''
  },
  vendorPenalty: {
    type: Number,
    default: 0
  },
  vendorFixRate: {
    type: Number,
    default: 0
  },
  vendorKmRate: {
    type: Number,
    default: 0
  },
  cashToVendor: {
    type: Number,
    default: 0
  },
  driverName: {
    type: String,
    trim: true,
    default: ''
  },
  driverPhone: {
    type: String,
    trim: true,
    default: ''
  },
  vehicleNumber: {
    type: String,
    trim: true,
    uppercase: true,
    default: ''
  },
  vehicleSend: {
    type: String,
    trim: true,
    default: ''
  },
  driverAccepted: {
    type: Boolean,
    default: false
  },
  dutyStarted: {
    type: Boolean,
    default: false
  },
  dutyStartTime: {
    type: String,
    trim: true,
    default: ''
  },
  dutyClosed: {
    type: Boolean,
    default: false
  },
  paymentMode: {
    type: String,
    enum: ['CREDIT', 'CASH', 'ONLINE'],
    default: 'CREDIT'
  },

  // Duty Close Readings
  dutyCloseReadings: {
    garageOutKm: { type: Number, default: 0 },
    garageOutTime: { type: String, default: '' },
    reportingKm: { type: Number, default: 0 },
    reportingTime: { type: String, default: '' },
    releasingKm: { type: Number, default: 0 },
    releasingTime: { type: String, default: '' },
    garageInKm: { type: Number, default: 0 },
    garageInTime: { type: String, default: '' },
    totalKms: { type: Number, default: 0 },
    totalHours: { type: Number, default: 0 },
    totalDays: { type: Number, default: 1 },
    totalNights: { type: Number, default: 0 },
    driverAllowance: { type: Number, default: 0 },
    lateNightCharges: { type: Number, default: 0 },
    permitCharges: { type: Number, default: 0 },
    fuelSurcharge: { type: Number, default: 0 },
    tollCharges: { type: Number, default: 0 },
    parkingCharges: { type: Number, default: 0 },
    guestSignatureConfirmed: { type: Boolean, default: false }
  },

  // Scanned Duty Slip
  dutySlipUploaded: {
    type: Boolean,
    default: false
  },
  dutySlipFile: {
    type: String,
    default: ''
  },
  dutySlipFileName: {
    type: String,
    default: ''
  },

  // Generated Invoice
  isInvoiced: {
    type: Boolean,
    default: false
  },
  invoiceDetails: {
    invoiceNo: { type: String, default: '' },
    invoiceDate: { type: Date, default: null },
    dueDate: { type: Date, default: null },
    invoiceStatus: { type: String, enum: ['ACTIVE', 'VOIDED_REVERTED', ''], default: '' },
    lineItems: [{
      description: String,
      hsn: String,
      qty: Number,
      rate: Number,
      amount: Number
    }],
    taxableAmount: { type: Number, default: 0 },
    isSameState: { type: Boolean, default: false },
    cgstRate: { type: Number, default: 0 },
    cgstAmount: { type: Number, default: 0 },
    sgstRate: { type: Number, default: 0 },
    sgstAmount: { type: Number, default: 0 },
    igstRate: { type: Number, default: 18 },
    igstAmount: { type: Number, default: 0 },
    tollParkingNonTaxable: { type: Number, default: 0 },
    grandTotal: { type: Number, default: 0 },
    amountInWords: { type: String, default: '' }
  },
  voidedInvoices: [{
    invoiceNo: String,
    invoiceDate: Date,
    taxableAmount: Number,
    grandTotal: Number,
    invoiceStatus: { type: String, default: 'VOIDED_REVERTED' },
    voidedAt: Date,
    voidedBy: String,
    voidedByRole: String,
    voidReason: String,
    lineItems: [mongoose.Schema.Types.Mixed]
  }],

  // Payment Tracking & Status
  isPaid: {
    type: Boolean,
    default: false
  },
  paymentStatus: {
    type: String,
    enum: ['PENDING', 'INVOICED', 'PAID'],
    default: 'PENDING'
  },
  paymentDetails: {
    mode: { type: String, default: '' },
    utr: { type: String, default: '' },
    date: { type: Date, default: null },
    amount: { type: Number, default: 0 },
    notes: { type: String, default: '' }
  },

  // Revert & Mistakes Accountability Trail
  revert_count: {
    type: Number,
    default: 0
  },
  has_been_reverted: {
    type: Boolean,
    default: false
  },
  lastRevertReason: {
    type: String,
    trim: true,
    default: ''
  },
  lastRevertedBy: {
    type: String,
    trim: true,
    default: ''
  },
  lastRevertedByRole: {
    type: String,
    trim: true,
    default: ''
  },
  lastRevertedAt: {
    type: Date,
    default: null
  },
  createdByRole: {
    type: String,
    trim: true,
    default: 'ADMIN'
  },
  slipClosedBy: {
    type: String,
    trim: true,
    default: ''
  },
  slipClosedAt: {
    type: Date,
    default: null
  },
  slipClosedInitialTotals: {
    totalKms: { type: Number, default: 0 },
    totalHours: { type: Number, default: 0 },
    taxableAmount: { type: Number, default: 0 },
    grandTotal: { type: Number, default: 0 }
  },
  revertHistory: [{
    revertNumber: Number,
    revertedFromStage: String,
    revertedBy: String,
    revertedByRole: String,
    revertedAt: Date,
    revertReason: String,
    previousReadings: mongoose.Schema.Types.Mixed,
    previousRateSnapshot: mongoose.Schema.Types.Mixed,
    previousInvoiceTotal: Number,
    postRevertEdits: [{
      field: String,
      label: String,
      oldValue: mongoose.Schema.Types.Mixed,
      newValue: mongoose.Schema.Types.Mixed,
      changedBy: String,
      changedByRole: String,
      changedAt: Date
    }],
    reClosedBy: String,
    reClosedAt: Date,
    reClosedInvoiceTotal: Number
  }],

  // Audit
  createdBy: {
    type: String,
    default: 'admin'
  },
  updatedBy: {
    type: String,
    default: 'admin'
  }
}, {
  timestamps: true
});

module.exports = mongoose.model('AggregatorBooking', AggregatorBookingSchema);
