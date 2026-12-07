// Indian Currency Number to Words converter
function numberToWords(num) {
  if (num === 0) return 'Rupees Zero Only';
  if (!num || isNaN(num)) return '';

  const a = [
    '', 'One', 'Two', 'Three', 'Four', 'Five', 'Six', 'Seven', 'Eight', 'Nine', 'Ten',
    'Eleven', 'Twelve', 'Thirteen', 'Fourteen', 'Fifteen', 'Sixteen', 'Seventeen', 'Eighteen', 'Nineteen'
  ];
  const b = ['', '', 'Twenty', 'Thirty', 'Forty', 'Fifty', 'Sixty', 'Seventy', 'Eighty', 'Ninety'];

  function convertTwoDigits(n) {
    if (n < 20) return a[n];
    const tens = b[Math.floor(n / 10)];
    const units = a[n % 10];
    return units ? `${tens} ${units}` : tens;
  }

  function convertThreeDigits(n) {
    let str = '';
    if (Math.floor(n / 100) > 0) {
      str += `${a[Math.floor(n / 100)]} Hundred `;
      n %= 100;
    }
    if (n > 0) {
      str += convertTwoDigits(n);
    }
    return str.trim();
  }

  let n = Math.floor(Math.abs(num));
  let words = '';

  const crore = Math.floor(n / 10000000);
  n %= 10000000;
  const lakh = Math.floor(n / 100000);
  n %= 100000;
  const thousand = Math.floor(n / 1000);
  n %= 1000;

  if (crore > 0) words += `${convertTwoDigits(crore)} Crore `;
  if (lakh > 0) words += `${convertTwoDigits(lakh)} Lakh `;
  if (thousand > 0) words += `${convertTwoDigits(thousand)} Thousand `;
  if (n > 0) words += `${convertThreeDigits(n)} `;

  return `Rupees ${words.trim()} Only`;
}

// Compute billable extra hours based on rounding rule
function computeBillableExtraHours(rawExtraHours, rule) {
  if (rawExtraHours <= 0) return 0;
  switch (rule) {
    case 'EXACT':
      return Math.round(rawExtraHours * 100) / 100;
    case 'ROUND_30_MIN':
      return Math.ceil(rawExtraHours * 2) / 2;
    case 'ROUND_60_MIN':
    default:
      return Math.ceil(rawExtraHours);
  }
}

// Normalize state code (e.g., '27-MH' -> '27', 'MH' -> '27')
function normalizeStateCode(code) {
  if (!code) return '';
  const match = String(code).match(/\d+/);
  return match ? match[0] : String(code).trim().toUpperCase();
}

/**
 * Parse flexible rate text strings like "13rs/km", "₹13/km", "13/km", or "2500"
 */
function parseFlexibleRateString(rateStr) {
  const raw = String(rateStr || '').trim();
  if (!raw) return null;
  const cleaned = raw.replace(/,/g, '');
  const kmMatch = cleaned.match(/(\d+(?:\.\d+)?)\s*(?:rs\.?|inr|₹)?\s*(?:\/|\s*per\s*)\s*km\b/i);
  if (kmMatch) {
    return {
      pricingMode: 'PER_KM',
      perKmRate: Number(kmMatch[1]),
      basePackageRate: 0,
      baseHours: 0,
      baseKms: 0,
      extraHourRate: 0
    };
  }
  const numMatch = cleaned.match(/(\d+(?:\.\d+)?)/);
  if (numMatch) {
    return {
      pricingMode: 'FIXED_PLUS_EXTRAS',
      basePackageRate: Number(numMatch[1])
    };
  }
  return null;
}

/**
 * Calculate full invoice line items, tax, and totals
 */
function calculateInvoiceForBooking(booking, company = {}, brokerProfile = {}) {
  const readings = booking.dutyCloseReadings || {};
  const totalKms = (readings.totalKms !== undefined && readings.totalKms !== null && Number(readings.totalKms) > 0)
    ? Number(readings.totalKms)
    : (readings.releasingKm && readings.reportingKm
      ? Math.max(0, Number(readings.releasingKm) - Number(readings.reportingKm))
      : Number(readings.totalKms || 0));
  const totalHours = Number(readings.totalHours || 0);
  const totalDays = Number(readings.totalDays || 1);
  const sacCode = brokerProfile.sacCode || '996601';

  const vehicleDisplay = booking.vehicleType === 'Bus' && booking.vehicleSeatingCapacity
    ? `Bus - ${booking.vehicleSeatingCapacity} Seater`
    : (booking.vehicleType || 'Vehicle');

  // Find rate card for vehicle category & package (safe against missing category/package strings)
  const rateCards = Array.isArray(company.rateCards) ? company.rateCards : [];
  const vehLower = String(booking.vehicleType || '').trim().toLowerCase();
  const pkgLower = String(booking.packageType || '').trim().toLowerCase();
  const vehToken = vehLower.split(' ')[0];

  let matchedCard = null;
  if (vehLower && pkgLower) {
    matchedCard = rateCards.find(rc =>
      rc && rc.vehicleCategory && rc.packageName &&
      String(rc.vehicleCategory).toLowerCase() === vehLower &&
      String(rc.packageName).toLowerCase() === pkgLower
    ) || null;
  }

  const parsedText = parseFlexibleRateString(booking.packageRate);

  // Partial vehicle-category match only (never cross-match an unrelated vehicle like Bus to a Sedan card, or match empty strings)
  if (!matchedCard && vehToken && rateCards.length > 0 && !parsedText) {
    const vehMatches = rateCards.filter(rc =>
      rc && rc.vehicleCategory && (
        String(rc.vehicleCategory).toLowerCase().includes(vehToken) ||
        vehLower.includes(String(rc.vehicleCategory).toLowerCase().split(' ')[0])
      )
    );
    if (vehMatches.length > 0 && !pkgLower) {
      matchedCard = vehMatches[0];
    }
  }

  const rawPr = booking.packageRates || {};
  const switchedPerKmToFixed = rawPr.pricingMode === 'PER_KM' && parsedText && parsedText.pricingMode === 'FIXED_PLUS_EXTRAS';
  const pr = switchedPerKmToFixed
    ? { ...rawPr, perKmRate: 0, baseHours: 0, baseKms: 0, extraHourRate: 0, ...parsedText }
    : { ...rawPr, ...(parsedText || {}) };
  const hasNum = (v) => v !== null && v !== undefined && v !== '' && !isNaN(Number(v));

  const baseHours = hasNum(pr.baseHours) ? Number(pr.baseHours) : (matchedCard && hasNum(matchedCard.baseHours) ? Number(matchedCard.baseHours) : 0);
  const baseKms = hasNum(pr.baseKms) ? Number(pr.baseKms) : (matchedCard && hasNum(matchedCard.baseKms) ? Number(matchedCard.baseKms) : 0);
  const basePackageRate = hasNum(pr.basePackageRate) ? Number(pr.basePackageRate) : (matchedCard && hasNum(matchedCard.basePackageRate) ? Number(matchedCard.basePackageRate) : 0);
  const extraKmRate = hasNum(pr.perKmRate) ? Number(pr.perKmRate) : (matchedCard && hasNum(matchedCard.extraKmRate) ? Number(matchedCard.extraKmRate) : 0);
  const extraHourRate = hasNum(pr.extraHourRate) ? Number(pr.extraHourRate) : (matchedCard && hasNum(matchedCard.extraHourRate) ? Number(matchedCard.extraHourRate) : 0);
  const pricingMode = pr.pricingMode || (basePackageRate === 0 && extraKmRate > 0 ? 'PER_KM' : 'FIXED_PLUS_EXTRAS');
  const cardDriverAllowance = hasNum(pr.driverAllowance)
    ? Number(pr.driverAllowance)
    : (parsedText && parsedText.pricingMode === 'PER_KM' ? 0 : (matchedCard && hasNum(matchedCard.driverDayAllowance) ? Number(matchedCard.driverDayAllowance) : 0));
  const cardNightAllowance = hasNum(pr.nightAllowance)
    ? Number(pr.nightAllowance)
    : (parsedText && parsedText.pricingMode === 'PER_KM' ? 0 : (matchedCard && hasNum(matchedCard.nightLateAllowance) ? Number(matchedCard.nightLateAllowance) : 0));

  const lineItems = [];

  if (pricingMode === 'PER_KM') {
    if (totalKms > 0 && extraKmRate > 0) {
      const distAmount = totalKms * extraKmRate;
      lineItems.push({
        description: `Distance Charge (${vehicleDisplay} - ${booking.packageType || 'Per KM'}): ${totalKms} Km @ ₹${extraKmRate.toFixed(2)}/km`,
        hsn: sacCode,
        qty: totalKms,
        rate: extraKmRate,
        amount: distAmount
      });
    }
  } else {
    // 1. Base Package
    if (basePackageRate > 0) {
      const pkgDesc = `Package: ${vehicleDisplay} (${booking.packageType || '8 Hrs / 80 Km'}${booking.packageRate ? ` - ${booking.packageRate}` : ''})`;
      lineItems.push({
        description: pkgDesc,
        hsn: sacCode,
        qty: 1,
        rate: basePackageRate,
        amount: basePackageRate
      });
    }

    // 2. Extra KMs
    const extraKms = Math.max(0, totalKms - baseKms);
    if (extraKms > 0 && extraKmRate > 0) {
      const extraKmAmount = extraKms * extraKmRate;
      lineItems.push({
        description: `Extra KMs: ${extraKms} Km @ ₹${extraKmRate.toFixed(2)}/km`,
        hsn: sacCode,
        qty: extraKms,
        rate: extraKmRate,
        amount: extraKmAmount
      });
    }
  }

  // 3. Extra Hours
  const rawExtraHours = Math.max(0, totalHours - baseHours);
  const roundingRule = company.extraHourRoundingRule || 'ROUND_60_MIN';
  const billableExtraHours = computeBillableExtraHours(rawExtraHours, roundingRule);
  if (billableExtraHours > 0 && extraHourRate > 0) {
    const extraHourAmount = billableExtraHours * extraHourRate;
    const ruleLabel = roundingRule === 'ROUND_60_MIN' ? 'Round 60M' : roundingRule === 'ROUND_30_MIN' ? 'Round 30M' : 'Exact';
    lineItems.push({
      description: `Extra Hours: ${billableExtraHours} Hr (${ruleLabel}) @ ₹${extraHourRate.toFixed(2)}/hr`,
      hsn: sacCode,
      qty: billableExtraHours,
      rate: extraHourRate,
      amount: extraHourAmount
    });
  }

  // 4. Driver Day Allowance (respect explicit 0 entered/left on duty close & billing readings)
  const hasEnteredAllowance = hasNum(readings.driverAllowance);
  const driverAllowanceRate = hasEnteredAllowance ? Number(readings.driverAllowance) : cardDriverAllowance;
  if (driverAllowanceRate > 0) {
    const allowanceDays = Math.max(1, totalDays);
    const allowanceTotal = driverAllowanceRate * allowanceDays;
    lineItems.push({
      description: `Driver Day Allowance (${allowanceDays} day${allowanceDays > 1 ? 's' : ''})`,
      hsn: sacCode,
      qty: allowanceDays,
      rate: driverAllowanceRate,
      amount: allowanceTotal
    });
  }

  // 5. Late Night Charges
  const enteredNight = Number(readings.lateNightCharges);
  const nightTotal = !isNaN(enteredNight) && enteredNight > 0 ? enteredNight : (readings.totalNights ? readings.totalNights * cardNightAllowance : 0);
  if (nightTotal > 0) {
    lineItems.push({
      description: 'Night / Late Night Allowance Charges',
      hsn: sacCode,
      qty: 1,
      rate: nightTotal,
      amount: nightTotal
    });
  }

  // 6. Permit / State Charges
  const permitCharges = Number(readings.permitCharges || 0);
  if (permitCharges > 0) {
    lineItems.push({
      description: 'Border Permit & State Toll Entry Charges',
      hsn: sacCode,
      qty: 1,
      rate: permitCharges,
      amount: permitCharges
    });
  }

  // 7. Fuel Surcharge
  let fuelSurchargeAmount = Number(readings.fuelSurcharge || 0);
  if (fuelSurchargeAmount === 0 && company.fuelSurchargeRule) {
    if (company.fuelSurchargeRule.ruleType === 'PERCENTAGE_OF_BASE') {
      fuelSurchargeAmount = (basePackageRate * (company.fuelSurchargeRule.value || 0)) / 100;
    } else if (company.fuelSurchargeRule.ruleType === 'PER_KM') {
      fuelSurchargeAmount = totalKms * (company.fuelSurchargeRule.value || 0);
    }
  }
  if (fuelSurchargeAmount > 0) {
    lineItems.push({
      description: 'Fuel Price Surcharge',
      hsn: sacCode,
      qty: 1,
      rate: Math.round(fuelSurchargeAmount * 100) / 100,
      amount: Math.round(fuelSurchargeAmount * 100) / 100
    });
  }

  // 8. Toll & Parking (Taxable check)
  const tollCharges = Number(readings.tollCharges || 0);
  const parkingCharges = Number(readings.parkingCharges || 0);
  const totalTollParking = tollCharges + parkingCharges;

  let tollParkingNonTaxable = 0;
  if (totalTollParking > 0) {
    if (company.tollParkingTaxable) {
      lineItems.push({
        description: `Toll & Parking Charges (Taxable)`,
        hsn: sacCode,
        qty: 1,
        rate: totalTollParking,
        amount: totalTollParking
      });
    } else {
      tollParkingNonTaxable = totalTollParking;
    }
  }

  // Calculate Taxable Subtotal
  const taxableAmount = lineItems.reduce((acc, item) => acc + item.amount, 0);

  // Take GST rate from Client Company (default 18% when unset); apply single GST line without CGST/SGST split
  const rawGst = company && company.gstRate !== undefined && company.gstRate !== null && company.gstRate !== ''
    ? Number(company.gstRate)
    : 18;
  const gstRate = !isNaN(rawGst) && rawGst >= 0 ? rawGst : 18;
  const isSameState = false;
  const cgstRate = 0, cgstAmount = 0;
  const sgstRate = 0, sgstAmount = 0;
  const igstRate = gstRate;
  const igstAmount = Math.round((taxableAmount * (igstRate / 100)) * 100) / 100;

  const rawGrandTotal = taxableAmount + cgstAmount + sgstAmount + igstAmount + tollParkingNonTaxable;
  const grandTotal = Math.round(rawGrandTotal); // Round to nearest rupee

  const creditDays = Number(company.creditPeriodDays || 30);
  const invoiceDate = new Date();
  const dueDate = new Date(invoiceDate.getTime() + creditDays * 24 * 60 * 60 * 1000);

  return {
    invoiceNo: String(booking.dutySlipNo || booking.bookingNo),
    invoiceDate,
    dueDate,
    lineItems,
    taxableAmount: Math.round(taxableAmount * 100) / 100,
    isSameState,
    cgstRate,
    cgstAmount,
    sgstRate,
    sgstAmount,
    igstRate,
    igstAmount,
    tollParkingNonTaxable,
    grandTotal,
    amountInWords: numberToWords(grandTotal)
  };
}

module.exports = {
  numberToWords,
  computeBillableExtraHours,
  parseFlexibleRateString,
  calculateInvoiceForBooking
};
