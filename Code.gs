const CONFIG = {
  spreadsheetId: '1_7YgX1IhJxAoVDKvQEs0qu5_zoyZPBDXuGKIZbkrMFw',
  sheets: {
    cars: '車両マスタ',
    records: '利用記録',
    status: '現在状況',
  },
};

const HEADERS = {
  cars: ['車両ID', '車両名', 'ナンバー', '所属拠点', '使用可否', '備考'],
  records: [
    '利用ID',
    '車両ID',
    '利用者名',
    '利用開始日時',
    '返却予定日時',
    '実返却日時',
    '出発場所',
    '返却場所',
    '行先',
    '現在ステータス',
    '備考',
    '入力日時',
  ],
  status: ['車両ID', '車両名', '現在ステータス', '現在利用者', '返却予定日時', '現在場所', '最終更新日時'],
};

const STATUS = {
  available: '空き',
  inUse: '使用中',
  returned: '返却済み',
  tentative: '仮予約',
};

function onOpen() {
  SpreadsheetApp.getUi()
    .createMenu('営業車POC')
    .addItem('初期化（シート作成/ヘッダー設定）', 'initSpreadsheet')
    .addToUi();
}

function initSpreadsheet() {
  const ss = openSpreadsheet_();
  ensureSheetWithHeader_(ss, CONFIG.sheets.cars, HEADERS.cars);
  ensureSheetWithHeader_(ss, CONFIG.sheets.records, HEADERS.records);
  ensureSheetWithHeader_(ss, CONFIG.sheets.status, HEADERS.status);
  return { ok: true };
}

function doGet(e) {
  try {
    const action = safeGet_(e, 'parameter', 'action') || '';

    if (action === 'getCarList') return jsonOk_({ cars: getCarList_() });
    if (action === 'getCurrentStatus') return jsonOk_({ statuses: getCurrentStatus_() });
    if (action === 'getActiveRecords') return jsonOk_({ activeRecords: getActiveRecords_() });

    return jsonError_('Unknown action. Use ?action=getCurrentStatus / getCarList / getActiveRecords');
  } catch (err) {
    return jsonError_(String(err && err.stack ? err.stack : err));
  }
}

function doPost(e) {
  try {
    const body = parseBody_(e);
    const action = (body && body.action) || safeGet_(e, 'parameter', 'action') || '';
    const payload = (body && body.payload) || body || {};

    if (action === 'checkout') return jsonOk_({ result: checkout_(payload) });
    if (action === 'return') return jsonOk_({ result: return_(payload) });

    return jsonError_('Unknown action. Use POST with {action:"checkout"|"return", payload:{...}}');
  } catch (err) {
    return jsonError_(String(err && err.stack ? err.stack : err));
  }
}

function checkout_(payload) {
  const lock = LockService.getScriptLock();
  lock.waitLock(15000);
  try {
    initSpreadsheet();

    const carId = requiredString_(payload.carId, 'carId');
    const userName = requiredString_(payload.userName, 'userName');
    const startAtMs = requiredNumber_(payload.startAtMs, 'startAtMs');
    const plannedReturnAtMs = requiredNumber_(payload.plannedReturnAtMs, 'plannedReturnAtMs');
    if (plannedReturnAtMs < startAtMs) {
      throw new Error('返却予定日時は利用開始日時より後を指定してください');
    }
    const fromLocation = requiredString_(payload.fromLocation, 'fromLocation');
    const destination = optionalString_(payload.destination);
    const note = optionalString_(payload.note);

    const ss = openSpreadsheet_();
    const carsSheet = ss.getSheetByName(CONFIG.sheets.cars);
    const statusSheet = ss.getSheetByName(CONFIG.sheets.status);
    const recordsSheet = ss.getSheetByName(CONFIG.sheets.records);

    const car = findCarById_(carsSheet, carId);
    if (!car) throw new Error('車両IDが見つかりません: ' + carId);
    if (!isCarEnabled_(car)) throw new Error('この車両は使用不可です: ' + carId);

    const current = findCurrentStatusByCarId_(statusSheet, carId);
    if (current && String(current['現在ステータス'] || '') === STATUS.inUse) {
      throw new Error('この車両はすでに使用中です: ' + carId);
    }
    const active = findActiveRecordByCarId_(recordsSheet, carId);
    if (active) {
      throw new Error('この車両はすでに使用中です: ' + carId);
    }

    const recordId = makeRecordId_();
    const now = new Date();

    const row = buildRowByHeaders_(HEADERS.records, {
      利用ID: recordId,
      車両ID: carId,
      利用者名: userName,
      利用開始日時: new Date(startAtMs),
      返却予定日時: new Date(plannedReturnAtMs),
      実返却日時: '',
      出発場所: fromLocation,
      返却場所: '',
      行先: destination,
      現在ステータス: STATUS.inUse,
      備考: note,
      入力日時: now,
    });
    recordsSheet.appendRow(row);

    upsertCurrentStatus_(statusSheet, {
      carId,
      carName: String(car['車両名'] || ''),
      status: STATUS.inUse,
      userName,
      plannedReturnAt: new Date(plannedReturnAtMs),
      currentLocation: fromLocation,
      updatedAt: now,
    });

    return { recordId };
  } finally {
    lock.releaseLock();
  }
}

function return_(payload) {
  const lock = LockService.getScriptLock();
  lock.waitLock(15000);
  try {
    initSpreadsheet();

    const recordId = optionalString_(payload.recordId);
    const carId = optionalString_(payload.carId);
    const returnAtMs = requiredNumber_(payload.returnAtMs, 'returnAtMs');
    const returnLocation = requiredString_(payload.returnLocation, 'returnLocation');
    const note = optionalString_(payload.note);

    if (!recordId && !carId) {
      throw new Error('recordId か carId のどちらかが必要です');
    }

    const ss = openSpreadsheet_();
    const recordsSheet = ss.getSheetByName(CONFIG.sheets.records);
    const statusSheet = ss.getSheetByName(CONFIG.sheets.status);

    const rec = recordId
      ? findRecordById_(recordsSheet, recordId)
      : findActiveRecordByCarId_(recordsSheet, carId);

    if (!rec) throw new Error('返却対象の利用記録が見つかりません');
    const st = String(rec['現在ステータス'] || '');
    const actual = rec['実返却日時'];
    const hasActual = actual instanceof Date ? !isNaN(actual.getTime()) : Boolean(String(actual || '').trim());
    if (st !== STATUS.inUse || hasActual) {
      throw new Error('この利用記録は使用中ではありません（既に返却済みの可能性）');
    }
    const targetCarId = String(rec['車両ID'] || carId || '');
    const carsSheet = ss.getSheetByName(CONFIG.sheets.cars);
    const car = targetCarId ? findCarById_(carsSheet, targetCarId) : null;
    const carName = car ? String(car['車両名'] || '') : '';

    const rowNum = rec._rowNumber;
    const headers = getHeaderRow_(recordsSheet);
    const headerMap = headerIndexMap_(headers);
    const lastCol = headers.length;
    const currentRow = recordsSheet.getRange(rowNum, 1, 1, lastCol).getValues()[0];

    const existingNote = String(currentRow[headerMap['備考']] || '');
    const nextNote = mergeNote_(existingNote, note);

    currentRow[headerMap['実返却日時']] = new Date(returnAtMs);
    currentRow[headerMap['返却場所']] = returnLocation;
    currentRow[headerMap['現在ステータス']] = STATUS.returned;
    currentRow[headerMap['備考']] = nextNote;

    recordsSheet.getRange(rowNum, 1, 1, lastCol).setValues([currentRow]);

    const now = new Date();
    upsertCurrentStatus_(statusSheet, {
      carId: targetCarId,
      carName,
      status: STATUS.available,
      userName: '',
      plannedReturnAt: '',
      currentLocation: returnLocation,
      updatedAt: now,
    });

    return { recordId: String(rec['利用ID'] || recordId || '') };
  } finally {
    lock.releaseLock();
  }
}

function getCarList_() {
  initSpreadsheet();
  const ss = openSpreadsheet_();
  const sheet = ss.getSheetByName(CONFIG.sheets.cars);
  const rows = readObjects_(sheet);
  return rows
    .map((r) => ({
      carId: String(r['車両ID'] || ''),
      carName: String(r['車両名'] || ''),
      number: String(r['ナンバー'] || ''),
      base: String(r['所属拠点'] || ''),
      enabled: isCarEnabled_(r),
      note: String(r['備考'] || ''),
    }))
    .filter((c) => c.carId && c.carName);
}

function getCurrentStatus_() {
  initSpreadsheet();
  const ss = openSpreadsheet_();
  const carsSheet = ss.getSheetByName(CONFIG.sheets.cars);
  const statusSheet = ss.getSheetByName(CONFIG.sheets.status);
  const recordsSheet = ss.getSheetByName(CONFIG.sheets.records);

  const cars = readObjects_(carsSheet)
    .map((r) => ({
      carId: String(r['車両ID'] || ''),
      carName: String(r['車両名'] || ''),
      base: String(r['所属拠点'] || ''),
      enabled: isCarEnabled_(r),
    }))
    .filter((c) => c.carId && c.carName);

  const statusRows = readObjects_(statusSheet);
  const statusByCarId = {};
  statusRows.forEach((s) => {
    const carId = String(s['車両ID'] || '');
    if (!carId) return;
    statusByCarId[carId] = {
      carId,
      carName: String(s['車両名'] || ''),
      status: String(s['現在ステータス'] || ''),
      userName: String(s['現在利用者'] || ''),
      plannedReturnAt: formatDateTime_(s['返却予定日時']),
      plannedReturnAtMs: toMs_(s['返却予定日時']),
      currentLocation: String(s['現在場所'] || ''),
      updatedAt: formatDateTime_(s['最終更新日時']),
      updatedAtMs: toMs_(s['最終更新日時']),
    };
  });

  const activeRecords = getActiveRecordsFromSheet_(recordsSheet);
  const activeByCarId = {};
  activeRecords.forEach((r) => {
    const carId = String(r['車両ID'] || '');
    if (!carId) return;
    activeByCarId[carId] = r;
  });

  const out = [];
  const seen = {};

  cars.forEach((c) => {
    const s = statusByCarId[c.carId];
    const r = activeByCarId[c.carId];
    const status = r ? STATUS.inUse : s && s.status ? s.status : STATUS.available;
    const userName = r ? String(r['利用者名'] || '') : s ? s.userName : '';
    const plannedReturnAt = r ? formatDateTime_(r['返却予定日時']) : s ? s.plannedReturnAt : '';
    const plannedReturnAtMs = r ? toMs_(r['返却予定日時']) : s ? s.plannedReturnAtMs : null;
    const currentLocation =
      s && s.currentLocation
        ? s.currentLocation
        : r
          ? String(r['出発場所'] || '')
          : c.base;
    const updatedAt =
      s && s.updatedAt
        ? s.updatedAt
        : r
          ? formatDateTime_(r['入力日時'])
          : '';
    const updatedAtMs =
      s && s.updatedAtMs != null
        ? s.updatedAtMs
        : r
          ? toMs_(r['入力日時'])
          : null;

    out.push({
      carId: c.carId,
      carName: s && s.carName ? s.carName : c.carName,
      enabled: c.enabled,
      base: c.base,
      status,
      userName,
      plannedReturnAt,
      plannedReturnAtMs,
      currentLocation,
      updatedAt,
      updatedAtMs,
      destination: r ? String(r['行先'] || '') : '',
      fromLocation: r ? String(r['出発場所'] || '') : '',
      recordId: r ? String(r['利用ID'] || '') : '',
      startAt: r ? formatDateTime_(r['利用開始日時']) : '',
      startAtMs: r ? toMs_(r['利用開始日時']) : null,
    });
    seen[c.carId] = true;
  });

  Object.keys(statusByCarId).forEach((carId) => {
    if (seen[carId]) return;
    const s = statusByCarId[carId];
    const r = activeByCarId[carId];
    const status = r ? STATUS.inUse : s && s.status ? s.status : STATUS.available;
    out.push({
      carId,
      carName: s.carName,
      enabled: true,
      base: '',
      status,
      userName: r ? String(r['利用者名'] || '') : s.userName,
      plannedReturnAt: r ? formatDateTime_(r['返却予定日時']) : s.plannedReturnAt,
      plannedReturnAtMs: r ? toMs_(r['返却予定日時']) : s.plannedReturnAtMs,
      currentLocation: s.currentLocation || (r ? String(r['出発場所'] || '') : ''),
      updatedAt: s.updatedAt || (r ? formatDateTime_(r['入力日時']) : ''),
      updatedAtMs: s.updatedAtMs != null ? s.updatedAtMs : r ? toMs_(r['入力日時']) : null,
      destination: r ? String(r['行先'] || '') : '',
      fromLocation: r ? String(r['出発場所'] || '') : '',
      recordId: r ? String(r['利用ID'] || '') : '',
      startAt: r ? formatDateTime_(r['利用開始日時']) : '',
      startAtMs: r ? toMs_(r['利用開始日時']) : null,
    });
  });

  return out;
}

function getActiveRecords_() {
  initSpreadsheet();
  const ss = openSpreadsheet_();
  const recordsSheet = ss.getSheetByName(CONFIG.sheets.records);
  return getActiveRecordsFromSheet_(recordsSheet).map((r) => ({
    recordId: String(r['利用ID'] || ''),
    carId: String(r['車両ID'] || ''),
    userName: String(r['利用者名'] || ''),
    startAt: formatDateTime_(r['利用開始日時']),
    plannedReturnAt: formatDateTime_(r['返却予定日時']),
    plannedReturnAtMs: toMs_(r['返却予定日時']),
    fromLocation: String(r['出発場所'] || ''),
    destination: String(r['行先'] || ''),
    note: String(r['備考'] || ''),
  }));
}

function getActiveRecordsFromSheet_(recordsSheet) {
  const rows = readObjects_(recordsSheet);
  return rows.filter((r) => {
    const st = String(r['現在ステータス'] || '');
    const actual = r['実返却日時'];
    const hasActual = actual instanceof Date ? !isNaN(actual.getTime()) : Boolean(String(actual || '').trim());
    return st === STATUS.inUse && !hasActual;
  });
}

function upsertCurrentStatus_(statusSheet, data) {
  const headers = getHeaderRow_(statusSheet);
  const headerMap = headerIndexMap_(headers);
  const lastCol = headers.length;

  const all = readObjects_(statusSheet);
  const found = all.find((r) => String(r['車両ID'] || '') === String(data.carId || ''));
  const rowNum = found ? found._rowNumber : statusSheet.getLastRow() + 1;

  if (!found) {
    const baseRow = new Array(lastCol).fill('');
    baseRow[headerMap['車両ID']] = data.carId;
    baseRow[headerMap['車両名']] = data.carName || '';
    baseRow[headerMap['現在ステータス']] = data.status || '';
    baseRow[headerMap['現在利用者']] = data.userName || '';
    baseRow[headerMap['返却予定日時']] = data.plannedReturnAt || '';
    baseRow[headerMap['現在場所']] = data.currentLocation || '';
    baseRow[headerMap['最終更新日時']] = data.updatedAt || new Date();
    statusSheet.getRange(rowNum, 1, 1, lastCol).setValues([baseRow]);
    return;
  }

  const currentRow = statusSheet.getRange(rowNum, 1, 1, lastCol).getValues()[0];
  if (data.carName) currentRow[headerMap['車両名']] = data.carName;
  currentRow[headerMap['現在ステータス']] = data.status || '';
  currentRow[headerMap['現在利用者']] = data.userName || '';
  currentRow[headerMap['返却予定日時']] = data.plannedReturnAt || '';
  currentRow[headerMap['現在場所']] = data.currentLocation || '';
  currentRow[headerMap['最終更新日時']] = data.updatedAt || new Date();
  statusSheet.getRange(rowNum, 1, 1, lastCol).setValues([currentRow]);
}

function findCarById_(carsSheet, carId) {
  const rows = readObjects_(carsSheet);
  return rows.find((r) => String(r['車両ID'] || '') === String(carId || '')) || null;
}

function findCurrentStatusByCarId_(statusSheet, carId) {
  const rows = readObjects_(statusSheet);
  return rows.find((r) => String(r['車両ID'] || '') === String(carId || '')) || null;
}

function findRecordById_(recordsSheet, recordId) {
  const rows = readObjects_(recordsSheet);
  return rows.find((r) => String(r['利用ID'] || '') === String(recordId || '')) || null;
}

function findActiveRecordByCarId_(recordsSheet, carId) {
  const active = getActiveRecordsFromSheet_(recordsSheet);
  return active.find((r) => String(r['車両ID'] || '') === String(carId || '')) || null;
}

function ensureSheetWithHeader_(ss, sheetName, expectedHeaders) {
  let sheet = ss.getSheetByName(sheetName);
  if (!sheet) sheet = ss.insertSheet(sheetName);

  const lastRow = sheet.getLastRow();
  if (lastRow === 0) {
    sheet.getRange(1, 1, 1, expectedHeaders.length).setValues([expectedHeaders]);
    return sheet;
  }

  const currentHeaders = getHeaderRow_(sheet);
  const isAllBlank =
    currentHeaders.length === 0 || currentHeaders.every((h) => !String(h || '').trim());
  if (isAllBlank) {
    sheet.getRange(1, 1, 1, expectedHeaders.length).setValues([expectedHeaders]);
    return sheet;
  }

  if (currentHeaders.length < expectedHeaders.length) {
    throw new Error(
      'シート「' +
        sheetName +
        '」のヘッダー列数が不足しています。\\n期待: ' +
        expectedHeaders.join(',') +
        '\\n実際: ' +
        currentHeaders.join(',')
    );
  }

  const currentPrefix = currentHeaders.slice(0, expectedHeaders.length);
  const currentJoined = currentPrefix.join('|');
  const expectedJoined = expectedHeaders.join('|');
  if (currentJoined !== expectedJoined) {
    throw new Error(
      'シート「' +
        sheetName +
        '」のヘッダーが想定と一致しません。\\n期待: ' +
        expectedHeaders.join(',') +
        '\\n実際: ' +
        currentHeaders.join(',') +
        '\\n※末尾の追加列は許容されます（先頭からの並びが一致している必要があります）'
    );
  }
  return sheet;
}

function openSpreadsheet_() {
  if (CONFIG.spreadsheetId) return SpreadsheetApp.openById(CONFIG.spreadsheetId);
  return SpreadsheetApp.getActiveSpreadsheet();
}

function parseBody_(e) {
  const contents = safeGet_(e, 'postData', 'contents');
  if (!contents) return {};
  try {
    const parsed = JSON.parse(contents);
    return parsed && typeof parsed === 'object' ? parsed : {};
  } catch (_) {
    return { raw: contents };
  }
}

function jsonOk_(data) {
  return ContentService.createTextOutput(
    JSON.stringify({
      ok: true,
      ...data,
    })
  ).setMimeType(ContentService.MimeType.JSON);
}

function jsonError_(message) {
  return ContentService.createTextOutput(
    JSON.stringify({
      ok: false,
      error: String(message || 'error'),
    })
  ).setMimeType(ContentService.MimeType.JSON);
}

function readObjects_(sheet) {
  const values = sheet.getDataRange().getValues();
  if (!values || values.length < 2) return [];
  const headers = values[0].map((h) => String(h || '').trim());
  const out = [];
  for (let i = 1; i < values.length; i++) {
    const row = values[i];
    if (!row || row.every((c) => c === '' || c === null)) continue;
    const obj = {};
    for (let c = 0; c < headers.length; c++) {
      obj[headers[c]] = row[c];
    }
    obj._rowNumber = i + 1;
    out.push(obj);
  }
  return out;
}

function getHeaderRow_(sheet) {
  const width = sheet.getLastColumn();
  if (width === 0) return [];
  return sheet.getRange(1, 1, 1, width).getValues()[0].map((h) => String(h || '').trim());
}

function headerIndexMap_(headers) {
  const map = {};
  headers.forEach((h, idx) => {
    map[h] = idx;
  });
  return map;
}

function buildRowByHeaders_(headers, obj) {
  return headers.map((h) => (obj && Object.prototype.hasOwnProperty.call(obj, h) ? obj[h] : ''));
}

function formatDateTime_(value) {
  if (!value) return '';
  const d = value instanceof Date ? value : new Date(value);
  if (!(d instanceof Date) || isNaN(d.getTime())) return String(value);
  return Utilities.formatDate(d, Session.getScriptTimeZone(), 'yyyy-MM-dd HH:mm');
}

function toMs_(value) {
  if (!value) return null;
  const d = value instanceof Date ? value : new Date(value);
  const ms = d instanceof Date ? d.getTime() : NaN;
  return isNaN(ms) ? null : ms;
}

function makeRecordId_() {
  const ts = Utilities.formatDate(new Date(), Session.getScriptTimeZone(), 'yyyyMMddHHmmss');
  return 'R' + ts;
}

function safeGet_(obj, k1, k2) {
  if (!obj) return null;
  const a = obj[k1];
  if (!a) return null;
  return a[k2] != null ? a[k2] : null;
}

function requiredString_(v, name) {
  const s = String(v == null ? '' : v).trim();
  if (!s) throw new Error('必須項目が未入力です: ' + name);
  return s;
}

function optionalString_(v) {
  return String(v == null ? '' : v).trim();
}

function requiredNumber_(v, name) {
  const n = Number(v);
  if (!isFinite(n)) throw new Error('必須項目が不正です: ' + name);
  return n;
}

function isCarEnabled_(carRowObj) {
  const raw = carRowObj && carRowObj['使用可否'];
  const s = String(raw == null ? '' : raw).trim().toLowerCase();
  if (!s) return true;
  if (s === '不可' || s === 'ng' || s === 'no' || s === 'false' || s === '0') return false;
  return true;
}

function mergeNote_(existingNote, nextNote) {
  const a = String(existingNote || '').trim();
  const b = String(nextNote || '').trim();
  if (!b) return a;
  if (!a) return b;
  return a + '\n[返却] ' + b;
}

