const repository = require('./repository');
const { readWorkbookSafe, sheetToMatrix, sheetToObjects } = require('../../utils/excelReader');
const { MONTH_MAP } = require('../../utils/importValidator');

// Buat baca Data Excel maupun String Tanggal ("26 Des 2025", "15/07/2026", "2025-05-01") ke UTC 12:00:00 agar bebas geser timezone @db.Date
const excelDateToJSDate = (serial) => {
  if (serial === undefined || serial === null || serial === '') return null;

  if (serial instanceof Date) {
    if (isNaN(serial.getTime())) return null;
    const useUtc = serial.getUTCHours() === 0 && serial.getUTCMinutes() === 0;
    const y = useUtc ? serial.getUTCFullYear() : serial.getFullYear();
    const m = useUtc ? serial.getUTCMonth() : serial.getMonth();
    const d = useUtc ? serial.getUTCDate() : serial.getDate();
    if (y < 1940 || y > 2100) return null;
    return new Date(Date.UTC(y, m, d, 12, 0, 0));
  }

  if (typeof serial === 'number') {
    if (serial < 15000 || serial > 80000) return null;
    const d = new Date(Math.round((serial - 25569) * 86400 * 1000));
    if (isNaN(d.getTime()) || d.getUTCFullYear() < 1940 || d.getUTCFullYear() > 2100) return null;
    return new Date(Date.UTC(d.getUTCFullYear(), d.getUTCMonth(), d.getUTCDate(), 12, 0, 0));
  }

  let str = String(serial).replace(/\u00A0/g, ' ').trim();
  if (!str || str === '-' || str === '0') return null;

  // Format DD/MM/YYYY atau DD-MM-YYYY
  const dmyMatch = str.match(/^(\d{1,2})[-/](\d{1,2})[-/](\d{4})$/);
  if (dmyMatch) {
    const day = parseInt(dmyMatch[1], 10);
    const month = parseInt(dmyMatch[2], 10);
    const year = parseInt(dmyMatch[3], 10);
    if (month < 1 || month > 12 || day < 1 || day > 31 || year < 1940 || year > 2100) return null;
    const d = new Date(Date.UTC(year, month - 1, day, 12, 0, 0));
    return (d.getUTCMonth() === month - 1 && d.getUTCDate() === day) ? d : null;
  }

  // Format ISO YYYY-MM-DD atau YYYY/MM/DD
  const isoMatch = str.match(/^(\d{4})[-/](\d{1,2})[-/](\d{1,2})$/);
  if (isoMatch) {
    const year = parseInt(isoMatch[1], 10);
    const month = parseInt(isoMatch[2], 10);
    const day = parseInt(isoMatch[3], 10);
    if (month < 1 || month > 12 || day < 1 || day > 31 || year < 1940 || year > 2100) return null;
    const d = new Date(Date.UTC(year, month - 1, day, 12, 0, 0));
    return (d.getUTCMonth() === month - 1 && d.getUTCDate() === day) ? d : null;
  }

  const monthMap = {
    januari: 'January', jan: 'Jan',
    februari: 'February', feb: 'Feb', peb: 'Feb',
    maret: 'March', mar: 'Mar',
    april: 'April', apr: 'Apr',
    mei: 'May',
    juni: 'June', jun: 'Jun',
    juli: 'July', jul: 'Jul',
    agustus: 'August', agu: 'Aug', agt: 'Aug',
    september: 'September', sep: 'Sep', sept: 'Sep',
    oktober: 'October', okt: 'Oct',
    november: 'November', nov: 'Nov', nop: 'Nov',
    desember: 'December', des: 'Dec'
  };

  Object.keys(monthMap).forEach(indo => {
    const regex = new RegExp(`\\b${indo}\\b`, 'ig');
    str = str.replace(regex, monthMap[indo]);
  });
  str = str.replace(/^(\d{1,2})[-/\s]([A-Za-z]{3})[-/\s](\d{2})$/, '$1 $2 20$3');

  const date = new Date(str);
  if (isNaN(date.getTime()) || date.getFullYear() < 1940 || date.getFullYear() > 2100) return null;
  return new Date(Date.UTC(date.getFullYear(), date.getMonth(), date.getDate(), 12, 0, 0));
};

const parseMonthFromMap = (val) => {
  if (val === null || val === undefined || String(val).replace(/\u00A0/g, ' ').trim() === '') return null;
  const clean = String(val).replace(/\u00A0/g, ' ').trim();
  const num = Number(clean);
  if (!Number.isNaN(num) && num >= 1 && num <= 12) return Math.floor(num);
  return MONTH_MAP[clean.toLowerCase()] || null;
};

const extractCalendarDateParts = (dateObj) => {
  const shifted = dateObj.getUTCHours() >= 18
    ? new Date(dateObj.getTime() + 12 * 60 * 60 * 1000)
    : dateObj;
  return {
    year: shifted.getUTCFullYear(),
    month: shifted.getUTCMonth() + 1,
    iso: shifted.toISOString().slice(0, 10)
  };
};

const getValue = (row, targetKey) => {
  if (!row || typeof row !== 'object') return undefined;
  const target = targetKey.replace(/\u00A0/g, ' ').replace(/[^a-zA-Z0-9]/g, '').toLowerCase();
  let fallbackKey = null;
  for (const key of Object.keys(row)) {
    const norm = key.replace(/\u00A0/g, ' ').replace(/[^a-zA-Z0-9]/g, '').toLowerCase();
    if (norm === target) {
      if (fallbackKey === null) fallbackKey = key;
      const val = row[key];
      if (val !== undefined && val !== null && String(val).replace(/\u00A0/g, ' ').trim() !== '') {
        return val;
      }
    }
  }
  return fallbackKey !== null ? row[fallbackKey] : undefined;
};

const MOVEMENT_TYPE_LABELS = new Set([
  'VOLUNTARY',
  'INVOLUNTARY',
  'NONVOLUNTARY',
  'NON-VOLUNTARY',
  'NON VOLUNTARY',
  'SUKARELA',
  'PERUSAHAAN',
  '-'
]);

const cleanLabelUpper = (val) => {
  if (val === undefined || val === null) return '';
  return String(val).replace(/\u00A0/g, ' ').trim().replace(/\s+/g, ' ').toUpperCase();
};

const isMovementTypeLabel = (val) => {
  const clean = cleanLabelUpper(val);
  return !clean || MOVEMENT_TYPE_LABELS.has(clean);
};

const getValContaining = (row, ...substrings) => {
  for (const [k, v] of Object.entries(row)) {
    if (v === null || v === undefined || String(v).trim() === '') continue;
    const normKey = k.replace(/[^a-zA-Z0-9]/g, '').toLowerCase();
    // Jangan pernah membaca kolom tanggal (misal "TGL RESIGN/ HABIS KONTRAK") sebagai kolom alasan
    if (normKey.includes('tgl') || normKey.includes('tanggal') || normKey.includes('date')) continue;
    if (substrings.some(sub => normKey.includes(sub))) return v;
  }
  return undefined;
};

const determineReasonToko = (row) => {
  if (getValContaining(row, 'resignkasus', 'nonsop')) return 'RESIGN KASUS';
  if (getValContaining(row, 'resignsop')) return 'RESIGN SOP';
  if (getValContaining(row, 'habiskontrak')) return 'HABIS KONTRAK';
  if (getValContaining(row, 'closingtoko')) return 'CLOSING TOKO';
  if (getValContaining(row, 'alasanphk') || getValue(row, 'phk')) return 'PHK';
  return 'LAINNYA';
};

const getMovementType = (reason) => {
  const r = cleanLabelUpper(reason);
  if (!r) return 'VOLUNTARY';
  const involuntaryReasons = [
    'INVOLUNTARY', 'NONVOLUNTARY', 'NON-VOLUNTARY', 'NON VOLUNTARY',
    'PHK', 'LAYOFF', 'TERMINATION', 'CONTRACT EXPIRATION',
    'HABIS KONTRAK', 'PKWT BERAKHIR', 'PKWT FREELANCE BERAKHIR',
    'BERAKHIRNYA JANGKA WAKTU KONTRAK', 'CLOSING TOKO', 'RESIGN KASUS',
    'EFISIENSI', 'PELANGGARAN'
  ];
  const isInv = involuntaryReasons.some(inv => r.includes(inv));
  return isInv ? 'INVOLUNTARY' : 'VOLUNTARY';
};

const resolveMovementType = (row, defaultReason) => {
  const explicitTipe = cleanLabelUpper(
    getValue(row, 'tipeturnover') ||
    getValue(row, 'jeniskaryawankeluar') ||
    getValue(row, 'kategoripemisahankaryawan') ||
    ''
  );
  if (explicitTipe) {
    if (explicitTipe.includes('INVOLUNTARY') || explicitTipe.includes('NONVOLUNTARY') || explicitTipe.includes('NON-VOLUNTARY') || explicitTipe.includes('NON VOLUNTARY') || explicitTipe.includes('PHK')) {
      return 'INVOLUNTARY';
    }
    if (explicitTipe.includes('VOLUNTARY')) return 'VOLUNTARY';
    if (explicitTipe.includes('KONTRAK')) return 'CONTRACT_END';
  }

  const jenisPemisahan = cleanLabelUpper(getValue(row, 'jenispemisahankaryawan') || '');
  if (jenisPemisahan) {
    if (jenisPemisahan.includes('INVOLUNTARY') || jenisPemisahan.includes('NONVOLUNTARY') || jenisPemisahan.includes('PHK') || jenisPemisahan.includes('LAYOFF') || jenisPemisahan.includes('TERMINATION')) {
      return 'INVOLUNTARY';
    }
    if (jenisPemisahan.includes('VOLUNTARY') || jenisPemisahan.includes('RESIGN') || jenisPemisahan.includes('PENGUNDURAN')) {
      return 'VOLUNTARY';
    }
    if (jenisPemisahan.includes('KONTRAK') || jenisPemisahan.includes('CONTRACT') || jenisPemisahan.includes('PKWT')) {
      return 'CONTRACT_END';
    }
  }

  if (cleanLabelUpper(defaultReason).includes('HABIS KONTRAK')) return 'CONTRACT_END';
  return getMovementType(defaultReason);
};

// Pastikan kolom tipe ("Voluntary" / "Involuntary" di KATEGORI PEMISAHAN KARYAWAN) tidak pernah dijadikan nama kategori alasan PHK/Resign
const resolveReasonCategory = (row, movementType = 'VOLUNTARY') => {
  const candidates = [
    getValue(row, 'kategoriphk'),
    getValue(row, 'jenispemisahankaryawan'),
    getValue(row, 'alasan'),
    getValue(row, 'alasankeluar')
  ];
  for (const cand of candidates) {
    const clean = cleanLabelUpper(cand);
    if (clean && !isMovementTypeLabel(clean)) {
      return clean;
    }
  }
  return movementType === 'VOLUNTARY' ? 'RESIGNATION' : 'LAINNYA';
};

const normalizeDashboardMovement = (m) => {
  const rawType = cleanLabelUpper(m.movementType);
  const rawReason = cleanLabelUpper(m.reasonCategory);
  let effectiveType = rawType || 'VOLUNTARY';

  if (
    effectiveType === 'VOLUNTARY' &&
    ['INVOLUNTARY', 'NONVOLUNTARY', 'NON-VOLUNTARY', 'NON VOLUNTARY'].includes(rawReason)
  ) {
    effectiveType = 'INVOLUNTARY';
  }

  let effectiveReason = rawReason;
  if (isMovementTypeLabel(effectiveReason)) {
    effectiveReason = effectiveType === 'VOLUNTARY'
      ? 'RESIGNATION'
      : (effectiveType === 'CONTRACT_END' ? 'HABIS KONTRAK' : 'LAINNYA');
  }

  return { type: effectiveType, reason: effectiveReason };
};

// === MAIN BULK IMPORT LOGIC ===
const importBulkMovement = async (filePathOrWorkbook) => {
  const workbook = readWorkbookSafe(filePathOrWorkbook);
  const allFormattedData = [];

  // Saring sheet agar hanya membaca sheet yang berhubungan dengan Turnover / PHK
  let targetSheets = workbook.SheetNames.filter(name => {
    const lower = name.toLowerCase();
    return lower.includes('turnover') || lower.includes('turn over') || lower.includes('movement');
  });

  if (targetSheets.length === 0) {
    targetSheets = workbook.SheetNames.filter(name => {
      const lower = name.toLowerCase();
      return !['demografi', 'karyawan', 'pegawai', 'kehadiran', 'absensi', 'sales', 'wlkp', 'kasus', 'fraud', 'sp', 'phase', 'critical', 'visual', 'panduan'].some(k => lower.includes(k));
    });
  }

  if (targetSheets.length === 0) {
    targetSheets = [workbook.SheetNames[0]];
  }

  for (const sheetName of targetSheets) {
    const rawMatrix = sheetToMatrix(workbook.Sheets[sheetName]);
    if (rawMatrix.length === 0) continue;

    let headerRowIndex = -1;
    const scanLimit = Math.min(15, rawMatrix.length);
    for (let i = 0; i < scanLimit; i++) {
      const rowString = (rawMatrix[i] || []).join('').replace(/\u00A0/g, '').toUpperCase().replace(/\s+/g, '');
      if (rowString.includes('NAMAKARYAWAN')) {
        headerRowIndex = i;
        break;
      }
    }
    if (headerRowIndex === -1) {
      for (let i = 0; i < scanLimit; i++) {
        const rowString = (rawMatrix[i] || []).join('').replace(/\u00A0/g, '').toUpperCase().replace(/\s+/g, '');
        if (rowString.includes('NAMA') && (rowString.includes('RESIGN') || rowString.includes('KELUAR') || rowString.includes('PHK') || rowString.includes('DIVISI') || rowString.includes('SHOWROOM'))) {
          headerRowIndex = i;
          break;
        }
      }
    }
    if (headerRowIndex === -1) headerRowIndex = 0;

    const headers1 = rawMatrix[headerRowIndex] || [];
    const headers2 = rawMatrix[headerRowIndex + 1] || [];

    const h1Upper = headers1.join('').toUpperCase();
    const h2Upper = headers2.join('').toUpperCase();
    const combinedHeaderStr = h1Upper + h2Upper;
    const combinedNorm = combinedHeaderStr.replace(/[^A-Z0-9]/g, '');

    // Pastikan sheet Demografi Karyawan tidak pernah diproses sebagai Turnover
    const isDemographySheet =
      combinedNorm.includes('TANGGALLAHIR') ||
      combinedNorm.includes('TGLLAHIR') ||
      combinedNorm.includes('PENDIDIKANTERAKHIR') ||
      combinedNorm.includes('LABOURCOST');
    if (isDemographySheet) continue;

    const hasTurnoverSignal =
      combinedNorm.includes('RESIGN') ||
      combinedNorm.includes('PHK') ||
      combinedNorm.includes('TURNOVER') ||
      combinedNorm.includes('ALASANKELUAR') ||
      combinedNorm.includes('KATEGORIPEMISAHAN');

    const isNewTurnoverFormat = combinedNorm.includes('TIPETURNOVER') || combinedNorm.includes('ALASANKELUAR') || combinedNorm.includes('KATEGORIPEMISAHAN');
    const isFormatToko = (h1Upper.includes('SHOWROOM') || h1Upper.includes('REGIONAL')) && hasTurnoverSignal;
    const isFormatHO = (combinedNorm.includes('KATEGORIPHK') || (h1Upper.includes('DIVISI') && hasTurnoverSignal));

    let rawExcelData = [];

    if (isNewTurnoverFormat) {
      rawExcelData = sheetToObjects(workbook.Sheets[sheetName], headerRowIndex);
      const mappedData = rawExcelData.map((row, idx) => {
        const excelRow = typeof row.__rowNum__ === 'number' ? row.__rowNum__ + 1 : headerRowIndex + 2 + idx;
        const rawReasonHint = cleanLabelUpper(
          getValue(row, 'kategoriphk') ||
          getValue(row, 'alasankeluar') ||
          getValue(row, 'alasan') ||
          ''
        );
        const moveDate = excelDateToJSDate(
          getValue(row, 'tanggalresign/habiskontrak') ||
          getValue(row, 'tglresign/habiskontrak') ||
          getValue(row, 'tanggalresign') ||
          getValue(row, 'tglresign')
        );
        const movementType = resolveMovementType(row, rawReasonHint);
        const reason = resolveReasonCategory(row, movementType);
        const storeName = getValue(row, 'namatoko') || getValue(row, 'showroom/counter') || getValue(row, 'showroom') || getValue(row, 'toko');
        const region = getValue(row, 'arearegional') || getValue(row, 'area') || getValue(row, 'regional');
        return {
          _sheetName: sheetName,
          _excelRow: excelRow,
          _rawYear: getValue(row, 'tahun') || getValue(row, 'year'),
          _rawMonth: getValue(row, 'bulan') || getValue(row, 'month') || getValue(row, 'periode'),
          employeeNo: getValue(row, 'nikkaryawan') || getValue(row, 'nik') || getValue(row, 'employeeno') || null,
          employeeName: getValue(row, 'namakaryawan'),
          divisionName: getValue(row, 'divisi'),
          departmentName: getValue(row, 'departemen'),
          positionName: getValue(row, 'jabatan') || getValue(row, 'leveljabatan') || getValue(row, 'jabatan/position') || null,
          joinDate: excelDateToJSDate(getValue(row, 'tanggalmasukkerja') || getValue(row, 'tglmasukkerja')),
          movementDate: moveDate,
          reason: reason,
          movementType: movementType,
          storeName: storeName || null,
          region: region || null
        };
      });
      allFormattedData.push(...mappedData);
    } else if (isFormatToko) {
      const isSecondRowBlank = headers2.length === 0 || headers2.every(v => v === null || v === undefined || String(v).trim() === '');
      const hasMergedReasonSubHeader = !h1Upper.replace(/\s+/g, '').includes('RESIGNSOP') && (h2Upper.includes('SOP') || h2Upper.includes('PHK'));
      const isTwoRowHeader = isSecondRowHeader(isSecondRowBlank, hasMergedReasonSubHeader);

      let cleanHeaders = [];
      if (isTwoRowHeader) {
        const maxCols = Math.max(headers1.length, headers2.length);
        for (let c = 0; c < maxCols; c++) {
          const h1 = String(headers1[c] || '').trim();
          const h2 = String(headers2[c] || '').trim();
          if (h2 && (!h1 || h1.toUpperCase() === 'ALASAN')) {
            cleanHeaders.push(h2);
          } else {
            cleanHeaders.push(h1);
          }
        }
      } else {
        cleanHeaders = headers1.map(h => String(h || '').trim());
      }

      const dataStartRow = isTwoRowHeader ? headerRowIndex + 2 : headerRowIndex + 1;
      for (let r = dataStartRow; r < rawMatrix.length; r++) {
        const rowArr = rawMatrix[r] || [];
        let rowObj = { __excelRow: r + 1 };
        for (let c = 0; c < cleanHeaders.length; c++) {
          if (cleanHeaders[c]) rowObj[cleanHeaders[c]] = rowArr[c];
        }
        if (Object.keys(rowObj).length > 1) rawExcelData.push(rowObj);
      }

      const mappedData = rawExcelData.map(row => {
        const reason = determineReasonToko(row);
        const moveDate = excelDateToJSDate(
          getValue(row, 'tglresign/habiskontrak') ||
          getValue(row, 'tanggalresign/habiskontrak') ||
          getValue(row, 'tanggalresign') ||
          getValue(row, 'tglresign')
        );
        return {
          _sheetName: sheetName,
          _excelRow: row.__excelRow,
          _rawYear: getValue(row, 'tahun') || getValue(row, 'year'),
          _rawMonth: getValue(row, 'bulan') || getValue(row, 'month') || getValue(row, 'periode'),
          employeeNo: getValue(row, 'employeeno') || getValue(row, 'nik') || getValue(row, 'nikkaryawan') || null,
          region: getValue(row, 'arearegional') || getValue(row, 'regional'),
          asstHead: getValue(row, 'assthead'),
          storeType: getValue(row, 'kategori') || getValue(row, 'katagori'),
          storeName: getValue(row, 'showroom/counter') || getValue(row, 'showroom') || getValue(row, 'namatoko') || getValue(row, 'toko'),
          employeeName: getValue(row, 'namakaryawan'),
          positionName: getValue(row, 'jabatan/position') || getValue(row, 'jabatan') || getValue(row, 'position') || null,
          joinDate: excelDateToJSDate(getValue(row, 'tanggalmasukkerja') || getValue(row, 'tglmasukkerja') || getValue(row, 'tglmskkrj')),
          movementDate: moveDate,
          reason: String(reason).trim().toUpperCase(),
          movementType: resolveMovementType(row, reason)
        };
      });
      allFormattedData.push(...mappedData);

    } else if (isFormatHO) {
      rawExcelData = sheetToObjects(workbook.Sheets[sheetName], headerRowIndex);

      const mappedData = rawExcelData.map((row, idx) => {
        const excelRow = typeof row.__rowNum__ === 'number' ? row.__rowNum__ + 1 : headerRowIndex + 2 + idx;
        const rawReasonHint = cleanLabelUpper(
          getValue(row, 'kategoriphk') ||
          getValue(row, 'alasankeluar') ||
          getValue(row, 'alasan') ||
          ''
        );
        const moveDate = excelDateToJSDate(
          getValue(row, 'tanggalresign/habiskontrak') ||
          getValue(row, 'tglresign/habiskontrak') ||
          getValue(row, 'tanggalresign') ||
          getValue(row, 'tglresign')
        );
        const movementType = resolveMovementType(row, rawReasonHint);
        const reason = resolveReasonCategory(row, movementType);
        return {
          _sheetName: sheetName,
          _excelRow: excelRow,
          _rawYear: getValue(row, 'tahun') || getValue(row, 'year'),
          _rawMonth: getValue(row, 'bulan') || getValue(row, 'month') || getValue(row, 'periode'),
          employeeNo: getValue(row, 'employeeno') || getValue(row, 'nik') || getValue(row, 'nikkaryawan') || null,
          employeeName: getValue(row, 'namakaryawan'),
          divisionName: getValue(row, 'divisi'),
          departmentName: getValue(row, 'departemen'),
          positionName: getValue(row, 'jabatan/position') || getValue(row, 'jabatan') || getValue(row, 'position') || null,
          joinDate: excelDateToJSDate(getValue(row, 'tanggalmasukkerja') || getValue(row, 'tglmasukkerja') || getValue(row, 'tglmskkrj')),
          movementDate: moveDate,
          reason: reason,
          movementType: movementType
        };
      });
      allFormattedData.push(...mappedData);
    }
  }

  // Filter hanya baris yang punya Nama Karyawan & Tanggal Resign valid (blokir baris rekap jumlah di akhir sheet)
  const finalData = allFormattedData.filter(data =>
    data.employeeName &&
    String(data.employeeName).trim() !== '' &&
    !/^\d+$/.test(String(data.employeeName).trim()) &&
    data.movementDate instanceof Date
  );

  if (finalData.length === 0) {
    throw new Error("Tidak ada data valid yang bisa dibaca. Pastikan Excel mengandung kolom 'NAMA KARYAWAN'.");
  }

  // [STRICT PERIOD CHECK] Tolak jika kolom TAHUN/BULAN tidak sesuai dengan TANGGAL RESIGN/HABIS KONTRAK
  const periodErrors = [];
  for (const item of finalData) {
    const { year: actualYear, month: actualMonth, iso } = extractCalendarDateParts(item.movementDate);
    const parsedYear = item._rawYear ? parseInt(String(item._rawYear).trim(), 10) : NaN;
    const parsedMonth = parseMonthFromMap(item._rawMonth);

    const yearMismatch = !Number.isNaN(parsedYear) && parsedYear !== actualYear;
    const monthMismatch = parsedMonth !== null && parsedMonth !== actualMonth;

    if (yearMismatch || monthMismatch) {
      const periodeExcel = `${item._rawMonth || '-'}${item._rawYear ? ` ${item._rawYear}` : ''}`.trim();
      periodErrors.push(
        `Sheet '${item._sheetName}' Baris ${item._excelRow} (${item.employeeName}${item.employeeNo ? ` - ${item.employeeNo}` : ''}): Kolom periode "${periodeExcel}" tidak sesuai dengan Tanggal Resign "${iso}" (${String(actualMonth).padStart(2, '0')}/${actualYear}).`
      );
    }
  }

  if (periodErrors.length > 0) {
    const preview = periodErrors.slice(0, 10).join('\n');
    const extra = periodErrors.length > 10 ? `\n...dan ${periodErrors.length - 10} baris lainnya.` : '';
    const err = new Error(`Validasi periode gagal:\n${preview}${extra}`);
    err.statusCode = 400;
    err.rowErrors = periodErrors;
    throw err;
  }

  const cleanData = finalData.map(({ _sheetName, _excelRow, _rawYear, _rawMonth, ...rest }) => rest);
  return await repository.processBulkMovement(cleanData);
};

function isSecondRowHeader(isSecondRowBlank, hasMergedReasonSubHeader) {
  return Boolean(isSecondRowBlank || hasMergedReasonSubHeader);
}

const getTurnoverDashboard = async (year, month) => {
  const numYear = parseInt(year, 10) || new Date().getFullYear();
  const numMonth = parseInt(month, 10) || (new Date().getMonth() + 1);

  // 1. Setup Tanggal (Aman dari timezone)
  const startDateYTD = new Date(Date.UTC(numYear, 0, 1, 0, 0, 0));
  const endDate = new Date(Date.UTC(numYear, numMonth, 0, 23, 59, 59, 999));

  // 2. Ambil Data dari Repository
  const movements = await repository.getTurnoverMovements(startDateYTD, endDate);

  // 3. Proses Agregasi (Per-Bulan Murni untuk KPI & Kategori Alasan, YTD untuk Tren)
  const isSelectedMonth = (m) => {
    const d = new Date(m.movementDate);
    return d.getUTCFullYear() === numYear && (d.getUTCMonth() + 1) === numMonth;
  };
  const monthMovements = movements.filter(isSelectedMonth);

  let voluntaryCount = 0; let involuntaryCount = 0; let contractEndCount = 0;
  const currentMonthCount = monthMovements.length;

  const monthNames = ['Jan', 'Feb', 'Mar', 'Apr', 'Mei', 'Jun', 'Jul', 'Agu', 'Sep', 'Okt', 'Nov', 'Des'];
  const monthlyTrendMap = {};
  const positionCountMap = {};
  const voluntaryReasons = {};
  const involuntaryReasons = {};

  movements.forEach(m => {
    const d = new Date(m.movementDate);
    const moveMonth = monthNames[d.getUTCMonth()];
    const { type } = normalizeDashboardMovement(m);
    if (!monthlyTrendMap[moveMonth]) monthlyTrendMap[moveMonth] = { voluntary: 0, nonVoluntary: 0 };
    if (type === 'VOLUNTARY') monthlyTrendMap[moveMonth].voluntary++;
    else monthlyTrendMap[moveMonth].nonVoluntary++;
  });

  monthMovements.forEach(m => {
    const { type, reason } = normalizeDashboardMovement(m);

    const posName = m.employee?.position?.name || m.department?.name || m.store?.storeType || 'Retail Associate';

    if (type === 'VOLUNTARY') voluntaryCount++;
    else if (type === 'INVOLUNTARY') involuntaryCount++;
    else if (type === 'CONTRACT_END') contractEndCount++;

    positionCountMap[posName] = (positionCountMap[posName] || 0) + 1;
    if (type === 'VOLUNTARY') voluntaryReasons[reason] = (voluntaryReasons[reason] || 0) + 1;
    if (type === 'INVOLUNTARY' || type === 'CONTRACT_END') involuntaryReasons[reason] = (involuntaryReasons[reason] || 0) + 1;
  });

  const formatRank = (obj) => Object.entries(obj)
    .map(([name, count]) => ({ name, count }))
    .sort((a, b) => b.count - a.count);

  const recentLogs = [...monthMovements]
    .sort((a, b) => new Date(b.movementDate) - new Date(a.movementDate))
    .slice(0, 5)
    .map(m => {
      const joinDate = m.employee?.joinDate ? new Date(m.employee.joinDate) : new Date(m.movementDate);
      const moveDate = new Date(m.movementDate);
      const diffYears = Math.max(0, (moveDate - joinDate) / (1000 * 60 * 60 * 24 * 365.25));
      const { reason } = normalizeDashboardMovement(m);
      return {
        name: m.employee?.fullName || '-',
        position: m.employee?.position?.name || m.department?.name || m.store?.storeType || 'Staff',
        unit: m.store?.storeName || m.department?.name || 'Head Office',
        reason,
        effectiveDate: m.movementDate,
        tenure: `${diffYears.toFixed(1)} Tahun`,
        clearanceStatus: m.clearanceStatus || 'Pending'
      };
    });

  // 4. Ambil Data Kontrak Habis dari Repository
  const targetDate30Days = new Date();
  targetDate30Days.setDate(targetDate30Days.getDate() + 30);
  const expiringContracts = await repository.getExpiringContracts(targetDate30Days);

  // Urutkan monthlyTrend sesuai urutan bulan kalender (Jan -> Des)
  const orderedTrend = monthNames
    .filter(m => monthlyTrendMap[m] !== undefined)
    .map(m => ({
      month: m,
      voluntary: monthlyTrendMap[m].voluntary,
      nonVoluntary: monthlyTrendMap[m].nonVoluntary
    }));

  const activeCount = await repository.getActiveEmployeesCount().catch(() => 0);
  const monthlyTurnoverRate = activeCount > 0
    ? ((currentMonthCount / (activeCount + currentMonthCount)) * 100).toFixed(1) + '%'
    : '0.0%';
  const annualTurnoverRate = activeCount > 0
    ? ((movements.length / (activeCount + movements.length)) * 100).toFixed(1) + '%'
    : '0.0%';

  return {
    success: true,
    data: {
      overview: {
        kpi: {
          monthlyTurnover: currentMonthCount,
          totalYtd: movements.length,
          voluntaryTotal: voluntaryCount,
          voluntaryPercentage: monthMovements.length ? ((voluntaryCount / monthMovements.length) * 100).toFixed(1) + '%' : '0%',
          monthlyTurnoverRate,
          annualTurnoverRate
        },
        monthlyTrend: orderedTrend,
        positionSpeed: formatRank(positionCountMap).slice(0, 5)
      },
      deepDive: {
        voluntaryTopReasons: formatRank(voluntaryReasons),
        involuntaryClassification: formatRank(involuntaryReasons),
        recentLogs: recentLogs
      },
      contractWatch: {
        expiringCount: expiringContracts.length,
        expiringList: expiringContracts.map(emp => {
          const sisaHari = Math.ceil((new Date(emp.endDate) - new Date()) / (1000 * 60 * 60 * 24));
          return {
            name: emp.fullName,
            position: emp.position?.name,
            unit: emp.store?.storeName || 'Head Office',
            endDate: emp.endDate,
            sisaHari: sisaHari,
            status: sisaHari <= 14 ? 'Kritis' : 'Warning'
          };
        })
      }
    }
  };
};

const getAllMovements = async (filters) => await repository.getAllMovements(filters);
const getMovementById = async (id) => await repository.getMovementById(id);
const createMovement = async (data) => await repository.createMovement(data);
const deleteMovement = async (id) => await repository.deleteMovement(id);

module.exports = { importBulkMovement, getAllMovements, getMovementById, createMovement, deleteMovement, getTurnoverDashboard };