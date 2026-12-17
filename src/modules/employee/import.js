const repository = require('./repository');
const prisma = require('../../config/database');
const { IMPORT_MODULES, logImportBatch, MONTH_NAMES } = require('../../utils/importBatch');
const {
  readWorkbookSafe,
  peekSheetMatrix,
  sheetToMatrix,
  sheetToObjects
} = require('../../utils/excelReader');
const {
  fetchPreviousMonthStores,
  resolveDuplicateGroup,
  normalizeOverrideMap
} = require('../../utils/employeeDedup');
const {
  computeCompletedAgeYears,
  computeTenureYearsDecimal
} = require('../../utils/snapshotMetrics');

const INDO_MONTH_TO_EN = {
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

// Ubah serial Excel ke Tanggal (UTC 12:00:00 agar kebal geser timezone)
const excelDateToJSDate = (serial) => {
  if (serial === undefined || serial === null || serial === '') return null;
  if (serial instanceof Date) {
    if (isNaN(serial.getTime()) || serial.getFullYear() < 1940 || serial.getFullYear() > 2100) return null;
    return new Date(Date.UTC(serial.getFullYear(), serial.getMonth(), serial.getDate(), 12, 0, 0));
  }

  if (typeof serial === 'number') {
    if (serial < 15000 || serial > 80000) return null;
    const d = new Date(Math.round((serial - 25569) * 86400 * 1000));
    if (isNaN(d.getTime()) || d.getUTCFullYear() < 1940 || d.getUTCFullYear() > 2100) return null;
    return new Date(Date.UTC(d.getUTCFullYear(), d.getUTCMonth(), d.getUTCDate(), 12, 0, 0));
  }

  const trimmed = String(serial).replace(/\u00A0/g, ' ').trim();
  if (!trimmed || trimmed === '-' || trimmed === '0') return null;

  // Dukungan format DD/MM/YYYY atau DD-MM-YYYY
  const dmyMatch = trimmed.match(/^(\d{1,2})[-/](\d{1,2})[-/](\d{4})$/);
  if (dmyMatch) {
    const day = parseInt(dmyMatch[1], 10);
    const month = parseInt(dmyMatch[2], 10);
    const year = parseInt(dmyMatch[3], 10);
    if (month < 1 || month > 12 || day < 1 || day > 31 || year < 1940 || year > 2100) return null;
    const d = new Date(Date.UTC(year, month - 1, day, 12, 0, 0));
    return (d.getUTCMonth() === month - 1 && d.getUTCDate() === day) ? d : null;
  }

  // Dukungan format ISO YYYY-MM-DD / YYYY/MM/DD
  const isoMatch = trimmed.match(/^(\d{4})[-/](\d{1,2})[-/](\d{1,2})$/);
  if (isoMatch) {
    const year = parseInt(isoMatch[1], 10);
    const month = parseInt(isoMatch[2], 10);
    const day = parseInt(isoMatch[3], 10);
    if (month < 1 || month > 12 || day < 1 || day > 31 || year < 1940 || year > 2100) return null;
    const d = new Date(Date.UTC(year, month - 1, day, 12, 0, 0));
    return (d.getUTCMonth() === month - 1 && d.getUTCDate() === day) ? d : null;
  }

  let converted = trimmed;
  for (const [indo, en] of Object.entries(INDO_MONTH_TO_EN)) {
    converted = converted.replace(new RegExp(`\\b${indo}\\b`, 'ig'), en);
  }
  converted = converted.replace(/^(\d{1,2})[-/\s]([A-Za-z]{3})[-/\s](\d{2})$/, '$1 $2 20$3');

  const parsed = new Date(converted);
  if (isNaN(parsed.getTime()) || parsed.getFullYear() < 1940 || parsed.getFullYear() > 2100) return null;
  return new Date(Date.UTC(parsed.getFullYear(), parsed.getMonth(), parsed.getDate(), 12, 0, 0));
};

// Menghapus semua spasi, simbol, & enter dari nama kolom Excel (dengan cache WeakMap O(1))
const rowValueCache = new WeakMap();

const getValue = (row, targetKey) => {
  if (!row || typeof row !== 'object') return undefined;
  let map = rowValueCache.get(row);
  if (!map) {
    map = new Map();
    for (const key of Object.keys(row)) {
      if (!key) continue;
      const nk = key.replace(/[^a-zA-Z0-9]/g, '').toLowerCase();
      if (!map.has(nk)) {
        map.set(nk, row[key]);
      }
    }
    rowValueCache.set(row, map);
  }
  const target = targetKey.replace(/[^a-zA-Z0-9]/g, '').toLowerCase();
  return map.get(target);
};

const MONTH_MAP = {
  jan: 1, januari: 1, january: 1,
  feb: 2, februari: 2, february: 2, peb: 2,
  mar: 3, maret: 3, march: 3,
  apr: 4, april: 4,
  mei: 5, may: 5,
  jun: 6, juni: 6, june: 6,
  jul: 7, juli: 7, july: 7,
  agu: 8, agustus: 8, aug: 8, august: 8, agt: 8,
  sep: 9, september: 9, sept: 9,
  okt: 10, oktober: 10, oct: 10, october: 10,
  nov: 11, november: 11, nop: 11,
  des: 12, desember: 12, dec: 12, december: 12
};

// [FIX] Helper: Normalisasi nama toko (tangkap juga variasi "HO BANDUNG", "HEAD OFFICE ...", dll.)
const cleanStore = (val) => {
  if (!val) return null;
  const s = String(val).trim().toUpperCase();
  const exactIgnore = ['-', 'TOTAL', 'HO', 'PUSAT', 'KANTOR PUSAT', 'HEAD OFFICE', 'N/A', 'NA', '0', 'NONE', 'SEMUA', 'NULL'];
  if (exactIgnore.includes(s)) {
    return null;
  }
  if (s.startsWith('HO ') || s.startsWith('HO-') || s.includes('HEAD OFFICE') || s.includes('KANTOR PUSAT')) {
    return null;
  }
  return String(val).trim();
};

// Deteksi Bulan & Tahun dari sebuah teks (nama sheet, judul cell, atau nama file)
const detectMonthYearFromText = (text = '') => {
  if (!text) return null;
  const lower = String(text).toLowerCase();

  let year = null;
  const matchYear = lower.match(/\b(20[2-3]\d)\b/) || lower.match(/\b(20\d{2})\b/);
  if (matchYear) {
    year = parseInt(matchYear[1], 10);
  }

  let month = null;
  const sortedMonths = Object.entries(MONTH_MAP).sort((a, b) => b[0].length - a[0].length);
  for (const [mName, mNum] of sortedMonths) {
    const regex = new RegExp(`(?<![a-z])${mName}(?![a-z])`);
    if (regex.test(lower)) {
      month = mNum;
      break;
    }
  }

  if (!month && !year) return null;
  return { year, month };
};

// Deteksi Bulan & Tahun dari baris-baris awal (judul file di baris 1-5 sebelum header tabel)
const detectMonthYearFromRows = (rows = []) => {
  let combinedYear = null;
  let combinedMonth = null;
  for (const r of rows) {
    const text = Array.isArray(r) ? r.join(' ') : Object.values(r || {}).join(' ');
    const res = detectMonthYearFromText(text);
    if (res) {
      if (res.year && !combinedYear) combinedYear = res.year;
      if (res.month && !combinedMonth) combinedMonth = res.month;
      if (combinedYear && combinedMonth) break;
    }
  }
  if (!combinedYear && !combinedMonth) return null;
  return { year: combinedYear, month: combinedMonth };
};

// Helper: Parse Bulan & Tahun dari teks/angka/date per baris data
const parseMonthYearValue = (rawMonth, rawYear, fallback) => {
  const currentFallback = fallback || { year: new Date().getFullYear(), month: new Date().getMonth() + 1 };
  let month = null;
  let year = null;

  // 1. Dukungan format Date Object (pastikan tahun valid >= 2020)
  if (rawMonth instanceof Date && !isNaN(rawMonth.getTime()) && rawMonth.getFullYear() >= 2020) {
    return { year: rawMonth.getFullYear(), month: rawMonth.getMonth() + 1 };
  }
  if (rawYear instanceof Date && !isNaN(rawYear.getTime()) && rawYear.getFullYear() >= 2020) {
    return { year: rawYear.getFullYear(), month: rawYear.getMonth() + 1 };
  }

  // 2. Dukungan format Excel Serial Date (misal 45566 -> tahun ~2024; hindari angka tahun seperti 2024/2025/2026)
  if (typeof rawMonth === 'number' && rawMonth >= 30000 && rawMonth <= 100000) {
    const d = excelDateToJSDate(rawMonth);
    if (d && d.getUTCFullYear() >= 2020) return { year: d.getUTCFullYear(), month: d.getUTCMonth() + 1 };
  }
  if (typeof rawYear === 'number' && rawYear >= 30000 && rawYear <= 100000) {
    const d = excelDateToJSDate(rawYear);
    if (d && d.getUTCFullYear() >= 2020) return { year: d.getUTCFullYear(), month: d.getUTCMonth() + 1 };
  }

  // 3. Cek Tahun
  if (rawYear !== undefined && rawYear !== null && rawYear !== '') {
    const yrStr = String(rawYear).trim();
    const yrMatch = yrStr.match(/\b(20\d{2})\b/);
    if (yrMatch) {
      year = parseInt(yrMatch[1], 10);
    } else {
      const yrNum = parseInt(yrStr, 10);
      if (!isNaN(yrNum)) {
        year = yrNum < 100 ? 2000 + yrNum : yrNum;
      }
    }
  }

  // 4. Cek Bulan (angka 1-12, nama bulan Indonesia/Inggris, atau format YYYY-MM)
  if (rawMonth !== undefined && rawMonth !== null && rawMonth !== '') {
    const mStr = String(rawMonth).trim().toLowerCase();

    // Jika di kolom Bulan tertulis lengkap dengan tahunnya (misal "Oktober 2026")
    if (!year) {
      const yrInMonth = mStr.match(/\b(20\d{2})\b/);
      if (yrInMonth) year = parseInt(yrInMonth[1], 10);
    }

    // Cek apakah cocok dengan nama bulan (prioritaskan nama lengkap dengan batas huruf)
    const sortedMonths = Object.entries(MONTH_MAP).sort((a, b) => b[0].length - a[0].length);
    for (const [mName, mNum] of sortedMonths) {
      const regex = new RegExp(`(?<![a-z])${mName}(?![a-z])`);
      if (regex.test(mStr)) {
        month = mNum;
        break;
      }
    }

    // Jika bukan nama bulan, cek apakah angka bulan (1 s/d 12) atau format YYYY-MM
    if (!month) {
      const isoMatch = mStr.match(/^20\d{2}[-/](\d{1,2})$/);
      if (isoMatch) {
        month = parseInt(isoMatch[1], 10);
      } else {
        const mNum = parseInt(mStr, 10);
        if (!isNaN(mNum) && mNum >= 1 && mNum <= 12) {
          month = mNum;
        }
      }
    }
  }

  // [FIX] Proteksi rentang tahun wajar agar tidak pernah jatuh ke tahun 1905/2004
  const safeYear = (year && year >= 2020 && year <= 2100) ? year : currentFallback.year;

  return {
    year: safeYear,
    month: month || currentFallback.month
  };
};

const processExcelImport = async (filePathOrWorkbook, originalFilename = '', options = {}) => {
  const startedAt = new Date();
  const workbook = readWorkbookSafe(filePathOrWorkbook);
  const overrideMap = options.selectedRowOverrides instanceof Map
    ? options.selectedRowOverrides
    : normalizeOverrideMap(options.selectedRowOverrides);

  // 1. Identifikasi sheet yang berisi data karyawan (HO & Toko)
  let targetSheets = workbook.SheetNames.filter(name => {
    const lower = name.toLowerCase();
    return lower.includes('demografi') || lower.includes('karyawan') || lower.includes('pegawai');
  });

  // 2. Fallback: cari sheet yang memiliki header NIK/Nama
  if (targetSheets.length === 0) {
    targetSheets = workbook.SheetNames.filter(name => {
      const lower = name.toLowerCase();
      if (lower.includes('turnover') || lower.includes('kehadiran') || lower.includes('sales') ||
          lower.includes('fraud') || lower.includes('kasus') || lower.includes('phase') ||
          lower.includes('wlkp') || lower.includes('critical') || lower.includes('visual') || lower.includes('panduan')) {
        return false;
      }
      const previewRows = peekSheetMatrix(workbook.Sheets[name], 5);
      const headerStr = previewRows.flat().map(c => String(c || '').toUpperCase().replace(/\s+/g, '')).join(' ');
      return headerStr.includes('EMPLOYEENO') || headerStr.includes('NAMAKARYAWAN') || headerStr.includes('NIK');
    });
  }

  if (targetSheets.length === 0) {
    targetSheets = [workbook.SheetNames[0]];
  }

  const rawExcelData = [];

  for (const sheetName of targetSheets) {
    const sheet = workbook.Sheets[sheetName];
    const matrix = sheetToMatrix(sheet);

    // Cari di baris ke-berapa header tabel berada (antisipasi jika ada judul Periode di baris 1-3)
    let headerRowIdx = 0;
    for (let r = 0; r < Math.min(10, matrix.length); r++) {
      const rowStr = (matrix[r] || []).map(c => String(c || '').toUpperCase().replace(/\s+/g, '')).join(' ');
      if (rowStr.includes('EMPLOYEENO') || rowStr.includes('NAMAKARYAWAN') || rowStr.includes('NIK')) {
        headerRowIdx = r;
        break;
      }
    }

    // Deteksi periode spesifik per sheet: prioritaskan judul baris atas, nama sheet, nama file asli, atau kalender saat ini
    const detectedFromTitle = detectMonthYearFromRows(matrix.slice(0, Math.min(6, matrix.length)));
    const detectedFromSheet = detectMonthYearFromText(sheetName);
    const detectedFromFile = detectMonthYearFromText(originalFilename);

    const now = new Date();
    const sheetFallbackPeriod = {
      year: detectedFromSheet?.year || detectedFromTitle?.year || detectedFromFile?.year || now.getFullYear(),
      month: detectedFromSheet?.month || detectedFromTitle?.month || detectedFromFile?.month || (now.getMonth() + 1)
    };

    const sheetData = sheetToObjects(sheet, headerRowIdx);
    sheetData.forEach((row, idx) => {
      rawExcelData.push({
        ...row,
        _sheetName: sheetName,
        _excelRowNumber: typeof row.__rowNum__ === 'number' ? row.__rowNum__ + 1 : headerRowIdx + 2 + idx,
        _sheetFallbackPeriod: sheetFallbackPeriod
      });
    });
  }

  // Helper validasi status BPJS kebal kata negasi ("Belum Terdaftar", "Tidak Terdaftar", dsb)
  const parseBpjsStatus = (val) => {
    const clean = String(val || '').trim().toLowerCase();
    if (!clean || clean === '-' || clean === 'null' || clean === 'undefined') return false;
    if (clean.includes('belum') || clean.includes('tidak') || clean === 'false' || clean === '0' || clean === 'no') {
      return false;
    }
    return clean.includes('terdaftar') || clean.includes('sudah') || clean === 'true' || clean === '1' || clean === 'ya';
  };

  const formattedData = rawExcelData.map(row => {
    const isBpjsKesehatanValid = parseBpjsStatus(
          getValue(row, 'bpjskesehatan') ??
          getValue(row, 'statuskeanggotaanbpjskesehatan') ??
          getValue(row, 'satuskeanggotaanbpjskesehatan')
        );
        const isBpjsKetenagakerjaanValid = parseBpjsStatus(
          getValue(row, 'bpjsketenagakerjaan') ??
          getValue(row, 'statuskeanggotaanbpjsketenagakerjaan') ??
          getValue(row, 'satuskeanggotaanbpjsketenagakerjaan')
        );

    // Baca kolom Bulan, Tahun, atau Periode dari baris Excel
    const rawBulan = getValue(row, 'bulan') ?? getValue(row, 'month') ?? getValue(row, 'periode') ?? getValue(row, 'period') ?? getValue(row, 'bulantahun') ?? getValue(row, 'cutoff') ?? getValue(row, 'tanggal');
    const rawTahun = getValue(row, 'tahun') ?? getValue(row, 'year') ?? getValue(row, 'periode') ?? getValue(row, 'period') ?? getValue(row, 'bulantahun');
    const rowPeriod = parseMonthYearValue(rawBulan, rawTahun, row._sheetFallbackPeriod);

    // Normalisasi Store: mencegah "-" atau "HO" atau "TOTAL" menjadi record Store
    const rawStore = getValue(row, 'namatoko') || getValue(row, 'store') || getValue(row, 'storename') || getValue(row, 'showroom') || getValue(row, 'toko');
    const cleanStoreName = cleanStore(rawStore);

    return {
      rowNumber: row._excelRowNumber || null,
      sheetName: row._sheetName || null,
      employeeNo: String(getValue(row, 'employeeno') || getValue(row, 'nik') || getValue(row, 'idkaryawan') || ''),
      fullName: getValue(row, 'namakaryawan') || getValue(row, 'nama') || getValue(row, 'name') || 'TIDAK ADA NAMA',
      gender: getValue(row, 'jeniskelamin') || getValue(row, 'jeniskelamin4') || getValue(row, 'gender') || getValue(row, 'jk') || getValue(row, 'kelamin') || getValue(row, 'sex') || getValue(row, 'lp') || null,
      birthDate: excelDateToJSDate(getValue(row, 'tanggallahir') || getValue(row, 'tanggallahir5') || getValue(row, 'tgllahir') || getValue(row, 'birthdate')),
      educationLevel: getValue(row, 'pendidikanterakhir') || getValue(row, 'pendidikan') || null,
      employmentType: getValue(row, 'statuskaryawan') || getValue(row, 'employmenttype') || 'KONTRAK',
      joinDate: excelDateToJSDate(getValue(row, 'tglmskkrj') || getValue(row, 'tanggalmasukkerja') || getValue(row, 'joindate')),
      endDate: excelDateToJSDate(getValue(row, 'tglhabiskontrak') || getValue(row, 'tanggalhabiskontrak') || getValue(row, 'enddate')),
      baseSalary: getValue(row, 'labourcostperemployee') || getValue(row, 'basesalary') || getValue(row, 'gajipokok') || getValue(row, 'labourcost'),

      bpjsKetenagakerjaan: isBpjsKetenagakerjaanValid,
      bpjsKesehatan: isBpjsKesehatanValid,

      divisionName: getValue(row, 'divisinewsyfa') || getValue(row, 'divisinew') || getValue(row, 'divisi') || getValue(row, 'division'),
      departmentName: getValue(row, 'departemennewbyhrbp') || getValue(row, 'departemen') || getValue(row, 'department'),
      unitName: getValue(row, 'unitdeptbyhrbp') || getValue(row, 'unit'),
      storeName: cleanStoreName,
      storeRegion: getValue(row, 'arearegional') || getValue(row, 'regional') || getValue(row, 'reg') || null,
      storeType: getValue(row, 'kategoritoko') || getValue(row, 'jenistoko') || getValue(row, 'katagori') || null,
      positionName: getValue(row, 'jabatan') || getValue(row, 'posisi') || getValue(row, 'position'),
      levelName: getValue(row, 'leveljabatan') || getValue(row, 'employeelevel') || getValue(row, 'level'),

      // Simpan informasi periode per baris untuk disinkronkan ke Snapshot
      periodYear: rowPeriod.year,
      periodMonth: rowPeriod.month
    };
  }).filter(data => {
    if (!data.employeeNo || data.employeeNo === 'undefined') return false;
    const empNoClean = data.employeeNo.trim().replace(/^['"`\s]+/, '').toUpperCase();
    if (!empNoClean) return false;
    const nameClean = String(data.fullName || '').trim().toUpperCase();
    const isSummaryOrIndexRow =
      (['TOTAL', 'SUM', 'SUBTOTAL', 'RATA-RATA', '1'].includes(empNoClean) && (!nameClean || nameClean === 'TIDAK ADA NAMA' || nameClean === 'TOTAL' || /^\d+$/.test(nameClean))) ||
      (/^\d+$/.test(empNoClean) && /^\d+$/.test(nameClean));
    return !isSummaryOrIndexRow;
  });

  if (formattedData.length === 0) {
    return {
      sukses: 0,
      gagal: 0,
      errorList: ['Tidak ada data valid yang bisa dibaca. Pastikan baris header memiliki kolom Employee No dan Nama Karyawan.']
    };
  }

  // Deduplikasi pintar per NIK + Periode (deteksi toko baru dari bulan lalu / override user,
  // letakkan baris pemenang di akhir grup agar selalu menang saat upsert & snapshot, tanpa menjumlahkan gaji ganda)
  const groupedByEmpPeriod = new Map();
  for (const row of formattedData) {
    const cleanNo = String(row.employeeNo || '').trim().replace(/^['"`\s]+/, '').toUpperCase();
    const pKey = `${row.periodYear}-${String(row.periodMonth).padStart(2, '0')}`;
    const k = `${cleanNo}|${pKey}`;
    if (!groupedByEmpPeriod.has(k)) groupedByEmpPeriod.set(k, []);
    groupedByEmpPeriod.get(k).push(row);
  }

  const multiStorePeriodEmpNos = new Map();
  for (const group of groupedByEmpPeriod.values()) {
    if (group.length < 2) continue;
    const distinctStores = new Set(
      group.map(g => String(g.storeName || '').replace(/\s+/g, ' ').trim().toUpperCase() || 'HO')
    );
    if (distinctStores.size < 2) continue;
    const cleanNo = String(group[0].employeeNo || '').trim().replace(/^['"`\s]+/, '').toUpperCase();
    const pKey = `${group[0].periodYear}-${String(group[0].periodMonth).padStart(2, '0')}`;
    if (!multiStorePeriodEmpNos.has(pKey)) multiStorePeriodEmpNos.set(pKey, new Set());
    multiStorePeriodEmpNos.get(pKey).add(cleanNo);
  }

  const prevStoreMap = await fetchPreviousMonthStores(prisma, multiStorePeriodEmpNos);

  const resolvedFormattedData = [];
  let storeTransferCount = 0;
  let sameStoreDuplicateCount = 0;

  for (const group of groupedByEmpPeriod.values()) {
    if (group.length === 1) {
      resolvedFormattedData.push(group[0]);
      continue;
    }

    const firstRow = group[0];
    const cleanNo = String(firstRow.employeeNo || '').trim().replace(/^['"`\s]+/, '').toUpperCase();
    const pKey = `${firstRow.periodYear}-${String(firstRow.periodMonth).padStart(2, '0')}`;
    const prevStoreKey = prevStoreMap.get(`${cleanNo}|${pKey}`) || null;
    const overrideRowNum = overrideMap.get(`${cleanNo}|${pKey}`) ?? overrideMap.get(cleanNo) ?? null;

    const dedupInput = group.map((g, idx) => ({
      rowNum: g.rowNumber || idx + 1,
      storeKey: String(g.storeName || '').replace(/\s+/g, ' ').trim().toUpperCase() || 'HO',
      salaryVal: g.baseSalary,
      raw: g
    }));

    const res = resolveDuplicateGroup(dedupInput, prevStoreKey, overrideRowNum);
    if (res.kind === 'STORE_TRANSFER') storeTransferCount++;
    else sameStoreDuplicateCount++;

    group.forEach((g, idx) => {
      if (idx !== res.winnerIdx) {
        resolvedFormattedData.push(g);
      }
    });

    const winnerRow = { ...group[res.winnerIdx] };
    if (res.effectiveSalary !== null && (winnerRow.baseSalary === undefined || winnerRow.baseSalary === null || winnerRow.baseSalary === '' || Number(winnerRow.baseSalary) === 0)) {
      winnerRow.baseSalary = res.effectiveSalary;
    }
    resolvedFormattedData.push(winnerRow);
  }

  // Urutkan kronologis agar tabel master Employee selalu mencerminkan periode terbaru,
  // sementara setiap baris tetap menyimpan atribut historisnya masing-masing di row._resolved
  const chronologicalRows = [...resolvedFormattedData].sort(
    (a, b) => (a.periodYear - b.periodYear) || (a.periodMonth - b.periodMonth)
  );

  // Lempar data ke Repository untuk upsert Master Employee
  const importResult = await repository.processBulkImport(chronologicalRows);

  // Auto-generate & timpa reporting periods & snapshots sesuai Bulan & Tahun di Excel secara aman terisolasi
  const syncWarnings = await syncSnapshotsAfterEmployeeImport(resolvedFormattedData);
  if (syncWarnings.length > 0) {
    importResult.errorList.push(...syncWarnings);
  }

  const firstPeriodRow = resolvedFormattedData.find(r => r.periodYear && r.periodMonth);
  const targetYear = firstPeriodRow?.periodYear || new Date().getFullYear();
  const targetMonth = firstPeriodRow?.periodMonth || (new Date().getMonth() + 1);
  const safeFileName = originalFilename || 'demografi.xlsx';
  const loggedModules = [];

  if (importResult.sukses > 0) {
    // Tentukan scope akhir per karyawan unik agar log ImportBatch sinkron dengan snapshot aktif
    const finalRowByEmp = new Map();
    for (const r of resolvedFormattedData) {
      if (!r._resolved) continue;
      const empIdKey = r._resolved.employeeId || String(r._resolved.employeeNo || r.employeeNo || '').trim().toUpperCase();
      finalRowByEmp.set(empIdKey, r);
    }

    const hoRows = resolvedFormattedData.filter(r => !r.storeName);
    const storeRows = resolvedFormattedData.filter(r => Boolean(r.storeName));
    const uniqueHoSuccess = Array.from(finalRowByEmp.values()).filter(r => !r.storeName).length;
    const uniqueStoreSuccess = Array.from(finalRowByEmp.values()).filter(r => Boolean(r.storeName)).length;

    if (hoRows.length > 0) {
      const hoFailed = hoRows.filter(r => !r._resolved).length;
      await logImportBatch({
        module: IMPORT_MODULES.DEMOGRAFI_HO,
        periodYear: targetYear,
        periodMonth: targetMonth,
        fileName: safeFileName,
        totalRows: hoRows.length,
        successRows: uniqueHoSuccess || hoRows.filter(r => r._resolved).length,
        failedRows: hoFailed,
        startedAt
      });
      loggedModules.push(IMPORT_MODULES.DEMOGRAFI_HO);
    }

    if (storeRows.length > 0) {
      const storeFailed = storeRows.filter(r => !r._resolved).length;
      await logImportBatch({
        module: IMPORT_MODULES.DEMOGRAFI_STORE,
        periodYear: targetYear,
        periodMonth: targetMonth,
        fileName: safeFileName,
        totalRows: storeRows.length,
        successRows: uniqueStoreSuccess || storeRows.filter(r => r._resolved).length,
        failedRows: storeFailed,
        startedAt
      });
      loggedModules.push(IMPORT_MODULES.DEMOGRAFI_STORE);
    }
  }

  const resolvedUniqueIds = new Set(
    resolvedFormattedData
      .filter(r => r._resolved)
      .map(r => `${r._resolved.employeeId || String(r._resolved.employeeNo || r.employeeNo || '').trim().toUpperCase()}|${r.periodYear}-${r.periodMonth}`)
  );
  const uniqueHeadcount = resolvedUniqueIds.size;

  importResult.fileName = safeFileName;
  importResult.period = {
    year: targetYear,
    month: targetMonth,
    key: `${targetYear}-${String(targetMonth).padStart(2, '0')}`,
    label: `${MONTH_NAMES[targetMonth - 1]} ${targetYear}`
  };
  importResult.loggedModules = loggedModules;
  importResult.uniqueHeadcount = uniqueHeadcount;
  importResult.mutatedEmployeeCount = storeTransferCount;
  importResult.storeTransferCount = storeTransferCount;
  importResult.sameStoreDuplicateCount = sameStoreDuplicateCount;
  importResult.duplicateEmployeeCount = storeTransferCount + sameStoreDuplicateCount;

  return importResult;
};

const syncSnapshotsAfterEmployeeImport = async (formattedData) => {
  const warnings = [];
  try {
    // 1. Kumpulkan semua periode unik (Tahun & Bulan) yang valid (tahun >= 2020) beserta jumlah barisnya
    const periodMap = new Map();
    for (const row of formattedData) {
      // [FIX] Cegah pembuatan reportingPeriod dengan tahun tidak wajar
      if (row.periodYear && row.periodYear >= 2020 && row.periodYear <= 2100 && row.periodMonth) {
        const key = `${row.periodYear}-${row.periodMonth}`;
        const entry = periodMap.get(key) || { year: row.periodYear, month: row.periodMonth, count: 0 };
        entry.count++;
        periodMap.set(key, entry);
      }
    }

    if (periodMap.size === 0) {
      const now = new Date();
      periodMap.set(`${now.getFullYear()}-${now.getMonth() + 1}`, {
        year: now.getFullYear(),
        month: now.getMonth() + 1,
        count: formattedData.length
      });
    }

    // [FIX] Guard lintas-bulan: jika dalam satu file ada mayoritas satu periode dan hanya segelintir
    // baris nyasar berbulan lain (mis. 1 baris Agustus di file September), jangan timpa snapshot bulan lain.
    let primaryPeriod = null;
    for (const entry of periodMap.values()) {
      if (!primaryPeriod || entry.count > primaryPeriod.count) {
        primaryPeriod = entry;
      }
    }

    // 2. Kumpulkan semua ID & NIK yang ada di file Excel dan ambil data employee dari database
    const resolvedIds = Array.from(new Set(
      formattedData.map(r => r._resolved?.employeeId).filter(Boolean)
    ));
    const empNos = Array.from(new Set(
      formattedData.map(r => String(r._resolved?.employeeNo || r.employeeNo || '').trim().replace(/^['"`\s]+/, '').toUpperCase())
    )).filter(Boolean);
    const empNosWithStr = empNos.map(no => no.endsWith('-STR') ? no : `${no}-STR`);
    const empNosWithHo = empNos.map(no => no.endsWith('-HO') ? no : `${no}-HO`);

    const matchingEmployees = await prisma.employee.findMany({
      where: {
        OR: [
          ...(resolvedIds.length > 0 ? [{ id: { in: resolvedIds } }] : []),
          { employeeNo: { in: empNos } },
          { employeeNo: { in: empNosWithStr } },
          { employeeNo: { in: empNosWithHo } }
        ]
      },
      include: { position: true, store: true }
    });

    const empById = new Map();
    const empMap = new Map();
    for (const emp of matchingEmployees) {
      empById.set(emp.id, emp);
      empMap.set(emp.employeeNo.toUpperCase(), emp);
    }

    // 3. Loop per periode bulan yang ada di file Excel
    for (const { year: yr, month: m, count: periodRowCount } of periodMap.values()) {
      if (
        periodMap.size > 1 &&
        primaryPeriod &&
        (yr !== primaryPeriod.year || m !== primaryPeriod.month) &&
        periodRowCount < Math.max(5, Math.floor(primaryPeriod.count * 0.2))
      ) {
        const strayLabel = `${MONTH_NAMES[m - 1] || m} ${yr}`;
        const primaryLabel = `${MONTH_NAMES[primaryPeriod.month - 1] || primaryPeriod.month} ${primaryPeriod.year}`;
        warnings.push(
          `Periode nyasar ${strayLabel} (${periodRowCount} baris) dilewati agar tidak menimpa snapshot yang sudah ada (periode utama file: ${primaryLabel}, ${primaryPeriod.count} baris).`
        );
        continue;
      }

      let period = await prisma.reportingPeriod.findFirst({
        where: { year: yr, month: m }
      });

      if (!period) {
        const periodStart = new Date(Date.UTC(yr, m - 1, 1));
        const periodEnd = new Date(Date.UTC(yr, m, 0));
        period = await prisma.reportingPeriod.create({
          data: { year: yr, month: m, periodStart, periodEnd }
        });
      }

      // Filter baris data KHUSUS yang tercatat pada bulan & tahun ini
      const rowsForThisPeriod = formattedData.filter(r => r.periodYear === yr && r.periodMonth === m);

      // Pakai Map agar jika 1 NIK mutasi toko di bulan yang sama, baris terakhir otomatis menimpa baris sebelumnya
      const snapByEmpId = new Map();

      for (const row of rowsForThisPeriod) {
        const resolved = row._resolved;
        const cleanNo = String(resolved?.employeeNo || row.employeeNo || '').trim().replace(/^['"`\s]+/, '').toUpperCase();
        const emp = (resolved?.employeeId && empById.get(resolved.employeeId)) ||
          empMap.get(cleanNo) ||
          (!resolved ? (empMap.get(`${cleanNo}-STR`) || empMap.get(`${cleanNo}-HO`)) : null);
        if (!emp) continue;

        const rowEndDate = resolved ? resolved.endDate : emp.endDate;
        let status = 'ACTIVE';
        if (rowEndDate && new Date(rowEndDate) < new Date(period.periodEnd)) {
          status = 'INACTIVE';
        }

        const rowBirthDate = resolved?.birthDate ?? emp.birthDate;
        const rowJoinDate = resolved?.joinDate ?? emp.joinDate;
        const rowSalary = resolved?.baseSalary !== undefined && resolved?.baseSalary !== null
          ? resolved.baseSalary
          : (row.baseSalary !== undefined && row.baseSalary !== null && row.baseSalary !== ''
            ? (typeof row.baseSalary === 'number' ? row.baseSalary : parseFloat(String(row.baseSalary).replace(/[^0-9.-]+/g, '')) || 0)
            : (emp.baseSalary ? parseFloat(emp.baseSalary) : 0));

        snapByEmpId.set(emp.id, {
          periodId: period.id,
          employeeId: emp.id,
          divisionId: resolved ? resolved.divisionId : emp.divisionId,
          departmentId: resolved ? resolved.departmentId : emp.departmentId,
          positionId: resolved ? resolved.positionId : emp.positionId,
          storeId: resolved ? resolved.storeId : emp.storeId,
          gender: resolved ? (resolved.gender ?? emp.gender ?? null) : (emp.gender ?? null),
          employeeLevel: resolved ? resolved.employeeLevel : (emp.position?.employeeLevel || null),
          employmentType: resolved ? resolved.employmentType : emp.employmentType,
          ageYears: computeCompletedAgeYears(rowBirthDate, period.year, period.month),
          tenureYears: computeTenureYearsDecimal(rowJoinDate, period.year, period.month),
          employmentStatus: status,
          bpjsKetenagakerjaan: resolved ? Boolean(resolved.bpjsKetenagakerjaan) : Boolean(emp.bpjsKetenagakerjaan),
          bpjsKesehatan: resolved ? Boolean(resolved.bpjsKesehatan) : Boolean(emp.bpjsKesehatan),
          budgetLabourCost: rowSalary,
          actualLabourCost: null,
          createdAt: new Date()
        });
      }

      const snapRows = Array.from(snapByEmpId.values());
      if (snapRows.length === 0) continue;

      // Hitung komposisi karyawan HO vs Toko yang diunggah untuk periode ini
      const incomingHoCount = snapRows.filter(s => s.storeId === null).length;
      const incomingStoreCount = snapRows.filter(s => s.storeId !== null).length;
      const incomingEmpIds = snapRows.map(s => s.employeeId);

      // Logika pembersihan snapshot yang presisi & terisolasi:
      if (incomingHoCount > 0 && incomingStoreCount > 0) {
        // File adalah gabungan HO dan Toko sekaligus -> Bersihkan seluruh snapshot periode ini
        await prisma.employeeMonthlySnapshot.deleteMany({
          where: { periodId: period.id }
        });
      } else if (incomingStoreCount > 0 && incomingHoCount === 0) {
        // File adalah data Toko (Store) -> Bersihkan data Toko lama & pastikan employeeId yg masuk tidak bentrok
        await prisma.employeeMonthlySnapshot.deleteMany({
          where: {
            periodId: period.id,
            OR: [
              { storeId: { not: null } },
              { employeeId: { in: incomingEmpIds } }
            ]
          }
        });
      } else if (incomingHoCount > 0 && incomingStoreCount === 0) {
        // File adalah data HO (Kantor Pusat) -> Bersihkan data HO lama & pastikan employeeId yg masuk tidak bentrok
        await prisma.employeeMonthlySnapshot.deleteMany({
          where: {
            periodId: period.id,
            OR: [
              { storeId: null },
              { employeeId: { in: incomingEmpIds } }
            ]
          }
        });
      } else {
        // Fallback aman: hapus hanya record untuk employeeId yang akan dimasukkan
        await prisma.employeeMonthlySnapshot.deleteMany({
          where: {
            periodId: period.id,
            employeeId: { in: incomingEmpIds }
          }
        });
      }

      // Masukkan baris snapshot baru untuk periode ini
      await prisma.employeeMonthlySnapshot.createMany({
        data: snapRows,
        skipDuplicates: true
      });
    }
  } catch (err) {
    console.error('Error auto-syncing snapshots after import:', err.message);
    warnings.push(`Gagal sinkronisasi snapshot bulanan: ${err.message}`);
  }
  return warnings;
};

module.exports = { processExcelImport };