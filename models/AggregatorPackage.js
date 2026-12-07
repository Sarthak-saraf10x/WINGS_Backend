const mongoose = require('mongoose');

const AggregatorPackageSchema = new mongoose.Schema({
  packageName: {
    type: String,
    required: [true, 'Package name is required'],
    trim: true,
    unique: true
  },
  defaultRateText: {
    type: String,
    trim: true,
    default: ''
  },
  pricingMode: {
    type: String,
    enum: ['FIXED_PLUS_EXTRAS', 'PER_KM'],
    default: 'FIXED_PLUS_EXTRAS'
  },
  baseHours: {
    type: Number,
    default: 0,
    min: 0
  },
  baseKms: {
    type: Number,
    default: 0,
    min: 0
  },
  basePackageRate: {
    type: Number,
    default: 0,
    min: 0
  },
  perKmRate: {
    type: Number,
    default: 0,
    min: 0
  },
  extraHourRate: {
    type: Number,
    default: 0,
    min: 0
  },
  driverAllowance: {
    type: Number,
    default: 0,
    min: 0
  },
  nightAllowance: {
    type: Number,
    default: 0,
    min: 0
  },
  description: {
    type: String,
    trim: true,
    default: ''
  },
  isDefault: {
    type: Boolean,
    default: false
  },
  status: {
    type: Boolean,
    default: true
  },
  createdBy: {
    type: String,
    default: 'SYSTEM'
  },
  updatedBy: {
    type: String,
    default: 'SYSTEM'
  }
}, { timestamps: true });

module.exports = mongoose.model('AggregatorPackage', AggregatorPackageSchema);
