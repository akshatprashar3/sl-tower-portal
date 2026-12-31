const DEFAULT_UNIT_RATE = 7.75;
const DEFAULT_FPPCA_RATE = 0.39;
const DEFAULT_DUTY_RATE = 0.15;
const DEFAULT_CESS_RATE = 0.10;

function doGet(e) {
  return ContentService
    .createTextOutput(JSON.stringify({ ok: true, message: 'SL TOWER API v7 is running.' }))
    .setMimeType(ContentService.MimeType.JSON);
}

function doPost(e) {
  let result;
  try {
    const body = JSON.parse((e && e.postData && e.postData.contents) || '{}');
    result = handleApi_(body.action, body);
  } catch (err) {
    result = { ok: false, error: err.message };
  }
  return ContentService
    .createTextOutput(JSON.stringify(result))
    .setMimeType(ContentService.MimeType.JSON);
}

function handleApi_(action, payload) {
  if (action === 'adminLogin') {
    return verifyAdminPassword_(payload.password);
  }

  // Public overview is intentionally locked unless adminToken is provided
  if (action === 'publicOverview') {
    return { ok: false, error: 'Admin login required.' };
  }

  // Protected per-tenant endpoint (requires ?k=ACCESS_KEY from Tenants_Admin)
  if (action === 'floorData') {
    const accessKey = String(payload.accessKey || '').trim();
    const tenants = readSheetObjects_('Tenants_Admin');
    const activeTenant = tenants.find(x =>
      String(x.Status || '').trim() === 'Active' &&
      String(x.Access_Key || '').trim() === accessKey
    );

    if (!activeTenant) {
      return { ok: false, error: 'Invalid or inactive access link.' };
    }

    const allMainBills = readSheetObjects_('Main_Bills');
    const billPeriodMap = {};
    allMainBills.forEach(b => {
      const id = String(b.Bill_ID || '').trim();
      billPeriodMap[id] = { start: b.Period_Start || b.Reading_Date || '', end: b.Period_End || '' };
    });

    const rawRows = readSheetObjects_('Sub_Meters_Billing')
      .filter(r =>
        String(r.Floor || '').trim().toLowerCase() === String(activeTenant.Floor || '').trim().toLowerCase() &&
        String(r.Tenant_ID || '').trim() === String(activeTenant.Tenant_ID || '').trim()
      );

    let runningOldBalance = toNum_(activeTenant.Opening_Balance);
    const rows = rawRows.map(r => {
      const billId = String(r.Bill_ID || '').trim();
      const elec = toNum_(r.Electricity_Charge);
      const maint = toNum_(r.Maintenance_Charges);
      const water = toNum_(r.Water_Bill);
      const fixedShare = toNum_(r.Fixed_Share);
      const commonDed = toNum_(r.Owner_Deduction_Total);
      const periodNet = Math.max(0, elec + maint + water + fixedShare - commonDed);
      const isPaid = String(r.Payment_Status || '').trim().toLowerCase() === 'paid';
      const isExempt = String(r.Liability_Status || '').includes('Exempt');

      const oldBalanceCarried = runningOldBalance;
      const totalBillWithOld = isExempt ? 0 : (toNum_(r.Bill_Amount) > 0 ? toNum_(r.Bill_Amount) + oldBalanceCarried : periodNet + oldBalanceCarried);

      if (!isExempt && !isPaid) {
        runningOldBalance = totalBillWithOld;
      } else if (isPaid) {
        runningOldBalance = 0;
      }

      const period = billPeriodMap[billId] || {};
      return {
        Entry_ID: r.Entry_ID,
        Bill_ID: r.Bill_ID,
        Bill_Type: r.Bill_Type || r.Billing_Mode || 'Electricity',
        Period_Start: r.Period_Start || period.start || '',
        Period_End: r.Period_End || period.end || '',
        Reading_Date: r.Reading_Date,
        Prev_Reading: toNum_(r.Prev_Reading),
        Curr_Reading: toNum_(r.Curr_Reading),
        Curr_Units: toNum_(r.Curr_Units),
        Electricity_Charge: elec.toFixed(2),
        Fixed_Share: fixedShare.toFixed(2),
        Maintenance_Charges: maint.toFixed(2),
        Water_Bill: water.toFixed(2),
        Owner_Deduction_Total: commonDed.toFixed(2),
        Old_Balance: oldBalanceCarried.toFixed(2),
        Bill_Amount: (r.Bill_Amount || periodNet).toString(),
        Total_Bill_With_Old: totalBillWithOld.toFixed(2),
        Liability_Status: r.Liability_Status,
        Payment_Status: r.Payment_Status,
        Paid_Date: r.Paid_Date,
        Paid_By: r.Paid_By || ''
      };
    });

    return {
      ok: true,
      floor: activeTenant.Floor,
      tenant: {
        Floor: activeTenant.Floor,
        Tenant_Name: activeTenant.Tenant_Name,
        Phone_WhatsApp: activeTenant.Phone_WhatsApp || '',
        Move_In_Date: activeTenant.Move_In_Date,
        Opening_Balance: activeTenant.Opening_Balance,
        Current_Balance_Due: runningOldBalance.toFixed(2),
        Status: activeTenant.Status
      },
      billingRows: rows
    };
  }

  const token = payload.adminToken || '';
  if (action === 'adminDashboard') {
    requireAdmin_(token, payload.apiKey);
    return {
      ok: true,
      tenants: readSheetObjects_('Tenants_Admin'),
      mainBills: readSheetObjects_('Main_Bills'),
      subMeters: readSheetObjects_('Sub_Meters_Billing'),
      meterLogs: readSheetObjects_('Meter_Readings_Log')
    };
  }
  if (action === 'saveMainBill') return saveMainBill_(token, payload);
  if (action === 'updateMainBill') return updateMainBill_(token, payload);
  if (action === 'saveTenant') return saveTenant_(token, payload);
  if (action === 'recordMeterReading') return recordMeterReading_(token, payload);
  if (action === 'savePeriodCharges') return savePeriodCharges_(token, payload);
  if (action === 'updatePeriodBill') return updatePeriodBill_(token, payload);
  if (action === 'markBillPaid') return markBillPaid_(token, payload);
  if (action === 'markAllPaid') return markAllBillsPaid_(token, payload);
  if (action === 'sendBill') return sendBillToTenant_(token, payload);

  return { ok: false, error: 'Unknown action: ' + action };
}

function toNum_(v) {
  const n = parseFloat(String(v === undefined || v === null ? 0 : v).replace(/[^0-9.-]/g, ''));
  return isNaN(n) ? 0 : n;
}

function sha256Hex_(input) {
  const bytes = Utilities.computeDigest(Utilities.DigestAlgorithm.SHA_256, input, Utilities.Charset.UTF_8);
  return bytes.map(b => ('0' + ((b + 256) % 256).toString(16)).slice(-2)).join('');
}

function getAdminPassword_() {
  return PropertiesService.getScriptProperties().getProperty('ADMIN_PASSWORD') || 'ChangeMe@123';
}

function getAdminApiKey_() {
  return PropertiesService.getScriptProperties().getProperty('ADMIN_API_KEY') || '';
}

function verifyAdminPassword_(password) {
  const expected = getAdminPassword_();
  if (String(password || '') !== expected) {
    return { ok: false, error: 'Invalid admin password.' };
  }
  const token = sha256Hex_(expected + '|' + Session.getScriptTimeZone());
  CacheService.getScriptCache().put('admin_' + token, '1', 3600);
  return { ok: true, token };
}

function requireAdmin_(token, apiKey) {
  const expected = sha256Hex_(getAdminPassword_() + '|' + Session.getScriptTimeZone());
  if (!token || token !== expected) {
    throw new Error('Unauthorized: Admin login required.');
  }
  const requiredKey = getAdminApiKey_();
  if (requiredKey && String(apiKey || '').trim() !== requiredKey) {
    throw new Error('Unauthorized: Invalid Admin API Key.');
  }
}

function parseDateSafe_(str) {
  if (!str) return null;
  const s = String(str).trim();
  if (/^\d{4}-\d{2}-\d{2}$/.test(s)) return new Date(s + 'T00:00:00');
  const m = s.match(/^(\d{2})[-/](\d{2})[-/](\d{4})$/);
  if (m) return new Date(`${m[3]}-${m[2]}-${m[1]}T00:00:00`);
  const d = new Date(s);
  return isNaN(d.getTime()) ? null : d;
}

function findHeaderRowIndex_(sh) {
  const vals = sh.getDataRange().getDisplayValues();
  const idx = vals.findIndex(row =>
    row.some(c => /^(Tenant_ID|Bill_ID|Entry_ID|Log_ID)$/i.test(String(c).trim()))
  );
  return idx === -1 ? 0 : idx;
}

function readSheetObjects_(name) {
  const ss = SpreadsheetApp.getActiveSpreadsheet();
  const sh = ss.getSheetByName(name);
  if (!sh) return [];
  const vals = sh.getDataRange().getDisplayValues();
  if (vals.length < 2) return [];
  const headerIdx = findHeaderRowIndex_(sh);
  if (headerIdx >= vals.length - 1) return [];
  const headers = vals[headerIdx];
  return vals.slice(headerIdx + 1)
    .filter(r => r.some(c => c !== ''))
    .map(r => {
      const obj = {};
      headers.forEach((h, i) => {
        const key = String(h).trim();
        if (key) obj[key] = r[i];
      });
      return obj;
    });
}

function getOrCreateSheet_(name, headers) {
  const ss = SpreadsheetApp.getActiveSpreadsheet();
  let sh = ss.getSheetByName(name);
  if (!sh) {
    sh = ss.insertSheet(name);
    sh.getRange(1, 1, 1, headers.length).setValues([headers]);
  }
  return sh;
}

function ensureHeaders_(sh, headerRow, extraHeaders) {
  const lastCol = Math.max(sh.getLastColumn(), 1);
  const current = sh.getRange(headerRow, 1, 1, lastCol).getValues()[0].map(h => String(h).trim());
  let col = lastCol;
  extraHeaders.forEach(name => {
    if (current.indexOf(name) === -1) {
      col++;
      sh.getRange(headerRow, col).setValue(name);
      current.push(name);
    }
  });
  return current;
}

function getApplicableTenants_(periodStartStr, periodEndStr) {
  const allTenants = readSheetObjects_('Tenants_Admin');
  const billStart = parseDateSafe_(periodStartStr);
  const billEnd = parseDateSafe_(periodEndStr);
  return allTenants.filter(t => {
    if (String(t.Status || '').trim() !== 'Active') return false;
    const moveIn = parseDateSafe_(t.Move_In_Date);
    if (moveIn && billEnd && billEnd < moveIn) return false;
    const moveOut = parseDateSafe_(t.Move_Out_Date);
    if (moveOut && billStart && billStart > moveOut) return false;
    return true;
  });
}

function getLatestReading_(meterKey, beforeDateStr) {
  const logs = readSheetObjects_('Meter_Readings_Log')
    .filter(r => String(r.Meter_Key || '').trim().toLowerCase() === String(meterKey || '').trim().toLowerCase());
  const beforeDt = parseDateSafe_(beforeDateStr);
  const sorted = logs
    .map(r => ({ ...r, dt: parseDateSafe_(r.Reading_Date) }))
    .filter(r => !beforeDt || !r.dt || r.dt <= beforeDt)
    .sort((a, b) => (a.dt && b.dt) ? (b.dt - a.dt) : 0);
  return sorted.length ? sorted[0] : null;
}

// Owner-only unit charges: Energy + FPPCA + Duty + Green Cess (NO fixed charge, NO LPS, NO arrears)
function calcOwnerEnergyAmount_(units, unitRate, fppcaRate, dutyRate, cessRate) {
  const u = toNum_(units);
  const r = toNum_(unitRate) || DEFAULT_UNIT_RATE;
  const f = fppcaRate !== undefined && fppcaRate !== '' ? toNum_(fppcaRate) : DEFAULT_FPPCA_RATE;
  const d = dutyRate !== undefined && dutyRate !== '' ? toNum_(dutyRate) : DEFAULT_DUTY_RATE;
  const c = cessRate !== undefined && cessRate !== '' ? toNum_(cessRate) : DEFAULT_CESS_RATE;
  return u * (r + f + d + c);
}

// Record a meter reading (MAIN or floor like Basement/Ground/First/Second) on any date
function recordMeterReading_(adminToken, payload) {
  requireAdmin_(adminToken, payload.apiKey);
  const sh = getOrCreateSheet_('Meter_Readings_Log', [
    'Log_ID', 'Meter_Key', 'Reading_Date', 'Prev_Reading', 'Curr_Reading', 'Units_Used', 'Unit_Rate', 'Amount_Estimate', 'Notes'
  ]);
  const headerRow = findHeaderRowIndex_(sh) + 1;
  const headers = ensureHeaders_(sh, headerRow, [
    'Log_ID', 'Meter_Key', 'Reading_Date', 'Prev_Reading', 'Curr_Reading', 'Units_Used', 'Unit_Rate', 'Amount_Estimate', 'Notes'
  ]);

  const meterKey = String(payload.meterKey || payload.floor || 'MAIN').trim();
  const readingDate = String(payload.readingDate || '').trim();
  const currReading = toNum_(payload.currReading);
  const unitRate = toNum_(payload.unitRate) || DEFAULT_UNIT_RATE;

  const prevLog = payload.prevReading !== undefined && payload.prevReading !== ''
    ? { Curr_Reading: toNum_(payload.prevReading) }
    : getLatestReading_(meterKey, readingDate);
  const prevReading = prevLog ? toNum_(prevLog.Curr_Reading) : 0;
  const unitsUsed = Math.max(0, currReading - prevReading);
  const amountEstimate = calcOwnerEnergyAmount_(unitsUsed, unitRate, payload.fppcaRate, payload.dutyRate, payload.cessRate);

  const logId = 'MTR-' + Math.floor(10000 + Math.random() * 90000);
  const nextRow = Math.max(sh.getLastRow() + 1, headerRow + 1);
  const rowData = new Array(headers.length).fill('');
  const setCol = (name, val) => { const idx = headers.indexOf(name); if (idx !== -1) rowData[idx] = val; };
  setCol('Log_ID', logId);
  setCol('Meter_Key', meterKey);
  setCol('Reading_Date', readingDate);
  setCol('Prev_Reading', prevReading);
  setCol('Curr_Reading', currReading);
  setCol('Units_Used', unitsUsed);
  setCol('Unit_Rate', unitRate);
  setCol('Amount_Estimate', amountEstimate.toFixed(2));
  setCol('Notes', payload.notes || '');
  sh.getRange(nextRow, 1, 1, rowData.length).setValues([rowData]);

  // If this is a tenant floor reading and autoGenerateBill is true, create a provisional tenant bill row
  let createdEntryId = null;
  if (payload.autoGenerateBill && meterKey.toUpperCase() !== 'MAIN') {
    const prevDate = prevLog ? (prevLog.Reading_Date || readingDate) : readingDate;
    const res = savePeriodCharges_(adminToken, {
      apiKey: payload.apiKey,
      billType: 'Electricity',
      billId: payload.billId || ('PROV-' + readingDate.replace(/-/g, '')),
      floor: meterKey,
      periodStart: prevDate,
      periodEnd: readingDate,
      readingDate: readingDate,
      prevReading: prevReading,
      currReading: currReading,
      currUnits: unitsUsed,
      unitRate: unitRate,
      fixedShare: 0,
      skipSync: true
    });
    createdEntryId = res.entryId || null;
  }

  return { ok: true, logId, meterKey, prevReading, currReading, unitsUsed, amountEstimate: amountEstimate.toFixed(2), createdEntryId };
}

function syncFixedSharesForBill_(billId) {
  const ss = SpreadsheetApp.getActiveSpreadsheet();
  const mainSh = ss.getSheetByName('Main_Bills');
  const subSh = ss.getSheetByName('Sub_Meters_Billing');
  if (!mainSh || !subSh) return { ok: false, error: 'Missing sheets' };

  const mainBills = readSheetObjects_('Main_Bills');
  const mb = mainBills.find(b => String(b.Bill_ID || '').trim() === String(billId).trim());
  if (!mb) return { ok: false, error: 'Main bill not found' };

  const billType = String(mb.Bill_Type || 'Electricity').trim();
  const totalAmount = toNum_(mb.Total_Bill_Amount);
  const arrears = toNum_(mb.Arrears);
  const commonCharges = toNum_(mb.Common_Charges);
  const unitRate = toNum_(mb.Unit_Rate) || DEFAULT_UNIT_RATE;
  const netBillable = Math.max(0, totalAmount + arrears - commonCharges);

  const periodStart = mb.Period_Start || '';
  const periodEnd = mb.Period_End || mb.Reading_Date || '';
  const applicable = getApplicableTenants_(periodStart, periodEnd);
  const divisor = Math.max(1, applicable.length);

  const subData = subSh.getDataRange().getValues();
  const subHeaderIdx = findHeaderRowIndex_(subSh);
  const subHeaders = ensureHeaders_(subSh, subHeaderIdx + 1, [
    'Period_Start', 'Period_End', 'Bill_Type', 'Prev_Reading', 'Curr_Reading', 'Curr_Units', 'Fixed_Share',
    'Owner_Deduction_Total', 'Old_Balance', 'Total_Bill_With_Old', 'Paid_By'
  ]);

  const colBillId = subHeaders.indexOf('Bill_ID');
  const colTenantId = subHeaders.indexOf('Tenant_ID');
  const colUnits = subHeaders.indexOf('Curr_Units');
  const colElec = subHeaders.indexOf('Electricity_Charge');
  const colFixed = subHeaders.indexOf('Fixed_Share');
  const colWater = subHeaders.indexOf('Water_Bill');
  const colMaint = subHeaders.indexOf('Maintenance_Charges');
  const colDed = subHeaders.indexOf('Owner_Deduction_Total');
  const colAmt = subHeaders.indexOf('Bill_Amount');
  const colOld = subHeaders.indexOf('Old_Balance');
  const colTotalOld = subHeaders.indexOf('Total_Bill_With_Old');

  let totalTenantUnits = 0;
  const existingRowByTenant = {};
  for (let i = subHeaderIdx + 1; i < subData.length; i++) {
    if (String(subData[i][colBillId]).trim() === String(billId).trim()) {
      const tid = String(subData[i][colTenantId]).trim();
      existingRowByTenant[tid] = i + 1;
      totalTenantUnits += toNum_(subData[i][colUnits]);
    }
  }

  let totalFixedToSplit = toNum_(mb.Fixed_Charges);
  if (totalFixedToSplit <= 0 && billType === 'Electricity' && totalTenantUnits > 0) {
    totalFixedToSplit = Math.max(0, netBillable - (totalTenantUnits * unitRate));
  }
  const shareEach = totalFixedToSplit / divisor;

  applicable.forEach(t => {
    const tid = String(t.Tenant_ID).trim();
    const rowNum = existingRowByTenant[tid];
    if (rowNum) {
      const units = toNum_(subSh.getRange(rowNum, colUnits + 1).getValue());
      const elec = billType === 'Electricity' ? (units * unitRate) : 0;
      const water = toNum_(subSh.getRange(rowNum, colWater + 1).getValue());
      const maint = toNum_(subSh.getRange(rowNum, colMaint + 1).getValue());
      const ded = toNum_(subSh.getRange(rowNum, colDed + 1).getValue());
      const oldBal = toNum_(subSh.getRange(rowNum, colOld + 1).getValue());
      const net = Math.max(0, elec + shareEach + water + maint - ded);
      subSh.getRange(rowNum, colElec + 1).setValue(elec.toFixed(2));
      subSh.getRange(rowNum, colFixed + 1).setValue(shareEach.toFixed(2));
      subSh.getRange(rowNum, colAmt + 1).setValue(net.toFixed(2));
      subSh.getRange(rowNum, colTotalOld + 1).setValue((net + oldBal).toFixed(2));
    }
  });

  const mData = mainSh.getDataRange().getValues();
  const mHeaderIdx = findHeaderRowIndex_(mainSh);
  const mHeaders = ensureHeaders_(mainSh, mHeaderIdx + 1, ['Fixed_Charges', 'Active_Tenants_Count']);
  const mColId = mHeaders.indexOf('Bill_ID');
  const mColFixed = mHeaders.indexOf('Fixed_Charges');
  const mColCnt = mHeaders.indexOf('Active_Tenants_Count');
  for (let i = mHeaderIdx + 1; i < mData.length; i++) {
    if (String(mData[i][mColId]).trim() === String(billId).trim()) {
      mainSh.getRange(i + 1, mColFixed + 1).setValue(totalFixedToSplit.toFixed(2));
      mainSh.getRange(i + 1, mColCnt + 1).setValue(applicable.length);
      break;
    }
  }

  return { ok: true, billId, divisor, totalFixedToSplit, shareEach };
}

function saveMainBill_(adminToken, payload) {
  requireAdmin_(adminToken, payload.apiKey);
  const ss = SpreadsheetApp.getActiveSpreadsheet();
  const sh = ss.getSheetByName('Main_Bills');
  const headerRow = findHeaderRowIndex_(sh) + 1;
  const headers = ensureHeaders_(sh, headerRow, [
    'Bill_Type', 'Period_Start', 'Period_End', 'Arrears', 'Common_Charges', 'Unit_Rate', 'Fixed_Charges'
  ]);
  const nextRow = Math.max(sh.getLastRow() + 1, headerRow + 1);

  const billType = String(payload.billType || 'Electricity').trim();
  const totalAmount = toNum_(payload.totalAmount);
  const arrears = toNum_(payload.arrears);
  const commonCharges = toNum_(payload.commonCharges);
  const fixedCharges = toNum_(payload.fixedCharges);
  const unitRate = toNum_(payload.unitRate) || DEFAULT_UNIT_RATE;
  const prefix = billType === 'Water' ? 'WTR-' : 'ELC-';
  const periodTag = (payload.periodEnd || new Date().toISOString().slice(0, 10)).replace(/-/g, '').slice(0, 6);
  const billId = payload.billId || (prefix + periodTag);

  const applicable = getApplicableTenants_(payload.periodStart, payload.periodEnd);
  const divisor = Math.max(1, applicable.length);
  const shareEach = fixedCharges / divisor;

  const rowData = new Array(headers.length).fill('');
  const setCol = (name, val) => { const idx = headers.indexOf(name); if (idx !== -1) rowData[idx] = val; };

  setCol('Bill_ID', billId);
  setCol('Bill_Type', billType);
  setCol('Billing_Month', (payload.periodEnd || '').slice(0, 7));
  setCol('Reading_Date', payload.periodEnd || '');
  setCol('Period_Start', payload.periodStart || '');
  setCol('Period_End', payload.periodEnd || '');
  setCol('Total_Bill_Amount', totalAmount);
  setCol('Arrears', arrears);
  setCol('Common_Charges', commonCharges);
  setCol('Fixed_Charges', fixedCharges);
  setCol('Unit_Rate', unitRate);
  setCol('Active_Tenants_Count', applicable.length);
  setCol('Notes', payload.notes || '');

  sh.getRange(nextRow, 1, 1, rowData.length).setValues([rowData]);

  const netBillable = Math.max(0, totalAmount + arrears - commonCharges);
  applicable.forEach(t => {
    const isSole = applicable.length === 1;
    savePeriodCharges_(adminToken, {
      apiKey: payload.apiKey,
      billType: billType,
      billId: billId,
      floor: t.Floor,
      periodStart: payload.periodStart || '',
      periodEnd: payload.periodEnd || '',
      readingDate: payload.periodEnd || '',
      currUnits: 0,
      unitRate: unitRate,
      fixedShare: isSole && fixedCharges <= 0 ? 0 : shareEach,
      waterBill: billType === 'Water' ? (netBillable / divisor) : 0,
      overrideNetAmount: isSole ? netBillable : undefined,
      skipSync: true
    });
  });

  return { ok: true, billId, applicableCount: applicable.length, shareEach };
}

function updateMainBill_(adminToken, payload) {
  requireAdmin_(adminToken, payload.apiKey);
  const ss = SpreadsheetApp.getActiveSpreadsheet();
  const sh = ss.getSheetByName('Main_Bills');
  const data = sh.getDataRange().getValues();
  const headerIdx = findHeaderRowIndex_(sh);
  const headers = ensureHeaders_(sh, headerIdx + 1, [
    'Bill_Type', 'Period_Start', 'Period_End', 'Arrears', 'Common_Charges', 'Unit_Rate', 'Fixed_Charges'
  ]);
  const billIdCol = headers.indexOf('Bill_ID');
  const targetId = String(payload.billId || '').trim();
  let rowNum = -1;
  for (let i = headerIdx + 1; i < data.length; i++) {
    if (String(data[i][billIdCol]).trim() === targetId) { rowNum = i + 1; break; }
  }
  if (rowNum === -1) return { ok: false, error: 'Main bill not found: ' + targetId };

  const setVal = (name, val) => { const idx = headers.indexOf(name); if (idx !== -1) sh.getRange(rowNum, idx + 1).setValue(val); };
  setVal('Bill_Type', payload.billType || 'Electricity');
  setVal('Period_Start', payload.periodStart || '');
  setVal('Period_End', payload.periodEnd || '');
  setVal('Reading_Date', payload.periodEnd || '');
  setVal('Total_Bill_Amount', toNum_(payload.totalAmount));
  setVal('Arrears', toNum_(payload.arrears));
  setVal('Common_Charges', toNum_(payload.commonCharges));
  setVal('Fixed_Charges', toNum_(payload.fixedCharges));
  setVal('Unit_Rate', toNum_(payload.unitRate) || DEFAULT_UNIT_RATE);
  setVal('Notes', payload.notes || '');

  syncFixedSharesForBill_(targetId);
  return { ok: true, billId: targetId };
}

function saveTenant_(adminToken, payload) {
  requireAdmin_(adminToken, payload.apiKey);
  const ss = SpreadsheetApp.getActiveSpreadsheet();
  const sh = ss.getSheetByName('Tenants_Admin');
  const headerRow = findHeaderRowIndex_(sh) + 1;
  const headers = ensureHeaders_(sh, headerRow, ['Access_Key']);
  const nextRow = Math.max(sh.getLastRow() + 1, headerRow + 1);
  const tenantId = payload.tenantId || ('T-' + Math.floor(100 + Math.random() * 900));
  const accessKey = payload.accessKey || Utilities.getUuid().replace(/-/g, '').slice(0, 12);
  const floorPage = 'tenant.html?k=' + encodeURIComponent(accessKey);

  const rowData = new Array(headers.length).fill('');
  const setCol = (name, val) => { const idx = headers.indexOf(name); if (idx !== -1) rowData[idx] = val; };
  setCol('Tenant_ID', tenantId);
  setCol('Floor', payload.floor);
  setCol('Tenant_Name', payload.name);
  setCol('Phone_WhatsApp', payload.phone || '');
  setCol('Email', payload.email || '');
  setCol('Move_In_Date', payload.moveInDate);
  setCol('Move_Out_Date', payload.moveOutDate || '');
  setCol('Starting_Reading', toNum_(payload.startingReading));
  setCol('Status', payload.status || 'Active');
  setCol('Dashboard_Link', floorPage);
  setCol('Default_Maintenance', toNum_(payload.defaultMaintenance));
  setCol('Opening_Balance', toNum_(payload.openingBalance));
  setCol('Access_Key', accessKey);
  sh.getRange(nextRow, 1, 1, rowData.length).setValues([rowData]);
  return { ok: true, tenantId, floorPage, accessKey };
}

function savePeriodCharges_(adminToken, payload) {
  requireAdmin_(adminToken, payload.apiKey);
  const ss = SpreadsheetApp.getActiveSpreadsheet();
  const tenantsSh = ss.getSheetByName('Tenants_Admin');
  const tVals = tenantsSh.getDataRange().getValues();
  const tHeaderIdx = findHeaderRowIndex_(tenantsSh);
  const tHeaders = tVals[tHeaderIdx].map(h => String(h).trim());
  const tFloorIdx = tHeaders.indexOf('Floor');
  const tStatusIdx = tHeaders.indexOf('Status');
  const tMoveInIdx = tHeaders.indexOf('Move_In_Date');
  const tIdIdx = tHeaders.indexOf('Tenant_ID');
  const tNameIdx = tHeaders.indexOf('Tenant_Name');
  const tOpenBalIdx = tHeaders.indexOf('Opening_Balance');

  let matchedTenant = null;
  for (let i = tHeaderIdx + 1; i < tVals.length; i++) {
    if (String(tVals[i][tFloorIdx]).trim() === payload.floor && String(tVals[i][tStatusIdx]).trim() === 'Active') {
      matchedTenant = {
        id: tVals[i][tIdIdx], name: tVals[i][tNameIdx], moveInDate: tVals[i][tMoveInIdx],
        openingBalance: tOpenBalIdx !== -1 ? toNum_(tVals[i][tOpenBalIdx]) : 0
      };
      break;
    }
  }

  const billType = String(payload.billType || 'Electricity').trim();
  const startDateStr = payload.periodStart || payload.readingDate || '';
  const endDateStr = payload.periodEnd || payload.readingDate || '';
  const billDate = parseDateSafe_(endDateStr);
  const moveInDate = matchedTenant ? parseDateSafe_(matchedTenant.moveInDate) : null;
  const isPreOccupancy = Boolean(matchedTenant && billDate && moveInDate && billDate < moveInDate);
  const liabilityStatus = !matchedTenant ? 'Vacant' : (isPreOccupancy ? 'Exempt - Pre-Occupancy' : 'Liable');

  const applicable = getApplicableTenants_(startDateStr, endDateStr);
  const divisor = Math.max(1, applicable.length);
  const totalFixedForPeriod = toNum_(payload.totalFixedCharges);
  const fixedShare = payload.fixedShare !== undefined && payload.fixedShare !== ''
    ? toNum_(payload.fixedShare)
    : (totalFixedForPeriod / divisor);

  const unitRate = toNum_(payload.unitRate) || DEFAULT_UNIT_RATE;
  let prevReading = toNum_(payload.prevReading);
  let currReading = toNum_(payload.currReading);
  let currUnits = toNum_(payload.currUnits);

  if (currReading > 0 && currUnits <= 0) {
    if (!prevReading) {
      const latest = getLatestReading_(payload.floor, endDateStr);
      prevReading = latest ? toNum_(latest.Curr_Reading) : 0;
    }
    currUnits = Math.max(0, currReading - prevReading);
  }

  const elecCharge = billType === 'Electricity' ? (currUnits * unitRate) : 0;
  const maintCharge = billType === 'Maintenance' ? toNum_(payload.maintenance) : 0;
  const waterCharge = billType === 'Water' ? toNum_(payload.waterBill) : 0;
  const commonDed = toNum_(payload.commonCharges);

  const periodNet = isPreOccupancy
    ? 0
    : (payload.overrideNetAmount !== undefined
        ? toNum_(payload.overrideNetAmount)
        : Math.max(0, elecCharge + fixedShare + maintCharge + waterCharge - commonDed));

  const subRows = readSheetObjects_('Sub_Meters_Billing');
  let pendingOldBalance = payload.oldBalance !== undefined && payload.oldBalance !== '' ? toNum_(payload.oldBalance) : (matchedTenant ? matchedTenant.openingBalance : 0);
  if (matchedTenant && (payload.oldBalance === undefined || payload.oldBalance === '')) {
    subRows
      .filter(r => String(r.Tenant_ID).trim() === String(matchedTenant.id).trim() && String(r.Payment_Status).trim() === 'Pending')
      .forEach(r => { pendingOldBalance += toNum_(r.Bill_Amount); });
  }
  const totalBillWithOld = isPreOccupancy ? 0 : (periodNet + pendingOldBalance);

  const sh = ss.getSheetByName('Sub_Meters_Billing');
  const headerRow = findHeaderRowIndex_(sh) + 1;
  const headers = ensureHeaders_(sh, headerRow, [
    'Period_Start', 'Period_End', 'Bill_Type', 'Prev_Reading', 'Curr_Reading', 'Curr_Units', 'Fixed_Share',
    'Owner_Deduction_Total', 'Old_Balance', 'Total_Bill_With_Old', 'Paid_By'
  ]);
  const nextRow = Math.max(sh.getLastRow() + 1, headerRow + 1);
  const rowData = new Array(headers.length).fill('');
  const setCol = (name, val) => { const idx = headers.indexOf(name); if (idx !== -1) rowData[idx] = val; };

  const entryId = 'ENT-' + Math.floor(10000 + Math.random() * 90000);
  setCol('Entry_ID', entryId);
  setCol('Bill_ID', payload.billId || '');
  setCol('Reading_Date', endDateStr);
  setCol('Floor', payload.floor);
  setCol('Tenant_ID', matchedTenant ? matchedTenant.id : '');
  setCol('Tenant_Name', matchedTenant ? matchedTenant.name : 'Vacant');
  setCol('Billing_Mode', billType);
  setCol('Bill_Type', billType);
  setCol('Prev_Reading', prevReading);
  setCol('Curr_Reading', currReading);
  setCol('Curr_Units', currUnits);
  setCol('Electricity_Charge', isPreOccupancy ? 0 : elecCharge.toFixed(2));
  setCol('Fixed_Share', isPreOccupancy ? 0 : fixedShare.toFixed(2));
  setCol('Maintenance_Charges', isPreOccupancy ? 0 : maintCharge.toFixed(2));
  setCol('Water_Bill', isPreOccupancy ? 0 : waterCharge.toFixed(2));
  setCol('Owner_Deduction_Total', commonDed.toFixed(2));
  setCol('Bill_Amount', periodNet.toFixed(2));
  setCol('Payment_Status', isPreOccupancy ? 'Exempt' : 'Pending');
  setCol('Liability_Status', liabilityStatus);
  setCol('Period_Start', startDateStr);
  setCol('Period_End', endDateStr);
  setCol('Old_Balance', pendingOldBalance.toFixed(2));
  setCol('Total_Bill_With_Old', totalBillWithOld.toFixed(2));
  setCol('Paid_By', '');

  sh.getRange(nextRow, 1, 1, rowData.length).setValues([rowData]);

  if (!payload.skipSync && payload.billId) {
    syncFixedSharesForBill_(payload.billId);
  }

  return { ok: true, entryId, liabilityStatus, fixedShare, divisor, periodNet, pendingOldBalance, totalBillWithOld };
}

function updatePeriodBill_(adminToken, payload) {
  requireAdmin_(adminToken, payload.apiKey);
  const ss = SpreadsheetApp.getActiveSpreadsheet();
  const sh = ss.getSheetByName('Sub_Meters_Billing');
  const data = sh.getDataRange().getValues();
  const headerIdx = findHeaderRowIndex_(sh);
  const headers = ensureHeaders_(sh, headerIdx + 1, [
    'Period_Start', 'Period_End', 'Bill_Type', 'Prev_Reading', 'Curr_Reading', 'Curr_Units', 'Fixed_Share',
    'Owner_Deduction_Total', 'Old_Balance', 'Total_Bill_With_Old', 'Paid_By'
  ]);
  const entryCol = headers.indexOf('Entry_ID');
  const billIdCol = headers.indexOf('Bill_ID');
  const targetEntry = String(payload.entryId || '').trim();
  let rowNum = -1;
  let linkedBillId = payload.billId || '';
  for (let i = headerIdx + 1; i < data.length; i++) {
    if (String(data[i][entryCol]).trim() === targetEntry) {
      rowNum = i + 1;
      if (!linkedBillId) linkedBillId = String(data[i][billIdCol] || '').trim();
      break;
    }
  }
  if (rowNum === -1) return { ok: false, error: 'Bill entry not found: ' + targetEntry };

  const billType = String(payload.billType || 'Electricity').trim();
  const unitRate = toNum_(payload.unitRate) || DEFAULT_UNIT_RATE;
  const prevReading = toNum_(payload.prevReading);
  const currReading = toNum_(payload.currReading);
  const currUnits = currReading > prevReading ? (currReading - prevReading) : toNum_(payload.currUnits);
  const fixedShare = toNum_(payload.fixedShare);
  const elecCharge = billType === 'Electricity' ? (currUnits * unitRate) : 0;
  const maintCharge = billType === 'Maintenance' ? toNum_(payload.maintenance) : 0;
  const waterCharge = billType === 'Water' ? toNum_(payload.waterBill) : 0;
  const commonDed = toNum_(payload.commonCharges);
  const oldBal = toNum_(payload.oldBalance);
  const periodNet = Math.max(0, elecCharge + fixedShare + maintCharge + waterCharge - commonDed);
  const totalWithOld = periodNet + oldBal;

  const setVal = (name, val) => { const idx = headers.indexOf(name); if (idx !== -1) sh.getRange(rowNum, idx + 1).setValue(val); };
  setVal('Bill_Type', billType);
  setVal('Billing_Mode', billType);
  setVal('Period_Start', payload.periodStart || '');
  setVal('Period_End', payload.periodEnd || '');
  setVal('Reading_Date', payload.periodEnd || '');
  setVal('Prev_Reading', prevReading);
  setVal('Curr_Reading', currReading);
  setVal('Curr_Units', currUnits);
  setVal('Fixed_Share', fixedShare.toFixed(2));
  setVal('Electricity_Charge', elecCharge.toFixed(2));
  setVal('Maintenance_Charges', maintCharge.toFixed(2));
  setVal('Water_Bill', waterCharge.toFixed(2));
  setVal('Owner_Deduction_Total', commonDed.toFixed(2));
  setVal('Bill_Amount', periodNet.toFixed(2));
  setVal('Old_Balance', oldBal.toFixed(2));
  setVal('Total_Bill_With_Old', totalWithOld.toFixed(2));
  if (payload.paymentStatus) setVal('Payment_Status', payload.paymentStatus);
  if (payload.paidBy !== undefined) setVal('Paid_By', payload.paidBy);

  if (linkedBillId) syncFixedSharesForBill_(linkedBillId);
  return { ok: true, entryId: targetEntry };
}

function markBillPaid_(adminToken, payload) {
  requireAdmin_(adminToken, payload.apiKey);
  const ss = SpreadsheetApp.getActiveSpreadsheet();
  const sh = ss.getSheetByName('Sub_Meters_Billing');
  const data = sh.getDataRange().getValues();
  const headerIdx = findHeaderRowIndex_(sh);
  const headers = ensureHeaders_(sh, headerIdx + 1, ['Paid_Date', 'Paid_By']);
  const entryCol = headers.indexOf('Entry_ID');
  const statusCol = headers.indexOf('Payment_Status');
  const paidDateCol = headers.indexOf('Paid_Date');
  const paidByCol = headers.indexOf('Paid_By');
  const targetEntry = String(payload.entryId || '').trim();
  const today = new Date().toISOString().slice(0, 10);

  for (let i = headerIdx + 1; i < data.length; i++) {
    if (String(data[i][entryCol]).trim() === targetEntry) {
      sh.getRange(i + 1, statusCol + 1).setValue('Paid');
      if (paidDateCol !== -1) sh.getRange(i + 1, paidDateCol + 1).setValue(today);
      if (paidByCol !== -1) sh.getRange(i + 1, paidByCol + 1).setValue(String(payload.paidBy || 'Owner').trim());
      return { ok: true, entryId: targetEntry, paidDate: today, paidBy: String(payload.paidBy || 'Owner').trim() };
    }
  }
  return { ok: false, error: 'Entry not found: ' + targetEntry };
}

function markAllBillsPaid_(adminToken, payload) {
  requireAdmin_(adminToken, payload.apiKey);
  const ss = SpreadsheetApp.getActiveSpreadsheet();
  const sh = ss.getSheetByName('Sub_Meters_Billing');
  const data = sh.getDataRange().getValues();
  const headerIdx = findHeaderRowIndex_(sh);
  if (data.length <= headerIdx + 1) return { ok: true, updated: 0 };
  const headers = ensureHeaders_(sh, headerIdx + 1, ['Paid_Date', 'Paid_By']);
  const statusCol = headers.indexOf('Payment_Status');
  const paidDateCol = headers.indexOf('Paid_Date');
  const paidByCol = headers.indexOf('Paid_By');
  const billIdCol = headers.indexOf('Bill_ID');
  const billIdFilter = payload.billId || '';
  const paidByVal = String(payload.paidBy || 'Owner').trim();
  const today = new Date().toISOString().slice(0, 10);
  let updated = 0;
  for (let i = headerIdx + 1; i < data.length; i++) {
    const matchesBill = !billIdFilter || String(data[i][billIdCol]).trim() === String(billIdFilter).trim();
    if (matchesBill && String(data[i][statusCol]).trim() === 'Pending') {
      sh.getRange(i + 1, statusCol + 1).setValue('Paid');
      if (paidDateCol !== -1) sh.getRange(i + 1, paidDateCol + 1).setValue(today);
      if (paidByCol !== -1) sh.getRange(i + 1, paidByCol + 1).setValue(paidByVal);
      updated++;
    }
  }
  return { ok: true, updated, paidBy: paidByVal };
}

function sendBillToTenant_(adminToken, payload) {
  requireAdmin_(adminToken, payload.apiKey);
  const subject = `SL TOWER Bill — ${payload.floor} (${payload.billingMonth || ''})`;
  const body = `Hello ${payload.tenantName},\n\n`
    + `Your SL TOWER bill for ${payload.floor} Floor:\n`
    + `• Period: ${payload.period || ''}\n`
    + `• Units: ${payload.units || 0}\n`
    + `• Current Period Net: ₹${payload.amount}\n`
    + `• Total Balance Due: ₹${payload.totalDue || payload.amount}\n`
    + (payload.pageUrl ? `• Your Private Tenant Link: ${payload.pageUrl}\n` : '')
    + `\nThank you!`;
  if (payload.email) MailApp.sendEmail(payload.email, subject, body);
  const digits = String(payload.phone || '').replace(/\D/g, '');
  const waLink = digits ? `https://wa.me/${digits}?text=${encodeURIComponent(body)}` : '';
  return { ok: true, waLink, message: body };
}
