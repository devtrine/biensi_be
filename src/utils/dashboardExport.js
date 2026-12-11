const ExcelJS = require('exceljs');
const PDFDocument = require('pdfkit');

const MONTH_NAMES_ID = [
  'Januari', 'Februari', 'Maret', 'April', 'Mei', 'Juni',
  'Juli', 'Agustus', 'September', 'Oktober', 'November', 'Desember'
];

const COLORS = {
  navy: '0F172A',
  navyHex: '#0F172A',
  red: 'C8102E',
  redHex: '#C8102E',
  slateDarkHex: '#1E293B',
  slateMutedHex: '#64748B',
  borderHex: '#CBD5E1',
  zebraHex: '#F8FAFC',
  cardBgHex: '#F1F5F9',
  whiteHex: '#FFFFFF'
};

const safeNum = (v) => {
  const n = Number(v);
  return Number.isFinite(n) ? n : 0;
};

const fmtInt = (v) => {
  if (v === undefined || v === null || Number.isNaN(Number(v))) return '-';
  return Math.round(Number(v)).toLocaleString('id-ID');
};

const fmtRp = (v) => {
  if (v === undefined || v === null || Number.isNaN(Number(v))) return '-';
  return `Rp ${Math.round(Number(v)).toLocaleString('id-ID')}`;
};

const fmtMiliar = (v) => {
  if (v === undefined || v === null || Number.isNaN(Number(v))) return '-';
  const num = Number(v);
  if (num === 0) return 'Rp 0';
  return `Rp ${(num / 1e9).toFixed(3)} Miliar`;
};

const fmtPct = (part, total) => {
  const t = safeNum(total);
  if (t <= 0) return '0.0%';
  return `${((safeNum(part) / t) * 100).toFixed(1)}%`;
};

const getPeriodLabel = (filters = {}) => {
  const m = parseInt(filters.month, 10);
  const y = parseInt(filters.year, 10);
  const mName = (m >= 1 && m <= 12) ? MONTH_NAMES_ID[m - 1] : `Bulan ${filters.month || '-'}`;
  return `${mName} ${y || ''}`.trim();
};

const getScopeLabel = (scope) => {
  const s = String(scope || 'Corporate').toUpperCase();
  if (s.includes('HQ') || s.includes('PUSAT') || s === 'HO') return 'Head Office (HO)';
  if (s.includes('STORE') || s.includes('RITEL') || s === 'TOKO') return 'Store (Toko)';
  return 'Corporate (HO + Store)';
};

const buildFilterTags = (filters = {}) => {
  const tags = [
    `Periode: ${getPeriodLabel(filters)}`,
    `Scope: ${getScopeLabel(filters.scope)}`
  ];
  if (filters.division) tags.push(`Divisi: ${filters.division}`);
  if (filters.department) tags.push(`Departemen: ${filters.department}`);
  if (filters.storeType) tags.push(`Kategori Store: ${filters.storeType}`);
  if (filters.regional) tags.push(`Regional: ${filters.regional}`);
  return tags;
};

// ============================================================================
// 1. EXCEL GENERATOR (ExcelJS — Multi-Sheet Lengkap untuk Olah Data HR)
// ============================================================================
const styleHeaderRow = (row) => {
  row.height = 24;
  row.eachCell((cell) => {
    cell.font = { bold: true, color: { argb: 'FFFFFFFF' }, size: 10 };
    cell.fill = { type: 'pattern', pattern: 'solid', fgColor: { argb: `FF${COLORS.navy}` } };
    cell.alignment = { vertical: 'middle', horizontal: 'left', wrapText: true };
    cell.border = {
      top: { style: 'thin', color: { argb: 'FFCBD5E1' } },
      bottom: { style: 'thin', color: { argb: 'FFCBD5E1' } },
      left: { style: 'thin', color: { argb: 'FFCBD5E1' } },
      right: { style: 'thin', color: { argb: 'FFCBD5E1' } }
    };
  });
};

const styleDataRow = (row, idx) => {
  row.height = 20;
  row.eachCell((cell) => {
    cell.font = { size: 10, color: { argb: 'FF0F172A' } };
    if (idx % 2 === 1) {
      cell.fill = { type: 'pattern', pattern: 'solid', fgColor: { argb: 'FFF8FAFC' } };
    }
    cell.alignment = { vertical: 'middle' };
    cell.border = {
      top: { style: 'thin', color: { argb: 'FFE2E8F0' } },
      bottom: { style: 'thin', color: { argb: 'FFE2E8F0' } },
      left: { style: 'thin', color: { argb: 'FFE2E8F0' } },
      right: { style: 'thin', color: { argb: 'FFE2E8F0' } }
    };
  });
};

const addSectionTitle = (ws, title) => {
  if (ws.rowCount > 0) ws.addRow([]);
  const row = ws.addRow([title]);
  row.height = 22;
  row.getCell(1).font = { bold: true, size: 11, color: { argb: `FF${COLORS.red}` } };
  return row;
};

const addStyledTable = (ws, headers, rows, numericColIndexes = [], currencyColIndexes = []) => {
  const headerRow = ws.addRow(headers);
  styleHeaderRow(headerRow);
  rows.forEach((r, idx) => {
    const dataRow = ws.addRow(r);
    styleDataRow(dataRow, idx);
    numericColIndexes.forEach((colIdx) => {
      const cell = dataRow.getCell(colIdx);
      if (typeof cell.value === 'number') {
        cell.numFmt = '#,##0';
        cell.alignment = { vertical: 'middle', horizontal: 'right' };
      }
    });
    currencyColIndexes.forEach((colIdx) => {
      const cell = dataRow.getCell(colIdx);
      if (typeof cell.value === 'number') {
        cell.numFmt = '"Rp "#,##0';
        cell.alignment = { vertical: 'middle', horizontal: 'right' };
      }
    });
  });
};

const autoFitColumns = (ws, minW = 14, maxW = 48) => {
  if (!ws || !Array.isArray(ws.columns)) return;
  ws.columns.forEach((col) => {
    let maxLen = minW;
    col.eachCell({ includeEmpty: false }, (cell) => {
      let text = '';
      if (typeof cell.value === 'number') {
        const formattedNum = Math.round(cell.value).toLocaleString('id-ID');
        text = (cell.numFmt && cell.numFmt.includes('Rp')) ? `Rp ${formattedNum}  ` : formattedNum;
      } else if (cell.value !== null && cell.value !== undefined) {
        text = String(cell.value);
      }
      maxLen = Math.max(maxLen, Math.min(maxW, text.length + 5));
    });
    col.width = maxLen;
  });
};

const buildDashboardExcelBuffer = async (data = {}) => {
  const wb = new ExcelJS.Workbook();
  wb.creator = 'Biensi HR Dashboard';
  wb.created = new Date();

  const filters = data.filters || {};
  const summary = data.summary || {};
  const demo = summary.demographics || {};
  const prod = summary.productivity || {};
  const sb = summary.scopeBreakdown || {};
  const corp = sb.corporate || {};
  const hq = sb.hq || {};
  const store = sb.store || {};
  const ret = summary.retention || {};
  const att = summary.attendanceByScope || {};
  const turnover = data.turnoverAndRetention || {};
  const sp = data.industrialAndSp || {};
  const storePerf = data.storePerformance || {};

  // ---- SHEET 1: RINGKASAN EKSEKUTIF ----
  const ws1 = wb.addWorksheet('1. Ringkasan Eksekutif');
  const titleRow = ws1.addRow(['LAPORAN DASHBOARD EKSEKUTIF HR — PT BIENSI FESYENINDO']);
  titleRow.getCell(1).font = { bold: true, size: 14, color: { argb: `FF${COLORS.navy}` } };
  ws1.addRow([`Periode: ${getPeriodLabel(filters)} | Scope Aktif: ${getScopeLabel(filters.scope)}`]);
  ws1.addRow([`Filter Tambahan: ${buildFilterTags(filters).slice(2).join(' | ') || 'Tidak ada (Semua Unit)'}`]);
  ws1.addRow([`Tanggal Export: ${new Date().toLocaleString('id-ID')}`]);

  addSectionTitle(ws1, 'RINGKASAN KPI UTAMA (SCOPE AKTIF & PERBANDINGAN HO vs STORE)');
  const kpiRows = [];
  if (demo.totalHeadcount !== undefined) {
    kpiRows.push(['Total Headcount (HC)', safeNum(demo.totalHeadcount), safeNum(hq.headcount ?? demo.hqHeadcount), safeNum(store.headcount ?? demo.storeHeadcount)]);
    kpiRows.push(['Rata-rata Usia (Tahun)', safeNum(demo.avgAgeAtPeriod), safeNum(hq.avgAge), safeNum(store.avgAge)]);
    kpiRows.push(['Rata-rata Masa Kerja (Tahun)', safeNum(demo.avgTenureYears), safeNum(hq.avgTenure), safeNum(store.avgTenure)]);
    kpiRows.push(['Rasio Leader : Staff', demo.leaderToStaffRatio || '-', hq.leaderToStaffRatio || '-', store.leaderToStaffRatio || '-']);
  }
  if (prod.totalActualCost !== undefined) {
    kpiRows.push(['Actual Labour Cost (Miliar)', fmtMiliar(prod.totalActualCost), fmtMiliar(hq.productivity?.actualCost), fmtMiliar(store.productivity?.actualCost)]);
    kpiRows.push(['Actual Labour Cost (Nominal Rp)', safeNum(prod.totalActualCost), safeNum(hq.productivity?.actualCost), safeNum(store.productivity?.actualCost)]);
    kpiRows.push(['Budget Labour Cost (Nominal Rp)', safeNum(prod.totalBudgetCost), safeNum(hq.productivity?.budgetCost), safeNum(store.productivity?.budgetCost)]);
    kpiRows.push(['Total Net Sales (Nominal Rp)', safeNum(prod.totalSales), '-', '-']);
    kpiRows.push(['Labour Cost Ratio', prod.labourCostRatio || '0%', hq.productivity?.labourCostRatio || '-', store.productivity?.labourCostRatio || '-']);
    kpiRows.push(['Revenue per HC (Nominal Rp)', safeNum(prod.revenuePerFte), safeNum(hq.productivity?.revenuePerFte), safeNum(store.productivity?.revenuePerFte)]);
    kpiRows.push(['Payroll Multiplier', safeNum(prod.payrollMultiplier), safeNum(hq.productivity?.payrollMultiplier), safeNum(store.productivity?.payrollMultiplier)]);
    kpiRows.push(['Avg Employment Cost / HC (Rp)', safeNum(prod.avgEmploymentCost), safeNum(hq.productivity?.avgEmploymentCost), safeNum(store.productivity?.avgEmploymentCost)]);
  }
  if (summary.retention !== undefined) {
    kpiRows.push(['Total Resign Bulan Terpilih', safeNum(ret.totalResigned), safeNum(turnover.overview?.scopeBreakdown?.hq?.totalMonthly), safeNum(turnover.overview?.scopeBreakdown?.store?.totalMonthly)]);
    kpiRows.push(['Monthly Turnover Rate', ret.turnoverRate || '0.0%', '-', '-']);
    kpiRows.push(['Annual Turnover Rate (YTD)', ret.annualTurnoverRate || '0.0%', '-', '-']);
  }
  if (att.hq || att.store) {
    kpiRows.push([
      'Tingkat Kehadiran (Attendance Rate)',
      '-',
      att.hq ? `${(safeNum(att.hq.attendanceRate) <= 1.5 ? safeNum(att.hq.attendanceRate) * 100 : safeNum(att.hq.attendanceRate)).toFixed(1)}%` : '-',
      att.store ? `${(safeNum(att.store.attendanceRate) <= 1.5 ? safeNum(att.store.attendanceRate) * 100 : safeNum(att.store.attendanceRate)).toFixed(1)}%` : '-'
    ]);
  }
  if (kpiRows.length > 0) {
    addStyledTable(ws1, ['Indikator KPI', 'Scope Aktif', 'Head Office (HO)', 'Store (Toko)'], kpiRows);
  }
  autoFitColumns(ws1);

  // ---- SHEET 2: DEMOGRAFI & JABATAN ----
  if (demo.distribution) {
    const ws2 = wb.addWorksheet('2. Demografi & Jabatan');
    const totalHc = safeNum(demo.totalHeadcount);
    const dist = demo.distribution;

    addSectionTitle(ws2, 'A. KOMPOSISI GENDER');
    const gMap = dist.byGender || {};
    const male = safeNum(gMap['LAKI-LAKI'] ?? gMap.LAKI_LAKI);
    const female = safeNum(gMap.PEREMPUAN);
    addStyledTable(ws2, ['Jenis Kelamin', 'Headcount', 'Persentase'], [
      ['Laki-laki', male, fmtPct(male, totalHc)],
      ['Perempuan', female, fmtPct(female, totalHc)],
      ['Total', male + female, '100.0%']
    ], [2]);

    addSectionTitle(ws2, 'B. KOMPOSISI USIA (7 KATEGORI)');
    const age = dist.byAgeBracket || {};
    addStyledTable(ws2, ['Rentang Usia', 'Headcount', 'Persentase'], [
      ['< 21 Tahun', safeNum(age.under21), fmtPct(age.under21, totalHc)],
      ['21 – 25 Tahun', safeNum(age.age21To25), fmtPct(age.age21To25, totalHc)],
      ['26 – 30 Tahun', safeNum(age.age26To30), fmtPct(age.age26To30, totalHc)],
      ['31 – 40 Tahun', safeNum(age.age31To40), fmtPct(age.age31To40, totalHc)],
      ['41 – 49 Tahun', safeNum(age.age40To50), fmtPct(age.age40To50, totalHc)],
      ['50 – 60 Tahun', safeNum(age.age50To60), fmtPct(age.age50To60, totalHc)],
      ['> 60 Tahun', safeNum(age.over60), fmtPct(age.over60, totalHc)]
    ], [2]);

    addSectionTitle(ws2, 'C. KOMPOSISI MASA KERJA (6 KATEGORI)');
    const ten = dist.byTenureBracket || {};
    addStyledTable(ws2, ['Masa Kerja', 'Headcount', 'Persentase'], [
      ['< 1 Tahun', safeNum(ten.under1Year), fmtPct(ten.under1Year, totalHc)],
      ['1 – 3 Tahun', safeNum(ten.tenure1To3Years), fmtPct(ten.tenure1To3Years, totalHc)],
      ['3 – 5 Tahun', safeNum(ten.tenure3To5Years), fmtPct(ten.tenure3To5Years, totalHc)],
      ['> 5 – 7 Tahun', safeNum(ten.tenure5To7Years), fmtPct(ten.tenure5To7Years, totalHc)],
      ['> 7 – 10 Tahun', safeNum(ten.tenure7To10Years), fmtPct(ten.tenure7To10Years, totalHc)],
      ['> 10 Tahun', safeNum(ten.over10Years), fmtPct(ten.over10Years, totalHc)]
    ], [2]);

    addSectionTitle(ws2, 'D. PIRAMIDA 14 LEVEL JABATAN');
    const lvlList = Array.isArray(dist.byEmployeeLevel) ? dist.byEmployeeLevel : [];
    addStyledTable(
      ws2,
      ['Level Jabatan', 'Headcount', 'Persentase'],
      lvlList.map(l => [l.level, safeNum(l.count), fmtPct(l.count, totalHc)]),
      [2]
    );

    if (dist.byPositionGroup) {
      addSectionTitle(ws2, 'E. KELOMPOK JABATAN (STAFF / LEADER / MANAGEMENT)');
      const pg = dist.byPositionGroup;
      addStyledTable(ws2, ['Kelompok', 'Headcount', 'Avg Usia (Thn)', 'Avg Masa Kerja (Thn)'], [
        ['Staff', safeNum(pg.staff?.count), safeNum(pg.staff?.avgAge), safeNum(pg.staff?.avgTenure)],
        ['Leader', safeNum(pg.leader?.count), safeNum(pg.leader?.avgAge), safeNum(pg.leader?.avgTenure)],
        ['Management', safeNum(pg.management?.count), safeNum(pg.management?.avgAge), safeNum(pg.management?.avgTenure)]
      ], [2]);
    }

    const activeScopeObj = String(filters.scope || '').toUpperCase().includes('HQ')
      ? hq
      : (String(filters.scope || '').toUpperCase().includes('STORE') ? store : corp);
    const empStd = activeScopeObj.byEmploymentStandard;
    if (empStd) {
      addSectionTitle(ws2, 'F. STATUS KARYAWAN / TIPE KONTRAK');
      addStyledTable(ws2, ['Tipe Kontrak', 'Headcount', 'Persentase'], [
        ['Fulltime (PKWTT / Tetap)', safeNum(empStd.pkwtt), fmtPct(empStd.pkwtt, totalHc)],
        ['Contract (PKWT / Kontrak)', safeNum(empStd.pkwt), fmtPct(empStd.pkwt, totalHc)],
        ['Part Time (Freelance)', safeNum(empStd.partTime), fmtPct(empStd.partTime, totalHc)],
        ['Internship (Magang)', safeNum(empStd.internship), fmtPct(empStd.internship, totalHc)],
        ['Perbantuan', safeNum(empStd.perbantuan), fmtPct(empStd.perbantuan, totalHc)],
        ['Borongan', safeNum(empStd.borongan), fmtPct(empStd.borongan, totalHc)],
        ['Mitra', safeNum(empStd.mitra), fmtPct(empStd.mitra, totalHc)]
      ], [2]);
    }

    const bpjs = activeScopeObj.bpjs;
    if (bpjs) {
      addSectionTitle(ws2, 'G. KEPESERTAAN BPJS');
      addStyledTable(ws2, ['Program BPJS', 'Terdaftar', 'Belum Terdaftar', 'Persentase Terdaftar'], [
        ['BPJS Ketenagakerjaan', safeNum(bpjs.ketenagakerjaan?.registered), safeNum(bpjs.ketenagakerjaan?.unregistered), `${safeNum(bpjs.ketenagakerjaan?.registeredPct)}%`],
        ['BPJS Kesehatan', safeNum(bpjs.kesehatan?.registered), safeNum(bpjs.kesehatan?.unregistered), `${safeNum(bpjs.kesehatan?.registeredPct)}%`]
      ], [2, 3]);
    }

    if (Array.isArray(data.headcountTrajectory) && data.headcountTrajectory.length > 0) {
      addSectionTitle(ws2, 'H. TREN HEADCOUNT TAHUNAN (PERIODE BULAN SAMA)');
      addStyledTable(
        ws2,
        ['Tahun', 'Head Office (HO)', 'Store (Toko)', 'Total Corporate'],
        data.headcountTrajectory.map(t => [t.year, safeNum(t.hq), safeNum(t.store), safeNum(t.total)]),
        [2, 3, 4]
      );
    }

    autoFitColumns(ws2);
  }

  // ---- SHEET 3: LABOUR COST & PRODUKSI ----
  if (prod.costByDivision || prod.productionProductivity || Array.isArray(data.productionHistory)) {
    const ws3 = wb.addWorksheet('3. Labour Cost & Produksi');
    if (Array.isArray(prod.costByDivision) && prod.costByDivision.length > 0) {
      addSectionTitle(ws3, 'A. LABOUR COST PER DIVISI');
      addStyledTable(
        ws3,
        ['Divisi', 'HC', 'Budget Cost', 'Actual Cost', 'Varians (Rp)', 'Varians (%)', 'Ratio thd Revenue', 'Status'],
        prod.costByDivision.map(d => [d.name, safeNum(d.headcount), safeNum(d.budgetCost), safeNum(d.actualCost), safeNum(d.variansAmount), d.variansPercentage, d.labourCostRatio, d.statusAnggaran]),
        [2],
        [3, 4, 5]
      );
    }
    if (Array.isArray(prod.costByDepartment) && prod.costByDepartment.length > 0) {
      addSectionTitle(ws3, 'B. LABOUR COST PER DEPARTEMEN');
      addStyledTable(
        ws3,
        ['Departemen', 'Divisi Induk', 'HC', 'Budget Cost', 'Actual Cost', 'Varians (Rp)', 'Varians (%)', 'Status'],
        prod.costByDepartment.map(d => [d.name, d.parentDivision || '-', safeNum(d.headcount), safeNum(d.budgetCost), safeNum(d.actualCost), safeNum(d.variansAmount), d.variansPercentage, d.statusAnggaran]),
        [3],
        [4, 5, 6]
      );
    }
    if (Array.isArray(prod.costByEmploymentType) && prod.costByEmploymentType.length > 0) {
      addSectionTitle(ws3, 'C. LABOUR COST PER TIPE KONTRAK');
      addStyledTable(
        ws3,
        ['Tipe Kontrak', 'HC', 'Budget Cost', 'Actual Cost', 'Varians (Rp)', 'Status'],
        prod.costByEmploymentType.map(d => [d.name, safeNum(d.headcount), safeNum(d.budgetCost), safeNum(d.actualCost), safeNum(d.variansAmount), d.statusAnggaran]),
        [2],
        [3, 4, 5]
      );
    }
    if (prod.productionProductivity) {
      const pp = prod.productionProductivity;
      addSectionTitle(ws3, 'D. PRODUKTIVITAS PRODUKSI (SUPPLY CHAIN)');
      addStyledTable(ws3, ['Metrik Produksi', 'Nilai'], [
        ['Headcount Supply Chain', safeNum(pp.productionHeadcount)],
        ['Total Headcount Scope', safeNum(pp.totalHeadcount)],
        ['Rasio Produksi : Total HC', pp.ratioText || '-'],
        ['Target Rasio Maksimal', pp.targetDecimal ?? 0.05],
        ['Status Target', pp.isTargetAchieved ? 'Tercapai' : 'Melebihi Target'],
        ['Production Qty (Pcs)', safeNum(pp.productionQty)],
        ['Output / Karyawan Produksi', safeNum(pp.outputPerProductionEmployee)],
        ['Output / Total Karyawan', safeNum(pp.outputPerTotalEmployee)]
      ], [2]);
    }
    if (Array.isArray(data.productionHistory) && data.productionHistory.length > 0) {
      addSectionTitle(ws3, 'E. RIWAYAT PRODUKSI TAHUN BERJALAN');
      addStyledTable(
        ws3,
        ['Bulan', 'Tahun', 'Production Qty (Pcs)', 'Catatan'],
        data.productionHistory.map(p => [MONTH_NAMES_ID[p.month - 1] || p.month, p.year, safeNum(p.productionQty), p.notes || '-']),
        [3]
      );
    }
    autoFitColumns(ws3);
  }

  // ---- SHEET 4: PERFORMA STORE ----
  if (storePerf.costRatioByStoreType || storePerf.storeLeaderboard) {
    const ws4 = wb.addWorksheet('4. Performa Store');
    if (Array.isArray(storePerf.costRatioByStoreType) && storePerf.costRatioByStoreType.length > 0) {
      addSectionTitle(ws4, 'A. RINGKASAN PER KATEGORI STORE');
      addStyledTable(
        ws4,
        ['Kategori Store', 'Jumlah Toko', 'HC', 'Net Sales', 'Target Sales', 'Labour Cost', 'Cost Ratio'],
        storePerf.costRatioByStoreType.map(c => [
          c.storeType, safeNum(c.storeCount), safeNum(c.headcount),
          safeNum(c.netSales), safeNum(c.targetSales), safeNum(c.labourCost), c.labourCostRatio || '-'
        ]),
        [2, 3],
        [4, 5, 6]
      );
    }
    if (Array.isArray(storePerf.storeLeaderboard) && storePerf.storeLeaderboard.length > 0) {
      addSectionTitle(ws4, 'B. STORE LEADERBOARD (LENGKAP)');
      addStyledTable(
        ws4,
        ['No', 'Nama Toko', 'Kategori', 'Regional', 'HC', 'Net Sales', 'Target Sales', 'Achievement', 'Revenue / HC', 'Labour Cost', 'Cost Ratio'],
        storePerf.storeLeaderboard.map((s, idx) => [
          idx + 1, s.storeName, s.storeType || '-', s.region || '-', safeNum(s.headcount),
          safeNum(s.netSales), safeNum(s.targetSales), s.achievement || '-',
          safeNum(s.revenuePerFte), safeNum(s.labourCost), s.labourCostRatio || '-'
        ]),
        [1, 5],
        [6, 7, 9, 10]
      );
    }
    autoFitColumns(ws4);
  }

  // ---- SHEET 5: TURNOVER, SP & COMPLIANCE ----
  const hasSheet5 = Boolean(
    turnover.overview || sp.corporateSp || sp.overdueContracts || sp.disputes || data.compliance?.kpi
  );
  if (hasSheet5) {
    const ws5 = wb.addWorksheet('5. Turnover, SP & Compliance');
    if (turnover.overview) {
      const kpi = turnover.overview.kpi || {};
      const tScope = turnover.overview.scopeBreakdown || {};
      addSectionTitle(ws5, 'A. TURNOVER & RETENSI');
      addStyledTable(ws5, ['Indikator Turnover', 'Nilai'], [
        ['Total Keluar Bulan Terpilih', safeNum(kpi.monthlyTurnover)],
        ['Monthly Turnover Rate', kpi.monthlyTurnoverRate || '0.0%'],
        ['Total Keluar Tahun Berjalan (YTD)', safeNum(kpi.totalYtd)],
        ['Annual Turnover Rate (YTD)', kpi.annualTurnoverRate || '0.0%'],
        ['Voluntary (Resign) Bulan Ini', `${safeNum(kpi.voluntaryCount)} (${kpi.voluntaryPct || '0%'})`],
        ['Non-Voluntary Bulan Ini', `${safeNum(kpi.nonVoluntaryCount)} (${kpi.nonVoluntaryPct || '0%'})`],
        ['HO Keluar Bulan Ini', safeNum(tScope.hq?.totalMonthly)],
        ['Store Keluar Bulan Ini', safeNum(tScope.store?.totalMonthly)]
      ], [2]);

      const cw = turnover.contractWatch || {};
      addSectionTitle(ws5, 'B. PEMANTAUAN KONTRAK AKAN HABIS (< 30 HARI)');
      addStyledTable(ws5, ['Scope', 'Jumlah Karyawan'], [
        ['Corporate', safeNum(cw.expiringByScope?.corporate)],
        ['Head Office (HO)', safeNum(cw.expiringByScope?.hq)],
        ['Store (Toko)', safeNum(cw.expiringByScope?.store)]
      ], [2]);

      if (Array.isArray(cw.expiringList) && cw.expiringList.length > 0) {
        addStyledTable(
          ws5,
          ['Nama Karyawan', 'Jabatan', 'Unit / Store', 'Tanggal Habis', 'Sisa Hari', 'Status'],
          cw.expiringList.map(e => [
            e.name || '-', e.position || '-', e.unit || 'HO',
            e.endDate ? new Date(e.endDate).toISOString().slice(0, 10) : '-',
            safeNum(e.sisaHari), e.status || '-'
          ]),
          [5]
        );
      }
    }

    if (sp.corporateSp || sp.overdueContracts || sp.disputes || data.compliance) {
      if (sp.corporateSp) {
        addSectionTitle(ws5, 'C. SURAT PERINGATAN (SP)');
        addStyledTable(ws5, ['Scope', 'Total SP', 'SP Aktif', 'SP Non-Aktif', 'SP1', 'SP2', 'SP3', 'Tata Tertib', 'Non-Tata Tertib'], [
          ['Corporate', safeNum(sp.corporateSp.total), safeNum(sp.corporateSp.spAktif), safeNum(sp.corporateSp.spNonAktif), safeNum(sp.corporateSp.sp1), safeNum(sp.corporateSp.sp2), safeNum(sp.corporateSp.sp3), safeNum(sp.corporateSp.tataTertib), safeNum(sp.corporateSp.nonTataTertib)],
          ['Head Office (HO)', safeNum(sp.hqSp?.total), safeNum(sp.hqSp?.spAktif), safeNum(sp.hqSp?.spNonAktif), safeNum(sp.hqSp?.sp1), safeNum(sp.hqSp?.sp2), safeNum(sp.hqSp?.sp3), safeNum(sp.hqSp?.tataTertib), safeNum(sp.hqSp?.nonTataTertib)],
          ['Store (Toko)', safeNum(sp.storeSp?.total), safeNum(sp.storeSp?.spAktif), safeNum(sp.storeSp?.spNonAktif), safeNum(sp.storeSp?.sp1), safeNum(sp.storeSp?.sp2), safeNum(sp.storeSp?.sp3), safeNum(sp.storeSp?.tataTertib), safeNum(sp.storeSp?.nonTataTertib)]
        ], [2, 3, 4, 5, 6, 7, 8, 9]);
      }
      if (sp.overdueContracts) {
        addSectionTitle(ws5, 'D. KONTRAK LEWAT JATUH TEMPO (PERIODE TERPILIH)');
        addStyledTable(ws5, ['Scope', 'Jumlah'], [
          ['Corporate', safeNum(sp.overdueContracts.corporate)],
          ['Head Office (HO)', safeNum(sp.overdueContracts.hq)],
          ['Store (Toko)', safeNum(sp.overdueContracts.store)]
        ], [2]);
      }
      if (sp.disputes) {
        const dCorp = sp.disputes.corporate || {};
        addSectionTitle(ws5, 'E. HUBUNGAN INDUSTRIAL');
        addStyledTable(ws5, ['Total Kasus', 'Selesai', 'Dalam Proses', 'Bipartit', 'Mediasi', 'PHI'], [
          [safeNum(dCorp.total), safeNum(dCorp.selesai), safeNum(dCorp.proses), safeNum(dCorp.bipartit), safeNum(dCorp.mediasi), safeNum(dCorp.phi)]
        ], [1, 2, 3, 4, 5, 6]);
      }
      if (data.compliance?.kpi) {
        const ck = data.compliance.kpi;
        addSectionTitle(ws5, 'F. COMPLIANCE & PERIZINAN (WLKP / PP / K3)');
        addStyledTable(ws5, ['Total Dokumen', 'Patuh', 'Segera Habis', 'Kadaluarsa'], [
          [safeNum(ck.total), safeNum(ck.patuh), safeNum(ck.akanJatuhTempo), safeNum(ck.kadaluarsa)]
        ], [1, 2, 3, 4]);
      }
    }
    autoFitColumns(ws5);
  }

  const arrayBuf = await wb.xlsx.writeBuffer();
  return Buffer.from(arrayBuf);
};

// ============================================================================
// 2. PDF GENERATOR (PDFKit — Executive Resume Siap Presentasi & Ramah Dibaca)
// ============================================================================
const buildDashboardPdfBuffer = (data = {}) => {
  return new Promise((resolve, reject) => {
    try {
      const doc = new PDFDocument({
        size: 'A4',
        margin: 40,
        bufferPages: true,
        info: {
          Title: `HR Executive Report - ${getPeriodLabel(data.filters)}`,
          Author: 'Biensi HR Dashboard'
        }
      });

      const chunks = [];
      doc.on('data', (c) => chunks.push(c));
      doc.on('end', () => resolve(Buffer.concat(chunks)));
      doc.on('error', reject);

      const pageW = doc.page.width;
      const margin = 40;
      const contentW = pageW - margin * 2;
      const bottomLimit = doc.page.height - 52;

      const filters = data.filters || {};
      const summary = data.summary || {};
      const demo = summary.demographics || {};
      const prod = summary.productivity || {};
      const sb = summary.scopeBreakdown || {};
      const hq = sb.hq || {};
      const store = sb.store || {};
      const corp = sb.corporate || {};
      const ret = summary.retention || {};
      const turnover = data.turnoverAndRetention || {};
      const sp = data.industrialAndSp || {};
      const storePerf = data.storePerformance || {};

      const ensureSpace = (neededH) => {
        if (doc.y + neededH > bottomLimit) {
          doc.addPage();
          doc.y = 44;
        }
      };

      const drawSectionHeader = (title) => {
        ensureSpace(44);
        doc.moveDown(0.5);
        const y = doc.y;
        doc.rect(margin, y, 4, 15).fill(COLORS.redHex);
        doc.font('Helvetica-Bold').fontSize(11.5).fillColor(COLORS.navyHex)
          .text(title, margin + 10, y + 1, { width: contentW - 10 });
        doc.y = y + 20;
      };

      const drawTable = (headers, rows, colWidths, alignRightCols = []) => {
        const rowH = 19;
        ensureSpace(rowH * 2 + 6);

        const drawHeader = () => {
          const y = doc.y;
          doc.rect(margin, y, contentW, rowH).fill(COLORS.navyHex);
          let x = margin;
          doc.font('Helvetica-Bold').fontSize(8.5).fillColor(COLORS.whiteHex);
          headers.forEach((h, i) => {
            const align = alignRightCols.includes(i) ? 'right' : 'left';
            doc.text(String(h), x + 6, y + 5, { width: colWidths[i] - 12, align, lineBreak: false });
            x += colWidths[i];
          });
          doc.y = y + rowH;
        };

        drawHeader();

        rows.forEach((r, rowIdx) => {
          if (doc.y + rowH > bottomLimit) {
            doc.addPage();
            doc.y = 44;
            drawHeader();
          }
          const y = doc.y;
          if (rowIdx % 2 === 1) {
            doc.rect(margin, y, contentW, rowH).fill(COLORS.zebraHex);
          }
          doc.moveTo(margin, y + rowH).lineTo(margin + contentW, y + rowH).lineWidth(0.4).strokeColor('#E2E8F0').stroke();
          let x = margin;
          doc.font('Helvetica').fontSize(8.8).fillColor(COLORS.navyHex);
          r.forEach((val, i) => {
            const align = alignRightCols.includes(i) ? 'right' : 'left';
            doc.text(String(val ?? '-'), x + 6, y + 5, { width: colWidths[i] - 12, align, ellipsis: true, lineBreak: false });
            x += colWidths[i];
          });
          doc.y = y + rowH;
        });
        doc.moveDown(0.4);
      };

      // ---- KOP LAPORAN (PAGE 1) ----
      doc.rect(0, 0, pageW, 86).fill(COLORS.navyHex);
      doc.rect(0, 86, pageW, 4).fill(COLORS.redHex);
      doc.font('Helvetica-Bold').fontSize(16).fillColor(COLORS.whiteHex)
        .text('RINGKASAN EKSEKUTIF HR DASHBOARD', margin, 22, { width: contentW });
      doc.font('Helvetica').fontSize(10).fillColor('#CBD5E1')
        .text('PT Biensi Fesyenindo  |  Laporan Agregat Resmi Sesuai Filter Dashboard', margin, 44, { width: contentW });
      doc.font('Helvetica-Bold').fontSize(9.5).fillColor('#F8FAFC')
        .text(buildFilterTags(filters).join('   •   '), margin, 62, { width: contentW });

      doc.y = 104;

      // ---- HERO KPI CARDS (2 BARIS x 3 KOLOM — BESAR & NYAMAN DIBACA) ----
      const cards = [];
      if (demo.totalHeadcount !== undefined) {
        cards.push({
          label: 'TOTAL HEADCOUNT',
          value: `${fmtInt(demo.totalHeadcount)} Orang`,
          sub: `HO: ${fmtInt(hq.headcount ?? demo.hqHeadcount)}  |  Store: ${fmtInt(store.headcount ?? demo.storeHeadcount)}`
        });
        cards.push({
          label: 'RATA-RATA USIA & MASA KERJA',
          value: `${demo.avgAgeAtPeriod || 0} Thn / ${demo.avgTenureYears || 0} Thn`,
          sub: `Rasio Leader : Staff = ${demo.leaderToStaffRatio || '-'}`
        });
      }
      if (prod.totalActualCost !== undefined) {
        cards.push({
          label: 'ACTUAL LABOUR COST',
          value: fmtMiliar(prod.totalActualCost),
          sub: `Budget: ${fmtMiliar(prod.totalBudgetCost)}`
        });
        cards.push({
          label: 'NET SALES & LABOUR RATIO',
          value: fmtMiliar(prod.totalSales),
          sub: `Cost Ratio: ${prod.labourCostRatio || '0%'}  |  Multiplier: ${prod.payrollMultiplier || 0}x`
        });
      }
      if (summary.retention !== undefined) {
        cards.push({
          label: 'TURNOVER BULAN TERPILIH',
          value: `${fmtInt(ret.totalResigned)} Orang (${ret.turnoverRate || '0.0%'})`,
          sub: `Annual YTD Rate: ${ret.annualTurnoverRate || '0.0%'}`
        });
      }
      if (sp.corporateSp) {
        cards.push({
          label: 'SURAT PERINGATAN & KONTRAK',
          value: `${fmtInt(sp.corporateSp.spAktif)} SP Aktif`,
          sub: `Kontrak Lewat Jatuh Tempo: ${fmtInt(sp.overdueContracts?.corporate)}`
        });
      }

      if (cards.length > 0) {
        const cardGap = 10;
        const cardW = (contentW - cardGap * 2) / 3;
        const cardH = 56;
        for (let i = 0; i < cards.length; i += 3) {
          ensureSpace(cardH + 10);
          const rowCards = cards.slice(i, i + 3);
          const y = doc.y;
          rowCards.forEach((c, idx) => {
            const x = margin + idx * (cardW + cardGap);
            doc.roundedRect(x, y, cardW, cardH, 4).fillAndStroke(COLORS.cardBgHex, COLORS.borderHex);
            doc.font('Helvetica-Bold').fontSize(7.5).fillColor(COLORS.slateMutedHex)
              .text(c.label, x + 10, y + 8, { width: cardW - 20 });
            doc.font('Helvetica-Bold').fontSize(12).fillColor(COLORS.navyHex)
              .text(c.value, x + 10, y + 21, { width: cardW - 20 });
            doc.font('Helvetica').fontSize(7.8).fillColor(COLORS.slateDarkHex)
              .text(c.sub, x + 10, y + 39, { width: cardW - 20, ellipsis: true, lineBreak: false });
          });
          doc.y = y + cardH + 10;
        }
      }

      // ---- SECTION 1: DEMOGRAFI ----
      if (demo.distribution) {
        const totalHc = safeNum(demo.totalHeadcount);
        const dist = demo.distribution;
        const gMap = dist.byGender || {};
        const male = safeNum(gMap['LAKI-LAKI'] ?? gMap.LAKI_LAKI);
        const female = safeNum(gMap.PEREMPUAN);

        drawSectionHeader('1. KOMPOSISI DEMOGRAFI KARYAWAN');
        drawTable(
          ['Kategori Gender', 'Jumlah', 'Persentase'],
          [
            ['Laki-laki', fmtInt(male), fmtPct(male, totalHc)],
            ['Perempuan', fmtInt(female), fmtPct(female, totalHc)]
          ],
          [contentW * 0.56, contentW * 0.22, contentW * 0.22],
          [1, 2]
        );

        const age = dist.byAgeBracket || {};
        drawTable(
          ['Rentang Usia', 'Jumlah', 'Persentase'],
          [
            ['< 21 Tahun', fmtInt(age.under21), fmtPct(age.under21, totalHc)],
            ['21 – 25 Tahun', fmtInt(age.age21To25), fmtPct(age.age21To25, totalHc)],
            ['26 – 30 Tahun', fmtInt(age.age26To30), fmtPct(age.age26To30, totalHc)],
            ['31 – 40 Tahun', fmtInt(age.age31To40), fmtPct(age.age31To40, totalHc)],
            ['41 – 49 Tahun', fmtInt(age.age40To50), fmtPct(age.age40To50, totalHc)],
            ['50 – 60 Tahun', fmtInt(age.age50To60), fmtPct(age.age50To60, totalHc)],
            ['> 60 Tahun', fmtInt(age.over60), fmtPct(age.over60, totalHc)]
          ],
          [contentW * 0.56, contentW * 0.22, contentW * 0.22],
          [1, 2]
        );

        const ten = dist.byTenureBracket || {};
        drawTable(
          ['Rentang Masa Kerja', 'Jumlah', 'Persentase'],
          [
            ['< 1 Tahun', fmtInt(ten.under1Year), fmtPct(ten.under1Year, totalHc)],
            ['1 – 3 Tahun', fmtInt(ten.tenure1To3Years), fmtPct(ten.tenure1To3Years, totalHc)],
            ['3 – 5 Tahun', fmtInt(ten.tenure3To5Years), fmtPct(ten.tenure3To5Years, totalHc)],
            ['> 5 – 7 Tahun', fmtInt(ten.tenure5To7Years), fmtPct(ten.tenure5To7Years, totalHc)],
            ['> 7 – 10 Tahun', fmtInt(ten.tenure7To10Years), fmtPct(ten.tenure7To10Years, totalHc)],
            ['> 10 Tahun', fmtInt(ten.over10Years), fmtPct(ten.over10Years, totalHc)]
          ],
          [contentW * 0.56, contentW * 0.22, contentW * 0.22],
          [1, 2]
        );

        // ---- SECTION 2: JABATAN, KONTRAK & BPJS ----
        drawSectionHeader('2. STRUKTUR JABATAN, STATUS KONTRAK & BPJS');
        const lvlList = Array.isArray(dist.byEmployeeLevel) ? dist.byEmployeeLevel : [];
        if (lvlList.length > 0) {
          drawTable(
            ['Level Jabatan (14 Tingkat)', 'Jumlah', 'Persentase'],
            lvlList.map(l => [l.level, fmtInt(l.count), fmtPct(l.count, totalHc)]),
            [contentW * 0.56, contentW * 0.22, contentW * 0.22],
            [1, 2]
          );
        }

        const activeScopeObj = String(filters.scope || '').toUpperCase().includes('HQ')
          ? hq
          : (String(filters.scope || '').toUpperCase().includes('STORE') ? store : corp);
        const empStd = activeScopeObj.byEmploymentStandard;
        if (empStd) {
          drawTable(
            ['Status Karyawan / Tipe Kontrak', 'Jumlah', 'Persentase'],
            [
              ['Fulltime (PKWTT / Tetap)', fmtInt(empStd.pkwtt), fmtPct(empStd.pkwtt, totalHc)],
              ['Contract (PKWT / Kontrak)', fmtInt(empStd.pkwt), fmtPct(empStd.pkwt, totalHc)],
              ['Part Time (Freelance)', fmtInt(empStd.partTime), fmtPct(empStd.partTime, totalHc)],
              ['Internship (Magang)', fmtInt(empStd.internship), fmtPct(empStd.internship, totalHc)],
              ['Perbantuan', fmtInt(empStd.perbantuan), fmtPct(empStd.perbantuan, totalHc)],
              ['Borongan', fmtInt(empStd.borongan), fmtPct(empStd.borongan, totalHc)],
              ['Mitra', fmtInt(empStd.mitra), fmtPct(empStd.mitra, totalHc)]
            ],
            [contentW * 0.56, contentW * 0.22, contentW * 0.22],
            [1, 2]
          );
        }

        const bpjs = activeScopeObj.bpjs;
        if (bpjs) {
          drawTable(
            ['Program BPJS', 'Terdaftar', 'Belum Terdaftar', '% Terdaftar'],
            [
              ['BPJS Ketenagakerjaan', fmtInt(bpjs.ketenagakerjaan?.registered), fmtInt(bpjs.ketenagakerjaan?.unregistered), `${safeNum(bpjs.ketenagakerjaan?.registeredPct)}%`],
              ['BPJS Kesehatan', fmtInt(bpjs.kesehatan?.registered), fmtInt(bpjs.kesehatan?.unregistered), `${safeNum(bpjs.kesehatan?.registeredPct)}%`]
            ],
            [contentW * 0.40, contentW * 0.20, contentW * 0.22, contentW * 0.18],
            [1, 2, 3]
          );
        }
      }

      // ---- SECTION 3: LABOUR COST & PRODUKTIVITAS ----
      if (Array.isArray(prod.costByDivision) && prod.costByDivision.length > 0) {
        drawSectionHeader('3. LABOUR COST PER DIVISI & PRODUKTIVITAS');
        drawTable(
          ['Divisi', 'HC', 'Budget', 'Actual Cost', 'Varians (%)'],
          prod.costByDivision.map(d => [d.name, fmtInt(d.headcount), fmtMiliar(d.budgetCost), fmtMiliar(d.actualCost), d.variansPercentage || '0%']),
          [contentW * 0.34, contentW * 0.10, contentW * 0.20, contentW * 0.22, contentW * 0.14],
          [1, 2, 3, 4]
        );
      }
      if (prod.productionProductivity) {
        const pp = prod.productionProductivity;
        drawTable(
          ['Produktivitas Produksi (Supply Chain)', 'Nilai'],
          [
            ['HC Supply Chain / Total HC', `${fmtInt(pp.productionHeadcount)} / ${fmtInt(pp.totalHeadcount)} (${pp.ratioText || '-'})`],
            ['Production Qty Bulan Terpilih', `${fmtInt(pp.productionQty)} Pcs`],
            ['Output per Karyawan Produksi', `${fmtInt(pp.outputPerProductionEmployee)} Pcs`]
          ],
          [contentW * 0.56, contentW * 0.44],
          [1]
        );
      }

      // ---- SECTION 4: PERFORMA STORE (RINGKASAN + TOP 10) ----
      if (Array.isArray(storePerf.costRatioByStoreType) && storePerf.costRatioByStoreType.length > 0) {
        drawSectionHeader('4. RINGKASAN PERFORMA STORE (KATEGORI & TOP 10)');
        drawTable(
          ['Kategori Store', 'Toko', 'HC', 'Net Sales', 'Labour Cost', 'Ratio'],
          storePerf.costRatioByStoreType.map(c => [
            c.storeType, fmtInt(c.storeCount), fmtInt(c.headcount),
            fmtMiliar(c.netSales), fmtMiliar(c.labourCost), c.labourCostRatio || '-'
          ]),
          [contentW * 0.25, contentW * 0.10, contentW * 0.10, contentW * 0.21, contentW * 0.21, contentW * 0.13],
          [1, 2, 3, 4, 5]
        );
      }
      if (Array.isArray(storePerf.storeLeaderboard) && storePerf.storeLeaderboard.length > 0) {
        const top10 = storePerf.storeLeaderboard.slice(0, 10);
        drawTable(
          ['Top 10 Store', 'Kategori', 'HC', 'Net Sales', 'Achv.', 'Cost Ratio'],
          top10.map((s, idx) => [
            `${idx + 1}. ${s.storeName}`, s.storeType || '-', fmtInt(s.headcount),
            fmtRp(s.netSales), s.achievement || '-', s.labourCostRatio || '-'
          ]),
          [contentW * 0.30, contentW * 0.16, contentW * 0.08, contentW * 0.22, contentW * 0.12, contentW * 0.12],
          [2, 3, 4, 5]
        );
        doc.font('Helvetica-Oblique').fontSize(8).fillColor(COLORS.slateMutedHex)
          .text('* Menampilkan 10 store teratas berdasarkan Net Sales. Daftar lengkap seluruh store tersedia di export Excel (.xlsx).', margin, doc.y);
        doc.moveDown(0.5);
      }

      // ---- SECTION 5: TURNOVER, SP, HI & COMPLIANCE ----
      if (turnover.overview || sp.corporateSp || data.compliance?.kpi) {
        drawSectionHeader('5. TURNOVER, KONTRAK, SURAT PERINGATAN & COMPLIANCE');
        const rows5 = [];
        if (turnover.overview?.kpi) {
          const k = turnover.overview.kpi;
          rows5.push(['Turnover Bulan Terpilih (Voluntary / Non-Voluntary)', `${fmtInt(k.monthlyTurnover)} Orang (${k.voluntaryCount || 0} / ${k.nonVoluntaryCount || 0}) — ${k.monthlyTurnoverRate || '0%'}`]);
          rows5.push(['Kontrak Akan Habis (< 30 Hari)', `${fmtInt(turnover.contractWatch?.expiringByScope?.corporate)} Orang`]);
        }
        if (sp.overdueContracts) {
          rows5.push(['Kontrak Lewat Jatuh Tempo (Periode Terpilih)', `${fmtInt(sp.overdueContracts.corporate)} Orang (HO: ${fmtInt(sp.overdueContracts.hq)}, Store: ${fmtInt(sp.overdueContracts.store)})`]);
        }
        if (sp.corporateSp) {
          rows5.push(['Surat Peringatan (SP) Corporate', `Total ${fmtInt(sp.corporateSp.total)} | Aktif: ${fmtInt(sp.corporateSp.spAktif)} | Non-Aktif: ${fmtInt(sp.corporateSp.spNonAktif)}`]);
        }
        if (sp.disputes?.corporate) {
          const d = sp.disputes.corporate;
          rows5.push(['Kasus Hubungan Industrial', `Total ${fmtInt(d.total)} (Selesai: ${fmtInt(d.selesai)}, Proses: ${fmtInt(d.proses)})`]);
        }
        if (data.compliance?.kpi) {
          const ck = data.compliance.kpi;
          rows5.push(['Perizinan Compliance (WLKP / PP / K3)', `Total ${fmtInt(ck.total)} | Patuh: ${fmtInt(ck.patuh)} | Segera Habis: ${fmtInt(ck.akanJatuhTempo)} | Kadaluarsa: ${fmtInt(ck.kadaluarsa)}`]);
        }
        if (rows5.length > 0) {
          drawTable(['Aspek Kepatuhan & Retensi', 'Ringkasan'], rows5, [contentW * 0.44, contentW * 0.56]);
        }
      }

      // ---- FOOTER NOMOR HALAMAN DI SEMUA HALAMAN ----
      const range = doc.bufferedPageRange();
      for (let i = 0; i < range.count; i++) {
        doc.switchToPage(range.start + i);
        // [FIX] Nol-kan bottom margin sementara saat menulis footer agar PDFKit tidak memicu halaman kosong baru
        const prevBottomMargin = doc.page.margins.bottom;
        doc.page.margins.bottom = 0;
        const footerY = doc.page.height - 28;
        doc.font('Helvetica').fontSize(8).fillColor(COLORS.slateMutedHex)
          .text(
            `PT Biensi Fesyenindo — HR Executive Dashboard Report  |  Dicetak: ${new Date().toLocaleDateString('id-ID')}`,
            margin,
            footerY,
            { width: contentW * 0.75, lineBreak: false }
          )
          .text(
            `Halaman ${i + 1} dari ${range.count}`,
            margin + contentW * 0.75,
            footerY,
            { width: contentW * 0.25, align: 'right', lineBreak: false }
          );
        doc.page.margins.bottom = prevBottomMargin;
      }

      doc.end();
    } catch (err) {
      reject(err);
    }
  });
};

module.exports = {
  buildDashboardExcelBuffer,
  buildDashboardPdfBuffer
};
