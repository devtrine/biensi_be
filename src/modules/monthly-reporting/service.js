const repository = require('./repository');
const prisma = require('../../config/database');
const { readWorkbookSafe, sheetToMatrix } = require('../../utils/excelReader');
const {
  computeCompletedAgeYears,
  computeTenureYearsDecimal
} = require('../../utils/snapshotMetrics');

// Hitung usia/masa kerja ke format Desimal (fallback jika tidak ada konteks periode)
const calculateYears = (startDate) => {
  if (!startDate) return null;
  const diffInMs = new Date() - new Date(startDate);
  const years = diffInMs / (1000 * 60 * 60 * 24 * 365.25);
  return parseFloat(years.toFixed(2));
};

// Tambahkan fungsi utility
const parseMonthYear = (monthStr) => {
  if (!monthStr) return null;
  const str = String(monthStr).toUpperCase().trim();
  if (str.includes('TOTAL') || str.includes('BY KEU')) return null;
  const months = {
    'JAN': 1, 'JANUARI': 1, 'JANUARY': 1,
    'FEB': 2, 'FEBRUARI': 2, 'FEBRUARY': 2, 'PEB': 2,
    'MAR': 3, 'MARET': 3, 'MARCH': 3,
    'APR': 4, 'APRIL': 4,
    'MEI': 5, 'MAY': 5,
    'JUN': 6, 'JUNI': 6, 'JUNE': 6,
    'JUL': 7, 'JULI': 7, 'JULY': 7,
    'AGU': 8, 'AGUST': 8, 'AGUSTUS': 8, 'AGT': 8, 'AUG': 8, 'AUGUST': 8,
    'SEP': 9, 'SEPT': 9, 'SEPTEMBER': 9,
    'OKT': 10, 'OKTOBER': 10, 'OCT': 10, 'OCTOBER': 10,
    'NOV': 11, 'NOVEMBER': 11, 'NOP': 11,
    'DES': 12, 'DESEMBER': 12, 'DEC': 12, 'DECEMBER': 12
  };

  // Pisahkan berdasarkan spasi, garis miring (/), atau tanda hubung (-)
  const parts = str.split(/[\s/\\-]+/).filter(Boolean);
  if (parts.length < 2) return null;
  const monthName = parts[parts.length - 2].replace(/[^A-Z]/g, '');
  const year = parseInt(parts[parts.length - 1], 10);

  const month = months[monthName];
  if (!month || isNaN(year)) return null;
  return { year, month };
};

const parseSalesNum = (val) => {
  if (val === null || val === undefined || val === '') return 0;
  if (typeof val === 'number') return isNaN(val) ? 0 : val;
  let s = String(val).trim();
  if (!s || s === '-') return 0;
  s = s.replace(/^(RP\.?|IDR)\s*/i, '').replace(/\s+/g, '');
  if (!s || s === '-' || s === '0') return 0;
  if (/^-?\d{1,3}(\.\d{3})+(,\d+)?$/.test(s)) {
    s = s.replace(/\./g, '').replace(',', '.');
  } else if (/^-?\d{1,3}(,\d{3})+(\.\d+)?$/.test(s)) {
    s = s.replace(/,/g, '');
  } else if (/^-?\d+,\d+$/.test(s)) {
    s = s.replace(',', '.');
  }
  return parseFloat(s) || 0;
};

// Fungsi pencari/pembuat periode dinamis
const getOrCreatePeriodId = async (year, month) => {
  let period = await repository.findPeriodByYearMonth(year, month);
  if (!period) {
    period = await openNewPeriod(year, month); // Otomatis buka periode jika belum ada!
  }
  return period.id;
};

// Parsing string BPJS ke Boolean
const parseBpjs = (value) => {
  if (typeof value === 'boolean') return value;
  if (typeof value === 'string') return value.toLowerCase().includes('terdaftar');
  return false;
};

const openNewPeriod = async (year, month) => {
  const y = parseInt(year);
  const m = parseInt(month);

  const existingPeriod = await repository.findPeriodByYearMonth(y, m);
  if (existingPeriod) throw new Error(`Periode ${m}/${y} sudah ada!`);

  const periodStart = new Date(Date.UTC(y, m - 1, 1));
  const periodEnd = new Date(Date.UTC(y, m, 0));

  return await repository.createPeriod({ year: y, month: m, periodStart, periodEnd });
};

const getPeriods = async () => await repository.getAllPeriods();

const getAttendanceAggregate = async () => {
  return await repository.getAllAttendance();
};

const getAllSales = async () => {
  return await repository.getAllSales();
};

const getAttendance = async (periodId) => {
  const data = await repository.getAttendanceByPeriod(periodId);
  if (!data) {
    throw new Error("Data absensi belum tersedia untuk periode ini.");
  }
  return data;
};

const getSales = async (periodId) => {
  const data = await repository.getSalesByPeriod(periodId);
  return data; // Kembalikan array kosong jika belum ada sales
};

const generateSnapshot = async (periodId) => {
  const [period, employees] = await Promise.all([
    prisma.reportingPeriod.findUnique({ where: { id: periodId } }),
    repository.getActiveEmployeesForSnapshot()
  ]);
  const cutoffDate = period?.periodEnd ? new Date(period.periodEnd) : new Date();

  const snapshotData = employees.map(emp => {
    let status = 'ACTIVE';
    if (emp.endDate && new Date(emp.endDate) < cutoffDate) status = 'INACTIVE';

    return {
      periodId: periodId,
      employeeId: emp.id,
      divisionId: emp.divisionId,
      departmentId: emp.departmentId,
      positionId: emp.positionId,
      storeId: emp.storeId,
      gender: emp.gender || null,
      employeeLevel: emp.position?.employeeLevel || null,
      employmentType: emp.employmentType,
      ageYears: period
        ? computeCompletedAgeYears(emp.birthDate, period.year, period.month)
        : calculateYears(emp.birthDate),
      tenureYears: period
        ? computeTenureYearsDecimal(emp.joinDate, period.year, period.month)
        : calculateYears(emp.joinDate),
      employmentStatus: status,
      bpjsKetenagakerjaan: parseBpjs(emp.bpjsKetenagakerjaan),
      bpjsKesehatan: parseBpjs(emp.bpjsKesehatan),

      // PERUBAHAN: Integrasi Gaji dari Master Karyawan
      budgetLabourCost: emp.baseSalary || 0, // Mengambil nilai dari tabel Employee
      actualLabourCost: null                 // Dikosongkan untuk diisi via Upload Actual
    };
  });

  const result = await repository.bulkCreateSnapshots(snapshotData);
  return { generated: result.count, totalEmployees: employees.length };
};

// FUNGSI IMPORT ATTENDANCE & LABOUR COST
const importAttendanceAggregate = async (rawData) => {
  let successCount = 0;
  let currentScope = 'HQ'; // Default tabel bagian atas adalah HQ

  for (const row of rawData) {
    // 1. Deteksi jika melewati baris Header Kedua di tengah sheet (Tabel Store)
    const rowValues = Object.values(row).map(v => String(v || '').toUpperCase());
    if (rowValues.some(v => v.includes('JUMLAH KARYWAN STORE') || v.includes('JUMLAH KARYAWAN STORE'))) {
      currentScope = 'STORE';
      continue; // Lewati baris header ini, lanjut ke baris data Store di bawahnya
    }

    if (!row.BULAN || String(row.BULAN).toUpperCase() === 'BULAN') continue;

    const parsedDate = parseMonthYear(row.BULAN);
    if (!parsedDate) continue;

    const periodId = await getOrCreatePeriodId(parsedDate.year, parsedDate.month);

    // 2. Gunakan row.scope jika sudah diset dari parser, atau pakai currentScope hasil deteksi
    const activeScope = row.scope || currentScope;

    // 3. Normalisasi attendanceRate (di Excel nilainya desimal 0.8229 -> bulatkan 2 desimal)
    const rawRate = parseFloat(row.attendanceRate ?? row['%TASE KEHADIRAN'] ?? 0);

    const data = {
      totalEmployees: parseInt(row.totalEmployees ?? row['JUMLAH KARYWAN HEAD OFFICE'] ?? row['JUMLAH KARYWAN STORE'] ?? 0),
      sickCount: parseInt(row.sickCount ?? row['JML KARYAWAN SAKIT'] ?? 0),
      permissionCount: parseInt(row.permissionCount ?? row['JML KARYAWAN IJIN'] ?? 0),
      annualLeaveCount: parseInt(row.annualLeaveCount ?? row['CUTI TAHUNAN'] ?? 0),
      absentCount: parseInt(row.absentCount ?? row['ALPHA'] ?? 0),
      workingDays: parseInt(row.workingDays ?? row['HARI KERJA'] ?? 22) || 22,
      attendanceRate: isNaN(rawRate) ? null : Number(rawRate.toFixed(2))
    };

    // ✅ PERBAIKAN: Kirim 3 parameter (periodId, activeScope, data) sesuai urutan di repository!
    await repository.upsertAttendanceAggregate(periodId, activeScope, data);
    successCount++;
  }

  return { imported: successCount };
};

const importActualLabourCost = async (periodId, rawData) => {
  // rawData expect: [{ nik: "EMP-01", actualAmount: 5500000 }]
  const employees = await repository.getAllEmployeesNik();
  const kamusNik = {};
  employees.forEach(e => {
    if (e.employeeNo) kamusNik[e.employeeNo] = e.id;
    if (e.nik) kamusNik[e.nik] = e.id;
  });

  let successCount = 0;
  const updatePromises = rawData.map(row => {
    const empId = kamusNik[row.nik];
    if (!empId) return null; // Jika NIK tidak ditemukan, skip
    successCount++;
    return repository.updateSnapshotActualCost(periodId, empId, row.actualAmount || 0);
  }).filter(Boolean); // Buang yang null

  await Promise.all(updatePromises);
  return { imported: successCount };
};

const importSales = async (periodId, rawData) => {
  // 1. FASE FORMAT DATA
  // Menerjemahkan kolom Excel klien ('qty' dan 'Value') ke kolom Database ('salesQty' dan 'netSales')
  const formattedData = rawData.map(row => ({
    periodId: periodId,
    storeId: parseInt(row.storeId), // Pastikan jadi angka
    salesQty: parseFloat(row.qty || 0),
    netSales: parseFloat(row.Value || 0)
  })).filter(row => !isNaN(row.storeId)); // Buang baris kosong yang storeId-nya tidak valid
  // 2. FASE PROCESS BULK (Panggil Repository)
  const result = await repository.bulkCreateSales(formattedData);
  
  return { imported: result.count };
};

// DASHBOARD AGGREGATION LAYER
const getDashboardSummary = async (periodId) => {
  // 1. Ambil Data Dasar
  const period = await prisma.reportingPeriod.findUnique({ where: { id: periodId } });
  if (!period) throw new Error("Periode tidak ditemukan");

  // 2. Ambil Snapshots (Pastikan include relasi organisasi pada snapshot!)
  const snapshots = await prisma.employeeMonthlySnapshot.findMany({
    where: { periodId },
    include: {
      division: true,
      department: true,
      position: true,
      employee: {
        include: {
          division: true,
          department: true,
          unit: true
        }
      }
    }
  });

  const attendance = await repository.getAttendanceByPeriod(periodId);
  const sales = await repository.getSalesByPeriod(periodId);

  // --- 3. PROSES DEMOGRAFI & GROUPING ---
  let totalAge = 0;
  let validAgeCount = 0;

  const distribution = {
    byDivision: {},
    byDepartment: {},
    byGender: {},
    byEmploymentType: {}
  };

  // --- TAMBAHAN: PENAMPUNG AGREGASI BIAYA ---
  const costDistribution = {
    byDivision: {},
    byDepartment: {},
    byEmploymentType: {}
  };

  let totalBudget = 0;
  let totalActual = 0;

  const STANDAR_HARI_KERJA = attendance ? parseFloat(attendance.workingDays || 22) : 22;

  snapshots.forEach(snap => {
    const emp = snap.employee;
    if (!emp) return;

    // --- KALKULASI FINANSIAL & ABSENSI ---
    const budget = snap.budgetLabourCost !== null && snap.budgetLabourCost !== undefined
      ? parseFloat(snap.budgetLabourCost)
      : 0;

    // Hitung Actual Cost (Opsi 1: Otomatis potong absen jika actualLabourCost kosong/nol)
    let actual = snap.actualLabourCost !== null && snap.actualLabourCost !== undefined
      ? parseFloat(snap.actualLabourCost)
      : 0;
    if (actual === 0) {
      actual = budget;
    }

    totalBudget += budget;
    totalActual += actual;

    // A. Histori Umur (usia ulang tahun penuh per akhir bulan periode)
    const completedAge = emp.birthDate
      ? computeCompletedAgeYears(emp.birthDate, period.year, period.month)
      : null;
    const ageAtPeriod = completedAge ?? (snap.ageYears !== null && snap.ageYears !== undefined ? Math.floor(Number(snap.ageYears)) : null);
    if (ageAtPeriod !== null && ageAtPeriod > 0) {
      totalAge += ageAtPeriod;
      validAgeCount++;
    }

    // Variabel Penamaan Kategori (baca langsung dari Snapshot periode tersebut)
    const divName = snap.division?.name || 'Uncategorized';
    const deptName = snap.department?.name || 'Uncategorized';
    const gender = snap.gender || emp.gender || 'Unknown';
    const status = snap.employmentType || 'Unknown';

    // B. Grouping Demografi (Hitungan Kepala)
    distribution.byDivision[divName] = (distribution.byDivision[divName] || 0) + 1;
    distribution.byDepartment[deptName] = (distribution.byDepartment[deptName] || 0) + 1;
    distribution.byGender[gender] = (distribution.byGender[gender] || 0) + 1;
    distribution.byEmploymentType[status] = (distribution.byEmploymentType[status] || 0) + 1;

    // C. Grouping Biaya (Untuk Tab Labour Cost)
    // 1. Biaya per Divisi
    if (!costDistribution.byDivision[divName]) costDistribution.byDivision[divName] = { headcount: 0, budgetCost: 0, actualCost: 0 };
    costDistribution.byDivision[divName].headcount += 1;
    costDistribution.byDivision[divName].budgetCost += budget;
    costDistribution.byDivision[divName].actualCost += actual;

    // 2. Biaya per Departemen
    if (!costDistribution.byDepartment[deptName]) costDistribution.byDepartment[deptName] = { headcount: 0, budgetCost: 0, actualCost: 0, parentDivision: divName };
    costDistribution.byDepartment[deptName].headcount += 1;
    costDistribution.byDepartment[deptName].budgetCost += budget;
    costDistribution.byDepartment[deptName].actualCost += actual;

    // 3. Biaya per Tipe Kontrak (Musiman vs Tetap)
    if (!costDistribution.byEmploymentType[status]) costDistribution.byEmploymentType[status] = { headcount: 0, budgetCost: 0, actualCost: 0 };
    costDistribution.byEmploymentType[status].headcount += 1;
    costDistribution.byEmploymentType[status].budgetCost += budget;
    costDistribution.byEmploymentType[status].actualCost += actual;
  });

  const avgAge = validAgeCount ? (totalAge / validAgeCount).toFixed(1) : 0;
  const totalSales = sales.reduce((sum, s) => sum + parseFloat(s.netSales || 0), 0);

  // --- HELPER FORMATTING BIAYA ---
  const formatCostAgg = (aggObj) => {
    return Object.keys(aggObj).map(key => {
      const item = aggObj[key];
      const variansAmount = item.actualCost - item.budgetCost;
      const variansPercentage = item.budgetCost > 0 ? (variansAmount / item.budgetCost) * 100 : 0;
      
      // Hitung Kontribusi Revenue Asumsi (Proporsional berdasarkan headcount jika tidak ada data real per divisi)
      const assumedRevenue = totalSales > 0 ? (item.headcount / snapshots.length) * totalSales : 0;
      const rasioThdRevenue = assumedRevenue > 0 ? ((item.actualCost / assumedRevenue) * 100).toFixed(2) + '%' : '0%';

      return {
        name: key,
        parentDivision: item.parentDivision || null,
        headcount: item.headcount,
        budgetCost: item.budgetCost,
        actualCost: item.actualCost,
        revenueContribution: assumedRevenue,
        labourCostRatio: rasioThdRevenue,
        variansAmount: variansAmount,
        variansPercentage: variansPercentage.toFixed(2) + '%',
        statusAnggaran: variansAmount > 0 ? 'Melebihi Anggaran' : 'Sesuai Anggaran'
      };
    });
  };

  // --- 4. SUSUN JSON FINAL UNTUK DASHBOARD ---
  return {
    period: {
      id: period.id,
      year: period.year,
      month: period.month
    },
    demographics: {
      totalHeadcount: snapshots.length,
      avgAgeAtPeriod: parseFloat(avgAge),
      distribution
    },
    attendance: attendance || null,
    productivity: {
      totalBudgetCost: totalBudget,
      totalActualCost: totalActual, // Sekarang menggunakan Actual!
      totalSales: totalSales,
      labourCostRatio: totalSales > 0 ? ((totalActual / totalSales) * 100).toFixed(2) + '%' : '0%', // Diperbaiki: Pakai Actual
      revenuePerFte: snapshots.length > 0 ? (totalSales / snapshots.length).toFixed(2) : 0,
      
      // --- DATA BARU UNTUK UI LABOUR COST ---
      costByDivision: formatCostAgg(costDistribution.byDivision),
      costByDepartment: formatCostAgg(costDistribution.byDepartment).sort((a, b) => b.actualCost - a.actualCost), // Langsung di-ranking
      costByEmploymentType: formatCostAgg(costDistribution.byEmploymentType)
    },
    retention: {
      totalResigned: 0, 
      turnoverRate: "0%"
    }
  };
};

const getStorePerformanceDashboard = async (periodId) => {
  const salesData = await repository.getSalesByPeriod(periodId);
  const allEmployees = await repository.getActiveEmployeesForSnapshot();
  const employees = allEmployees.filter(emp => emp.storeId !== null);

  const today = new Date();
  let totalNetSales = 0;
  let totalTargetSales = 0;

  // Helper penentu Region & StoreType otomatis jika di tabel Store masih null
  const inferRegion = (storeName, dbRegion) => {
    if (dbRegion && ['BARAT', 'TIMUR'].includes(dbRegion.toUpperCase())) return dbRegion.toUpperCase();
    const name = String(storeName || '').toUpperCase();
    const timurKeywords = ['SEMARANG', 'SMG', 'SOLO', 'SIDOARJO', 'JOMBANG', 'TUBAN', 'SALATIGA', 'CENDRAWASIH', 'MKS', 'MAKASSAR'];
    return timurKeywords.some(k => name.includes(k)) ? 'TIMUR' : 'BARAT';
  };

  const inferStoreType = (storeName, dbType) => {
    if (dbType) return dbType.toUpperCase();
    const name = String(storeName || '').toUpperCase();
    if (name.startsWith('FS ')) return 'FAMILY STORE';
    if (name.startsWith('SHOWROOM')) return 'SHOWROOM';
    return 'COUNTER';
  };

  const regionalData = {
    BARAT: { storeCount: 0, headcount: 0, totalAge: 0, validAgeCount: 0, totalTenure: 0, validTenureCount: 0, sales: 0, target: 0 },
    TIMUR: { storeCount: 0, headcount: 0, totalAge: 0, validAgeCount: 0, totalTenure: 0, validTenureCount: 0, sales: 0, target: 0 }
  };

  let managerTenureSum = 0; let managerCount = 0;
  let frontlineTenureSum = 0; let frontlineCount = 0;
  const leaderboard = [];
  const storeEmployeeMap = {};

  const calculateYears = (dateStr) => {
    if (!dateStr) return null;
    const years = (today - new Date(dateStr)) / (1000 * 60 * 60 * 24 * 365.25);
    return years > 0 ? years : null;
  };

  // 3. Mapping Karyawan Toko & Demografi
  employees.forEach(emp => {
    const storeName = emp.store?.storeName || '';
    const region = inferRegion(storeName, emp.store?.region);
    const age = calculateYears(emp.birthDate);
    const tenure = calculateYears(emp.joinDate);
    const posName = (emp.position?.name || emp.position?.employeeLevel || 'UNKNOWN').toUpperCase();
    const storeId = emp.storeId;
    const realSalary = parseFloat(emp.baseSalary || 0);

    if (!storeEmployeeMap[storeId]) {
      storeEmployeeMap[storeId] = { managers: 0, staffs: 0, managerTenure: 0, totalSalary: 0 };
    }

    storeEmployeeMap[storeId].totalSalary += (realSalary > 0 ? realSalary : 5000000);

    if (posName.includes('MANAGER') || posName.includes('LEADER')) {
      storeEmployeeMap[storeId].managers++;
      if (tenure !== null) {
        storeEmployeeMap[storeId].managerTenure = Math.max(storeEmployeeMap[storeId].managerTenure, tenure);
        managerCount++;
        managerTenureSum += tenure;
      }
    } else {
      storeEmployeeMap[storeId].staffs++;
      if (tenure !== null) {
        frontlineCount++;
        frontlineTenureSum += tenure;
      }
    }

    if (regionalData[region]) {
      regionalData[region].headcount++;
      if (age !== null) {
        regionalData[region].totalAge += age;
        regionalData[region].validAgeCount++;
      }
      if (tenure !== null) {
        regionalData[region].totalTenure += tenure;
        regionalData[region].validTenureCount++;
      }
    }
  });

  // 4. Mapping Penjualan & Leaderboard (Dengan Dummy Target sesuai arahan PM)
  salesData.forEach((sale, idx) => {
    const storeName = sale.store?.storeName || '';
    const cleanName = storeName.toUpperCase().trim();

    // Blokir baris rekap "TOTAL" dan data dummy testing "STORE SUDIRMAN"
    if (cleanName === 'TOTAL' || cleanName === 'STORE SUDIRMAN') return;

    const region = inferRegion(storeName, sale.store?.region);
    const storeType = inferStoreType(storeName, sale.store?.storeType);
    const actual = parseFloat(sale.netSales || 0);

    // Jika targetSales di DB masih null/0, buat dummy target proporsional (antara 88% s/d 112% dari actual)
    // supaya persentase achievement di Leaderboard & Regional hidup dan bervariasi!
    // masih bersifat di sistem dikarenakan belum dapat target sales aseli dari excel
    let target = parseFloat(sale.targetSales || 0);
    if (!target && actual > 0) {
      const multipliers = [0.90, 0.95, 1.02, 0.88, 1.05, 0.92, 1.08, 0.97, 1.12, 0.94];
      const factor = multipliers[(sale.storeId || idx) % multipliers.length];
      target = Math.round(actual * factor);
    }

    totalNetSales += actual;
    totalTargetSales += target;

    if (regionalData[region]) {
      regionalData[region].storeCount++;
      regionalData[region].sales += actual;
      regionalData[region].target += target;
    }

    const storeEmpStats = storeEmployeeMap[sale.storeId] || { managers: 0, staffs: 0, managerTenure: 0, totalSalary: 0 };
    const totalStaff = storeEmpStats.managers + storeEmpStats.staffs;
    const achPercent = target > 0 ? (actual / target) * 100 : 0;

    // Tambahan sesuai gambar metrik: Komposisi Labour Cost per Store vs Sales
    const storeLabourRatio = actual > 0 ? ((storeEmpStats.totalSalary / actual) * 100).toFixed(2) + '%' : '0%';

    leaderboard.push({
      storeName: storeName,
      region: region,
      storeType: storeType,
      headcount: totalStaff,
      spgRatio: `1 : ${storeEmpStats.managers > 0 ? (storeEmpStats.staffs / storeEmpStats.managers).toFixed(1) : storeEmpStats.staffs}`,
      leaderTenure: storeEmpStats.managerTenure.toFixed(1),
      netSales: actual,
      targetSales: target,
      achievement: achPercent.toFixed(1) + '%',
      labourCost: storeEmpStats.totalSalary,
      labourCostRatio: storeLabourRatio,
      revenuePerFte: totalStaff > 0 ? Math.round(actual / totalStaff) : 0
    });
  });

  // 5. Return JSON
  const formatRegion = (data) => ({
    storeCount: data.storeCount,
    headcount: data.headcount,
    avgAge: data.validAgeCount > 0 ? (data.totalAge / data.validAgeCount).toFixed(1) : '0.0',
    avgTenure: data.validTenureCount > 0 ? (data.totalTenure / data.validTenureCount).toFixed(1) : '0.0',
    achievement: data.target > 0 ? ((data.sales / data.target) * 100).toFixed(1) + '%' : '0%',
    revenuePerFte: data.headcount > 0 ? Math.round(data.sales / data.headcount) : 0
  });

  const mgrAvg = managerCount > 0 ? (managerTenureSum / managerCount) : 0;
  const frontAvg = frontlineCount > 0 ? (frontlineTenureSum / frontlineCount) : 0;

  return {
    success: true,
    data: {
      overview: {
        totalSales: totalNetSales,
        targetAchievement: totalTargetSales > 0 ? ((totalNetSales / totalTargetSales) * 100).toFixed(1) + '%' : '0%',
        retailAssociates: employees.length,
        revenuePerFte: employees.length > 0 ? Math.round(totalNetSales / employees.length) : 0
      },
      regionalComparison: {
        BARAT: formatRegion(regionalData.BARAT),
        TIMUR: formatRegion(regionalData.TIMUR)
      },
      tenureGap: {
        seniorManagerAvg: mgrAvg.toFixed(1),
        frontlineAvg: frontAvg.toFixed(1),
        gapYears: Math.max(0, mgrAvg - frontAvg).toFixed(1)
      },
      storeLeaderboard: leaderboard.sort((a, b) => parseFloat(b.achievement) - parseFloat(a.achievement))
    }
  };
};

// Universal Import 
const importAttendanceUniversal = async (raw2DArray) => {
  let successCount = 0;
  let currentScope = 'HQ';
  let currentHeaders = [];

  // 1. Looping setiap baris dari atas ke bawah
  for (let i = 0; i < raw2DArray.length; i++) {
    const row = raw2DArray[i] || [];

    // Gabungkan teks dalam baris untuk mempermudah deteksi
    const rowString = row.join(' ').toUpperCase();

    // 2. Deteksi Baris Header & Transisi Scope (HQ di tabel atas -> STORE di tabel bawah)
    if (rowString.includes('BULAN') && (rowString.includes('SAKIT') || rowString.includes('ALPHA') || rowString.includes('HARI KERJA'))) {
      currentHeaders = row.map(h =>
        typeof h === 'string' ? h.toUpperCase().replace(/\s+/g, ' ').trim() : h
      );

      if (rowString.includes('HEAD OFFICE') || rowString.includes('HO')) {
        currentScope = 'HQ';
      } else if (rowString.includes('STORE') || rowString.includes('TOKO')) {
        currentScope = 'STORE';
      }
      continue; // Skip baris header ini, lanjut ke baris datanya
    }

    // 3. Baca Baris Data (Hanya berjalan jika header sudah didapatkan)
    if (currentHeaders.length === 0) continue;

    const rowData = {};
    currentHeaders.forEach((header, index) => {
      if (header) rowData[header] = row[index];
    });

    // Skip baris kosong, baris TOTAL/RATA-RATA, atau baris pemisah antar tabel
    const rawBulan = String(rowData['BULAN'] || '').trim();
    if (!rawBulan || rawBulan.toUpperCase().includes('TOTAL') || rawBulan.toUpperCase().includes('RATA')) {
      continue;
    }

    // 4. Parsing Periode Bulan & Tahun (Belum insert ke DB!)
    const parsedDate = parseMonthYear(rowData['BULAN']);
    if (!parsedDate) continue;

    // 5. Ambil Data Dinamis (Aman terhadap variasi typo header Excel seperti KARYWAN vs KARYAWAN, IJIN vs IZIN)
    const totalEmpKey = Object.keys(rowData).find(key =>
      key.includes('KARY') && (key.includes('HEAD OFFICE') || key.includes('STORE') || key.includes('HO') || key.includes('JUMLAH'))
    );

    const rawRate = parseFloat(
      String(rowData['%TASE KEHADIRAN'] ?? rowData['% KEHADIRAN'] ?? 0).replace(',', '.')
    );

    const data = {
      totalEmployees: parseInt(rowData[totalEmpKey] || rowData['JUMLAH KARYWAN'] || rowData['JUMLAH KARYAWAN'] || 0, 10) || 0,
      sickCount: parseInt(rowData['JML KARYAWAN SAKIT'] || 0, 10) || 0,
      permissionCount: parseInt(rowData['JML KARYAWAN IJIN'] || rowData['JML KARYAWAN IZIN'] || 0, 10) || 0,
      annualLeaveCount: parseInt(rowData['CUTI TAHUNAN'] || 0, 10) || 0,
      absentCount: parseInt(rowData['ALPHA'] || rowData['ALPA'] || 0, 10) || 0,
      workingDays: parseInt(rowData['HARI KERJA'] || 22, 10) || 22,
      attendanceRate: isNaN(rawRate) ? 0 : Number(rawRate.toFixed(4))
    };

    // Jangan proses dan JANGAN buat ReportingPeriod jika bulan ini di Excel masih kosong
    const hasActivity = (
      data.sickCount > 0 ||
      data.permissionCount > 0 ||
      data.annualLeaveCount > 0 ||
      data.absentCount > 0 ||
      data.attendanceRate > 0
    );
    if (data.totalEmployees === 0 || !hasActivity) continue;

    // Buat/Ambil periodId HANYA untuk bulan yang datanya benar-benar sudah terisi!
    const periodId = await getOrCreatePeriodId(parsedDate.year, parsedDate.month);

    // Upsert ke Database (Jika bulan lama -> UPDATE, jika bulan baru -> CREATE)
    await repository.upsertAttendanceAggregate(periodId, currentScope, data);
    successCount++;
  }

  return { imported: successCount };
};

const importSalesUniversal = async (filePathOrWorkbook) => {
  const workbook = readWorkbookSafe(filePathOrWorkbook);
  
  // Cari sheet sales
  let targetSheets = workbook.SheetNames.filter(name => {
    const lower = name.toLowerCase();
    return lower.includes('sales') || lower.includes('omset') || lower.includes('target');
  });

  if (targetSheets.length === 0) {
    targetSheets = workbook.SheetNames.filter(name => {
      const lower = name.toLowerCase();
      return !lower.includes('demografi') && !lower.includes('turnover') && !lower.includes('kehadiran') &&
             !lower.includes('fraud') && !lower.includes('sp') && !lower.includes('kasus') &&
             !lower.includes('phase') && !lower.includes('critical') && !lower.includes('visual') && !lower.includes('wlkp');
    });
  }

  if (targetSheets.length === 0) {
    targetSheets = [workbook.SheetNames[0]];
  }

  let totalFormattedData = [];

  for (const sheetName of targetSheets) {
    const raw2DArray = sheetToMatrix(workbook.Sheets[sheetName]);
    let header1Index = -1;
    for (let i = 0; i < raw2DArray.length; i++) {
      if ((raw2DArray[i] || []).some(cell => typeof cell === 'string' && cell.replace(/\s+/g, '').toUpperCase().includes('NAMATOKO'))) {
        header1Index = i;
        break;
      }
    }

    if (header1Index === -1) continue;

    const headerMonths = raw2DArray[header1Index];
    const dataRows = raw2DArray.slice(header1Index + 2);
    const normH = (h) => typeof h === 'string' ? h.replace(/\s+/g, '').toUpperCase() : '';
    const storeNameIndex = headerMonths.findIndex(h => normH(h).includes('NAMATOKO'));
    const regIndex = headerMonths.findIndex(h => normH(h) === 'REG' || normH(h).includes('REGIONAL'));
    const storeTypeIndex = headerMonths.findIndex(h => normH(h).includes('JENISTOKO') || normH(h).includes('KATEGORITOKO') || normH(h) === 'KATAGORI');

    for (const row of dataRows) {
      const storeName = row[storeNameIndex];
      if (!storeName || String(storeName).trim() === '' || String(storeName).trim().toUpperCase() === 'TOTAL') continue;

      const storeRegion = regIndex !== -1 ? row[regIndex] : null;
      const storeType = storeTypeIndex !== -1 ? row[storeTypeIndex] : null;
      const storeId = await repository.getOrCreateStore(storeName, storeRegion, storeType);

      const monthSalesMap = new Map();

      for (let colIndex = 0; colIndex < headerMonths.length; colIndex++) {
        const headerText = headerMonths[colIndex];
        if (typeof headerText !== 'string') continue;
        const upper = headerText.toUpperCase();
        if (upper.includes('TOTAL') || upper.includes('BY KEU')) continue;
        const isActual = upper.includes('ACTUAL');
        const isTarget = upper.includes('TARGET');
        if (!isActual && !isTarget) continue;

        const parsed = parseMonthYear(headerText);
        if (!parsed) continue;

        const key = `${parsed.year}-${parsed.month}`;
        const entry = monthSalesMap.get(key) || { year: parsed.year, month: parsed.month, salesQty: 0, netSales: 0, targetSales: 0 };

        if (isTarget) {
          entry.targetSales = parseSalesNum(row[colIndex + 1]);
        } else if (isActual) {
          entry.salesQty = parseSalesNum(row[colIndex]);
          entry.netSales = parseSalesNum(row[colIndex + 1]);
        }
        monthSalesMap.set(key, entry);
      }

      for (const entry of monthSalesMap.values()) {
        if (entry.salesQty > 0 || entry.netSales > 0) {
          const periodId = await getOrCreatePeriodId(entry.year, entry.month);
          totalFormattedData.push({
            periodId,
            storeId,
            salesQty: entry.salesQty,
            netSales: entry.netSales,
            ...(entry.targetSales > 0 ? { targetSales: entry.targetSales } : {})
          });
        }
      }
    }
  }

  if (totalFormattedData.length === 0) {
    throw new Error("Format salah atau tidak ada data: Kolom 'NAMA TOKO' dan 'Actual [Bulan Tahun]' tidak ditemukan.");
  }

  await repository.bulkCreateSales(totalFormattedData);
  return { imported: totalFormattedData.length };
};

module.exports = { 
  openNewPeriod, getPeriods, generateSnapshot, getStorePerformanceDashboard,
  importAttendanceAggregate, importActualLabourCost, importSales, getDashboardSummary,
  importAttendanceUniversal, importSalesUniversal, getAttendance, getSales, getAttendanceAggregate, getAllSales
};
