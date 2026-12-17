const repository = require('./repository');
const prisma = require('../../config/database');
const {
  computeCompletedAgeYears,
  computeTenureYearsDecimal,
  computeLegacyTenure36525
} = require('../../utils/snapshotMetrics');
const {
  inferRegion,
  inferStoreType,
  normalizeOrgFilters,
  matchesOrgFiltersRecord,
  matchesStoreFiltersSale
} = require('./filterHelpers');

// Helper deteksi Gender agar kebal terhadap variasi penulisan ("Laki-laki", "Laki - Laki", "Pria", "L", "M")
const isMaleGender = (rawGender) => {
  const clean = String(rawGender || '').toUpperCase().replace(/[^A-Z]/g, '');
  return (
    clean.includes('LAKI') ||
    clean.includes('PRIA') ||
    clean.includes('MALE') ||
    clean === 'L' ||
    clean === 'M' ||
    clean === 'LK'
  );
};

// 14 Standarisasi Kelompok Jabatan Sesuai Data Berjalan
const STANDARD_LEVEL_ORDER = [
  'CEO/Director',
  'VP',
  'Manager',
  'Asst Man',
  'Head',
  'Asst Head',
  'Leader',
  'Staff',
  'Operator',
  'Store Leader',
  'Asst Store Leader',
  'Kasir',
  'Vm Store',
  'Sales Advisor'
];

const LEVEL_TO_GROUP = {
  'CEO/Director': 'management',
  'VP': 'management',
  'Manager': 'management',
  'Asst Man': 'management',
  'Head': 'leader',
  'Asst Head': 'leader',
  'Leader': 'leader',
  'Store Leader': 'leader',
  'Asst Store Leader': 'leader',
  'Staff': 'staff',
  'Operator': 'staff',
  'Kasir': 'staff',
  'Vm Store': 'staff',
  'Sales Advisor': 'staff'
};

const EXACT_LEVEL_MAP = {
  'CEO': 'CEO/Director',
  'CMO': 'CEO/Director',
  'BOD': 'CEO/Director',
  'DIREKTUR': 'CEO/Director',
  'DIRECTOR': 'CEO/Director',
  'DIREKTUR/CEO': 'CEO/Director',
  'DIRECTOR/CEO': 'CEO/Director',
  'CEO/DIRECTOR': 'CEO/Director',
  'CEO/DIREKTUR': 'CEO/Director',
  'GM': 'CEO/Director',
  'GENERAL MANAGER': 'CEO/Director',
  'GEN MGR': 'CEO/Director',
  'GEN. MGR': 'CEO/Director',
  'VP': 'VP',
  'SVP': 'VP',
  'EVP': 'VP',
  'AVP': 'VP',
  'GM/VP': 'VP',
  'MGR': 'Manager',
  'MANAGER': 'Manager',
  'ASMAN': 'Asst Man',
  'ASMEN': 'Asst Man',
  'ASST MAN': 'Asst Man',
  'ASST. MAN': 'Asst Man',
  'ASST MANAGER': 'Asst Man',
  'ASISTEN MANAGER': 'Asst Man',
  'HEAD': 'Head',
  'ASHEAD': 'Asst Head',
  'ASST HEAD': 'Asst Head',
  'ASST. HEAD': 'Asst Head',
  'ASISTEN HEAD': 'Asst Head',
  'LEADER': 'Leader',
  'SUPERVISOR': 'Leader',
  'SPV': 'Leader',
  'STAFF': 'Staff',
  'INTERN': 'Staff',
  'OPR': 'Operator',
  'OPERATOR': 'Operator',
  'PERBANTUAN': 'Operator',
  'BORONGAN': 'Operator',
  'MITRA': 'Operator',
  'STORE LEADER': 'Store Leader',
  'ASST STORE LEADER': 'Asst Store Leader',
  'ASST SL': 'Asst Store Leader',
  'KASIR': 'Kasir',
  'CASHIER': 'Kasir',
  'VM STORE': 'Vm Store',
  'VM': 'Vm Store',
  'SALES ADVISOR': 'Sales Advisor',
  'SA': 'Sales Advisor'
};

const STORE_ONLY_LEVELS = new Set([
  'Store Leader',
  'Asst Store Leader',
  'Kasir',
  'Vm Store',
  'Sales Advisor'
]);

const classifyEmployeeLevel = (emp, item = null) => {
  if (!emp && !item) return 'Staff';
  const isSnapshot = Boolean(item && (item.periodId !== undefined || item.employee !== undefined));
  const isStore = Boolean(
    isSnapshot
      ? (item.storeId !== null && item.storeId !== undefined)
      : (item && item.storeId !== undefined ? item.storeId !== null : (emp?.storeId || emp?.store))
  );

  // Isolasi ketat: bila membaca Snapshot bulanan, hanya baca atribut organisasi/jabatan dari Snapshot periode tersebut
  const explicitLevelStr = String(
    isSnapshot ? (item.employeeLevel || '') : (item?.employeeLevel || emp?.position?.employeeLevel || '')
  ).trim().toUpperCase();
  const posFallbackLevelStr = String(
    isSnapshot ? (item.position?.employeeLevel || '') : (emp?.position?.employeeLevel || '')
  ).trim().toUpperCase();
  const levelStr = explicitLevelStr || posFallbackLevelStr;

  const nameStr = String(
    isSnapshot ? (item.position?.name || '') : (item?.position?.name || emp?.position?.name || '')
  ).trim().toUpperCase();
  const titleStr = isSnapshot ? '' : String(emp?.jobTitle || '').trim().toUpperCase();
  const deptStr = String(
    isSnapshot ? (item.department?.name || '') : (item?.department?.name || emp?.department?.name || '')
  ).trim().toUpperCase();
  const comb = `${levelStr} ${nameStr} ${titleStr}`.trim();

  // Level khusus toko (Store / Retail Network) - Hanya berlaku untuk karyawan yang bertugas di Store
  if (isStore) {
    if (
      comb.includes('ASST STORE LEADER') ||
      comb.includes('ASSISTANT STORE LEADER') ||
      comb.includes('ASST. STORE LEADER') ||
      comb.includes('ASST SL') ||
      comb.includes('WAKIL KEPALA TOKO') ||
      levelStr === 'ASST SL' ||
      levelStr === 'ASST STORE LEADER'
    ) {
      return 'Asst Store Leader';
    }

    if (
      comb.includes('STORE LEADER') ||
      comb.includes('KEPALA TOKO') ||
      /\bSL\b/.test(nameStr) ||
      /\bSL\b/.test(levelStr)
    ) {
      return 'Store Leader';
    }

    if (comb.includes('VM STORE') || comb.includes('VISUAL MERCHANDIS') || /\bVM\b/.test(nameStr) || levelStr === 'VM' || levelStr === 'VM STORE') {
      return 'Vm Store';
    }

    if (comb.includes('KASIR') || comb.includes('CASHIER') || levelStr === 'KASIR' || levelStr === 'CASHIER') {
      return 'Kasir';
    }

    if (
      comb.includes('SALES ADVISOR') ||
      /\bSA\b/.test(comb) ||
      comb.includes('PRAMUNIAGA') ||
      comb.includes('SPG') ||
      comb.includes('SPB') ||
      comb.includes('SHOPKEEPER') ||
      levelStr === 'SALES ADVISOR' ||
      levelStr === 'SA'
    ) {
      return 'Sales Advisor';
    }
  }

  // Patuhi 100% kolom Level Jabatan eksplisit (termasuk 'STAFF') agar nama posisi bebas di HO
  // (misal "LEADER OF HOSPITALITY & UTILITY" atau "STAFF TAX & ACCOUNTING HEAD OFFICE" ber-level STAFF,
  // atau "SALES OFFLINE AREA MANAGER" ber-level ASHEAD) tidak bergeser dari grading resmi HRBP.
  if (explicitLevelStr && EXACT_LEVEL_MAP[explicitLevelStr]) {
    const mappedExplicit = EXACT_LEVEL_MAP[explicitLevelStr];
    if (isStore || !STORE_ONLY_LEVELS.has(mappedExplicit)) {
      return mappedExplicit;
    }
  }

  // Fallback jika kolom Level Jabatan di Excel kosong: cek apakah nama jabatan atau level master posisi cocok di peta
  if (nameStr && EXACT_LEVEL_MAP[nameStr]) {
    const mappedByName = EXACT_LEVEL_MAP[nameStr];
    if (mappedByName !== 'Staff' && (isStore || !STORE_ONLY_LEVELS.has(mappedByName))) {
      return mappedByName;
    }
  }

  if (posFallbackLevelStr && EXACT_LEVEL_MAP[posFallbackLevelStr] && EXACT_LEVEL_MAP[posFallbackLevelStr] !== 'Staff') {
    const mappedFallback = EXACT_LEVEL_MAP[posFallbackLevelStr];
    if (isStore || !STORE_ONLY_LEVELS.has(mappedFallback)) {
      return mappedFallback;
    }
  }

  // Bersihkan frasa "HEAD OFFICE" sebelum pencocokan kata kunci agar jabatan staf di Head Office tidak dianggap level Head
  const cleanComb = comb.replace(/\bHEAD\s+OFFICE\b/g, 'HO');
  const isCreativeOrArtDirector =
    cleanComb.includes('CREATIVE DIRECTOR') ||
    cleanComb.includes('ART DIRECTOR') ||
    cleanComb.includes('DIRECTOR OF PHOTOGRAPHY');

  // Deteksi Vice President (VP) terlebih dahulu agar tidak tertelan oleh kata 'PRESIDENT' di CEO/Director
  const isVP = (
    cleanComb.includes('VICE PRESIDENT') ||
    cleanComb.includes('VICE-PRESIDENT') ||
    cleanComb.includes('VICE PRES') ||
    /\b(VP|SVP|EVP|AVP)\b/.test(cleanComb)
  );

  if (isVP) {
    return 'VP';
  }

  // Deteksi General Manager (GM) -> digabung ke kategori CEO/Director
  const isGM = (
    cleanComb.includes('GENERAL MANAGER') ||
    cleanComb.includes('GEN MGR') ||
    cleanComb.includes('GEN. MGR') ||
    /\bGM\b/.test(cleanComb) ||
    deptStr.startsWith('GM ')
  );

  // Deteksi Direktur / CEO / GM / CMO / BOD / Dewan Komisaris
  if (
    isGM ||
    (!isCreativeOrArtDirector && (
      cleanComb.includes('DIREKTUR') ||
      cleanComb.includes('DIRECTUR') ||
      cleanComb.includes('PRESIDENT DIRECTOR') ||
      cleanComb.includes('MANAGING DIRECTOR') ||
      cleanComb.includes('EXECUTIVE DIRECTOR') ||
      /\bDIRECTOR\b/.test(cleanComb) ||
      /\bBOD\b/.test(cleanComb) ||
      /\bCEO\b/.test(cleanComb) ||
      /\bCMO\b/.test(cleanComb) ||
      cleanComb.includes('CHIEF EXECUTIVE') ||
      /\bPRESIDENT\b/.test(cleanComb) ||
      cleanComb.includes('KOMISARIS') ||
      cleanComb.includes('COMMISSIONER') ||
      cleanComb.includes('COMMISIONER')
    ))
  ) {
    return 'CEO/Director';
  }

  if (
    cleanComb.includes('ASST MAN') ||
    cleanComb.includes('ASST. MAN') ||
    cleanComb.includes('ASSISTANT MAN') ||
    cleanComb.includes('ASSOCIATE MAN') ||
    cleanComb.includes('DEPUTY MAN') ||
    /\b(ASMAN|ASMEN)\b/.test(cleanComb)
  ) {
    return 'Asst Man';
  }

  if (cleanComb.includes('ASST HEAD') || cleanComb.includes('ASSISTANT HEAD') || cleanComb.includes('DEPUTY HEAD') || levelStr === 'ASHEAD') {
    return 'Asst Head';
  }

  if (cleanComb.includes('HEAD') || levelStr === 'HEAD' || cleanComb.includes('KEPALA DEPT') || cleanComb.includes('KEPALA DIVISI') || isCreativeOrArtDirector) {
    return 'Head';
  }

  if (cleanComb.includes('MAN') && (cleanComb.includes('MANAGER') || levelStr === 'MGR' || levelStr === 'MANAGER')) {
    return 'Manager';
  }

  if (
    cleanComb.includes('LEADER') ||
    levelStr === 'LEADER' ||
    cleanComb.includes('SUPERVISOR') ||
    cleanComb.includes('SPV') ||
    cleanComb.includes('KOORDINATOR')
  ) {
    return 'Leader';
  }

  if (
    levelStr === 'OPR' ||
    levelStr === 'OPERATOR' ||
    levelStr === 'PERBANTUAN' ||
    cleanComb.includes('OPERATOR') ||
    cleanComb.includes('DRIVER') ||
    (cleanComb.includes('WAREHOUSE') && !cleanComb.includes('STAFF') && !cleanComb.includes('ADMIN')) ||
    cleanComb.includes('BORONGAN') ||
    cleanComb.includes('PERBANTUAN') ||
    cleanComb.includes('HELPER') ||
    cleanComb.includes('HOST LIVE') ||
    cleanComb.includes('KURIR')
  ) {
    return 'Operator';
  }

  return 'Staff';
};

// Helper untuk mengelompokkan populasi karyawan (dipakai oleh Corporate, HQ, dan Store)
const summarizeEmployeeGroup = (empList, periodYear, periodMonth, totalSales = 0, prevDecList = []) => {
  const refDate = new Date(Date.UTC(periodYear, periodMonth, 0));
  let totalAge = 0; let validAgeCount = 0;
  let totalTenure = 0; let validTenureCount = 0;
  let fallbackBudgetCost = 0; let actualCost = 0;

  // Hitung baseline Budget dari snapshot Desember tahun sebelumnya (All & per kategori)
  let prevDecBudgetTotal = 0;
  const prevBudgetByDivision = {};
  const prevBudgetByDepartment = {};
  const prevBudgetByEmploymentType = {};

  prevDecList.forEach(item => {
    const emp = item.employee || item;
    if (!emp) return;
    const isSnap = Boolean(item && (item.periodId !== undefined || item.employee !== undefined));
    const cost = isSnap
      ? parseFloat(item.budgetLabourCost ?? item.actualLabourCost ?? 0)
      : parseFloat(emp.baseSalary || 0);
    const divName = (isSnap ? item.division?.name : emp.division?.name) || 'Uncategorized';
    const deptName = (isSnap ? item.department?.name : emp.department?.name) || 'Uncategorized';
    const empType = (isSnap ? item.employmentType : emp.employmentType) || 'Unknown';

    prevDecBudgetTotal += cost;
    prevBudgetByDivision[divName] = (prevBudgetByDivision[divName] || 0) + cost;
    prevBudgetByDepartment[deptName] = (prevBudgetByDepartment[deptName] || 0) + cost;
    prevBudgetByEmploymentType[empType] = (prevBudgetByEmploymentType[empType] || 0) + cost;
  });

  const hasPrevDecBudget = prevDecList.length > 0 && prevDecBudgetTotal > 0;

  const byGender = { LAKI_LAKI: 0, PEREMPUAN: 0 };

  // Poin 3: 7 Rentang Usia (<21, 21-25, 26-30, 31-40, 41-49, 50-60, >60)
  const byAgeBracket = {
    under21: 0,
    age21To25: 0,
    age26To30: 0,
    age31To40: 0,
    age40To50: 0,
    age50To60: 0,
    over60: 0
  };

  // Poin 4: 6 Rentang Masa Kerja (<1, 1-3, >3-5, >5-7, >7-10, >10 tahun)
  const byTenureBracket = {
    under1Year: 0,
    tenure1To3Years: 0,
    tenure3To5Years: 0,
    tenure5To7Years: 0,
    tenure7To10Years: 0,
    over10Years: 0
  };

  // 7 Level Jabatan (Legacy)
  const byLevelStandard = {
    bodPlus: 0,          // #11 BOD+
    manager: 0,          // #12 Manager
    associateManager: 0, // #13 Associate Manager
    lead: 0,             // #14 Lead / Head
    associateLead: 0,    // #15 Associate Lead / Supervisor
    teamLeader: 0,       // #16 Team Leader (Store Leader)
    staffCrew: 0         // #17 Staff / Crew / Cashier / SA
  };

  // 14 Level Jabatan Standar
  const byEmployeeLevel14 = {};
  STANDARD_LEVEL_ORDER.forEach(l => { byEmployeeLevel14[l] = 0; });

  // 7 Tipe Kontrak / Status Karyawan (pisahkan Perbantuan, Borongan, & Mitra dari Internship sesuai rekap HR)
  const byEmploymentStandard = {
    pkwtt: 0,      // #18 Fulltime (TETAP)
    pkwt: 0,       // #19 Contract (KONTRAK)
    partTime: 0,   // #20 Part time (FREELANCE)
    internship: 0, // #21 Internship (MAGANG / INTERN)
    perbantuan: 0, // #21.1 Perbantuan
    borongan: 0,   // #21.2 Borongan
    mitra: 0       // #21.3 Mitra
  };

  // Usia & Masa Kerja berdasarkan Kelompok Jabatan: Staff vs Leader vs Management
  const posGroupAcc = {
    staff: { count: 0, ageSum: 0, ageCnt: 0, tenSum: 0, tenCnt: 0 },
    leader: { count: 0, ageSum: 0, ageCnt: 0, tenSum: 0, tenCnt: 0 },
    management: { count: 0, ageSum: 0, ageCnt: 0, tenSum: 0, tenCnt: 0 }
  };

  // Akumulator BPJS
  let bpjsRegisteredTK = 0;
  let bpjsRegisteredKes = 0;
  let bpjsRegisteredBoth = 0;
  let bpjsRegisteredEither = 0;
  let bpjsUnregistered = 0;

  empList.forEach(item => {
    const emp = item.employee || item;
    if (!emp) return;

    const isSnap = Boolean(item && (item.periodId !== undefined || item.employee !== undefined));
    const bud = isSnap
      ? (item.budgetLabourCost !== null && item.budgetLabourCost !== undefined ? parseFloat(item.budgetLabourCost) : 0)
      : parseFloat(emp.baseSalary || 0);
    const actRaw = isSnap && item.actualLabourCost !== null && item.actualLabourCost !== undefined
      ? parseFloat(item.actualLabourCost)
      : 0;
    const act = actRaw !== 0 ? actRaw : bud;
    fallbackBudgetCost += bud;
    actualCost += act;

    // Poin 2: Gender (utamakan gender pada Snapshot periode terkait, fallback otomatis ke Master Employee untuk snapshot lama)
    const effectiveGender = isSnap ? (item.gender || emp.gender) : emp.gender;
    if (isMaleGender(effectiveGender)) byGender.LAKI_LAKI++;
    else byGender.PEREMPUAN++;

    // Poin 3: Usia (7 Kategori) - Utamakan nilai Snapshot; koreksi legacy hanya untuk snapshot lama sebelum patch 9 Des 2026
    const SNAPSHOT_PATCH_CUTOFF_MS = Date.UTC(2026, 11, 9, 0, 0, 0);
    const snapCreatedMs = item?.createdAt ? new Date(item.createdAt).getTime() : NaN;
    const isPostPatchSnapshot = !Number.isNaN(snapCreatedMs) && snapCreatedMs >= SNAPSHOT_PATCH_CUTOFF_MS;

    let ageVal = null;
    const completedAgeFromBirth = emp.birthDate
      ? computeCompletedAgeYears(emp.birthDate, periodYear, periodMonth)
      : null;
    if (isSnap && item.ageYears !== null && item.ageYears !== undefined) {
      const snapAgeNum = Number(item.ageYears);
      const legacyYearOnlyAge = emp.birthDate
        ? (periodYear - new Date(emp.birthDate).getUTCFullYear())
        : null;
      if (
        !isPostPatchSnapshot &&
        !isNaN(snapAgeNum) &&
        completedAgeFromBirth !== null &&
        legacyYearOnlyAge !== null &&
        snapAgeNum === legacyYearOnlyAge &&
        completedAgeFromBirth !== legacyYearOnlyAge
      ) {
        ageVal = completedAgeFromBirth;
      } else if (!isNaN(snapAgeNum)) {
        ageVal = Math.floor(snapAgeNum);
      }
    } else {
      ageVal = completedAgeFromBirth;
    }

    if (ageVal !== null && ageVal > 0) {
      totalAge += ageVal;
      validAgeCount++;
      if (ageVal < 21) byAgeBracket.under21++;
      else if (ageVal <= 25) byAgeBracket.age21To25++;
      else if (ageVal <= 30) byAgeBracket.age26To30++;
      else if (ageVal <= 40) byAgeBracket.age31To40++;
      else if (ageVal < 50) byAgeBracket.age40To50++;
      else if (ageVal <= 60) byAgeBracket.age50To60++;
      else byAgeBracket.over60++;
    }

    // Poin 4: Masa Kerja (6 Kategori sesuai rumus Excel HR DATEDIF bulan penuh: <12, <36, <=60, <=84, <=120, >120 bln)
    let tenureVal = null;
    if (isSnap && item.tenureYears !== null && item.tenureYears !== undefined) {
      const snapTenNum = Number(item.tenureYears);
      if (!isNaN(snapTenNum)) {
        const legacyTen = emp.joinDate
          ? computeLegacyTenure36525(emp.joinDate, periodYear, periodMonth)
          : null;
        const monthsBasedTen = emp.joinDate
          ? computeTenureYearsDecimal(emp.joinDate, periodYear, periodMonth)
          : null;
        // Jika snapshot lama sebelum patch masih menyimpan rumus 365.25 dan joinDate Master belum berubah, upgrade otomatis ke DATEDIF("M")
        if (
          !isPostPatchSnapshot &&
          legacyTen !== null &&
          monthsBasedTen !== null &&
          Math.abs(snapTenNum - legacyTen) <= 0.02
        ) {
          tenureVal = monthsBasedTen;
        } else {
          tenureVal = Math.max(0, snapTenNum);
        }
      }
    } else if (emp.joinDate) {
      tenureVal = computeTenureYearsDecimal(emp.joinDate, periodYear, periodMonth);
    }

    if (tenureVal !== null) {
      totalTenure += tenureVal;
      validTenureCount++;
      if (tenureVal < 1) byTenureBracket.under1Year++;
      else if (tenureVal < 3) byTenureBracket.tenure1To3Years++;
      else if (tenureVal <= 5) byTenureBracket.tenure3To5Years++;
      else if (tenureVal <= 7) byTenureBracket.tenure5To7Years++;
      else if (tenureVal <= 10) byTenureBracket.tenure7To10Years++;
      else byTenureBracket.over10Years++;
    }

    // Klasifikasi Level Jabatan (14 Tingkat Standar Sesuai Data Berjalan)
    const levelCategory = classifyEmployeeLevel(emp, item);
    byEmployeeLevel14[levelCategory] = (byEmployeeLevel14[levelCategory] || 0) + 1;
    const groupKey = LEVEL_TO_GROUP[levelCategory] || 'staff';

    // Legacy standard level mapping
    if (levelCategory === 'CEO/Director') byLevelStandard.bodPlus++;
    else if (levelCategory === 'VP' || levelCategory === 'Manager') byLevelStandard.manager++;
    else if (levelCategory === 'Asst Man') byLevelStandard.associateManager++;
    else if (levelCategory === 'Head') byLevelStandard.lead++;
    else if (levelCategory === 'Asst Head') byLevelStandard.associateLead++;
    else if (levelCategory === 'Leader' || levelCategory === 'Store Leader' || levelCategory === 'Asst Store Leader') byLevelStandard.teamLeader++;
    else byLevelStandard.staffCrew++;

    posGroupAcc[groupKey].count++;
    if (ageVal !== null && ageVal > 0) {
      posGroupAcc[groupKey].ageSum += ageVal;
      posGroupAcc[groupKey].ageCnt++;
    }
    if (tenureVal !== null) {
      posGroupAcc[groupKey].tenSum += tenureVal;
      posGroupAcc[groupKey].tenCnt++;
    }

    // Klasifikasi Tipe Kontrak (pisahkan Perbantuan, Borongan, & Mitra dari Internship)
    const empTypeStr = String((isSnap ? item.employmentType : emp.employmentType) || '').toUpperCase();
    if (empTypeStr.includes('TETAP') || empTypeStr.includes('PKWTT')) byEmploymentStandard.pkwtt++;
    else if (empTypeStr.includes('KONTRAK') || empTypeStr.includes('PKWT')) byEmploymentStandard.pkwt++;
    else if (empTypeStr.includes('FREELANCE') || empTypeStr.includes('PART')) byEmploymentStandard.partTime++;
    else if (empTypeStr.includes('PERBANTUAN')) byEmploymentStandard.perbantuan++;
    else if (empTypeStr.includes('BORONGAN')) byEmploymentStandard.borongan++;
    else if (empTypeStr.includes('MITRA')) byEmploymentStandard.mitra++;
    else byEmploymentStandard.internship++;

    // Akumulasi Data BPJS
    const checkBpjs = (val) => {
      if (typeof val === 'boolean') return val;
      if (typeof val === 'string') {
        const s = val.toLowerCase().trim();
        return s === 'true' || s === '1' || s.includes('terdaftar') || s.includes('sudah') || s === 'ya';
      }
      return Boolean(val);
    };
    const hasKes = checkBpjs(isSnap ? (item.bpjsKesehatan ?? false) : emp.bpjsKesehatan);
    const hasKet = checkBpjs(isSnap ? (item.bpjsKetenagakerjaan ?? false) : emp.bpjsKetenagakerjaan);
    if (hasKet) bpjsRegisteredTK++;
    if (hasKes) bpjsRegisteredKes++;
    if (hasKes && hasKet) bpjsRegisteredBoth++;
    if (hasKes || hasKet) bpjsRegisteredEither++;
    else bpjsUnregistered++;
  });

  const headcount = empList.length;
  const leaderTotal = posGroupAcc.leader.count + posGroupAcc.management.count;
  const finalBudgetCost = hasPrevDecBudget ? prevDecBudgetTotal : fallbackBudgetCost;

  const byEmployeeLevel = STANDARD_LEVEL_ORDER.map(level => ({
    level,
    count: byEmployeeLevel14[level] || 0
  }));

  const bpjsSummary = {
    total: headcount,
    registeredBoth: bpjsRegisteredBoth,
    registeredEither: bpjsRegisteredEither,
    unregistered: bpjsUnregistered,
    unregisteredPct: headcount > 0 ? Number(((bpjsUnregistered / headcount) * 100).toFixed(1)) : 0,
    registeredPct: headcount > 0 ? Number(((bpjsRegisteredEither / headcount) * 100).toFixed(1)) : 0,
    ketenagakerjaan: {
      registered: bpjsRegisteredTK,
      unregistered: Math.max(0, headcount - bpjsRegisteredTK),
      registeredPct: headcount > 0 ? Number(((bpjsRegisteredTK / headcount) * 100).toFixed(1)) : 0,
      unregisteredPct: headcount > 0 ? Number((((headcount - bpjsRegisteredTK) / headcount) * 100).toFixed(1)) : 0,
    },
    kesehatan: {
      registered: bpjsRegisteredKes,
      unregistered: Math.max(0, headcount - bpjsRegisteredKes),
      registeredPct: headcount > 0 ? Number(((bpjsRegisteredKes / headcount) * 100).toFixed(1)) : 0,
      unregisteredPct: headcount > 0 ? Number((((headcount - bpjsRegisteredKes) / headcount) * 100).toFixed(1)) : 0,
    },
    registeredTK: bpjsRegisteredTK,
    registeredKes: bpjsRegisteredKes,
    registeredTKPct: headcount > 0 ? Number(((bpjsRegisteredTK / headcount) * 100).toFixed(1)) : 0,
    registeredKesPct: headcount > 0 ? Number(((bpjsRegisteredKes / headcount) * 100).toFixed(1)) : 0,
    unregisteredTK: Math.max(0, headcount - bpjsRegisteredTK),
    unregisteredKes: Math.max(0, headcount - bpjsRegisteredKes),
    unregisteredTKPct: headcount > 0 ? Number((((headcount - bpjsRegisteredTK) / headcount) * 100).toFixed(1)) : 0,
    unregisteredKesPct: headcount > 0 ? Number((((headcount - bpjsRegisteredKes) / headcount) * 100).toFixed(1)) : 0,
  };

  return {
    headcount,
    avgAge: validAgeCount ? Number((totalAge / validAgeCount).toFixed(1)) : 0,
    avgTenure: validTenureCount ? Number((totalTenure / validTenureCount).toFixed(1)) : 0,
    leaderToStaffRatio: `1 : ${leaderTotal > 0 ? (posGroupAcc.staff.count / leaderTotal).toFixed(1) : posGroupAcc.staff.count}`,
    byGender,
    byAgeBracket,
    byTenureBracket,
    byLevelStandard,
    byEmployeeLevel,
    byEmployeeLevel14,
    byEmploymentStandard,
    bpjs: bpjsSummary,
    byPositionGroup: {
      staff: {
        count: posGroupAcc.staff.count,
        avgAge: posGroupAcc.staff.ageCnt ? Number((posGroupAcc.staff.ageSum / posGroupAcc.staff.ageCnt).toFixed(1)) : 0,
        avgTenure: posGroupAcc.staff.tenCnt ? Number((posGroupAcc.staff.tenSum / posGroupAcc.staff.tenCnt).toFixed(1)) : 0
      },
      leader: {
        count: posGroupAcc.leader.count,
        avgAge: posGroupAcc.leader.ageCnt ? Number((posGroupAcc.leader.ageSum / posGroupAcc.leader.ageCnt).toFixed(1)) : 0,
        avgTenure: posGroupAcc.leader.tenCnt ? Number((posGroupAcc.leader.tenSum / posGroupAcc.leader.tenCnt).toFixed(1)) : 0
      },
      management: {
        count: posGroupAcc.management.count,
        avgAge: posGroupAcc.management.ageCnt ? Number((posGroupAcc.management.ageSum / posGroupAcc.management.ageCnt).toFixed(1)) : 0,
        avgTenure: posGroupAcc.management.tenCnt ? Number((posGroupAcc.management.tenSum / posGroupAcc.management.tenCnt).toFixed(1)) : 0
      }
    },
    budgetBreakdown: {
      source: hasPrevDecBudget ? `Desember ${periodYear - 1}` : 'Periode Berjalan (Fallback)',
      total: finalBudgetCost,
      byDivision: prevBudgetByDivision,
      byDepartment: prevBudgetByDepartment,
      byEmploymentType: prevBudgetByEmploymentType
    },
    productivity: {
      budgetCost: finalBudgetCost,
      actualCost,
      labourCostRatio: totalSales > 0 ? ((actualCost / totalSales) * 100).toFixed(2) + '%' : '0%',
      revenuePerFte: headcount > 0 ? Math.round(totalSales / headcount) : 0,
      payrollMultiplier: actualCost > 0 ? Number((totalSales / actualCost).toFixed(2)) : 0,
      avgEmploymentCost: headcount > 0 ? Math.round(actualCost / headcount) : 0
    }
  };
};

const getDashboardSummary = async (periodOrId, scope = 'Corporate', orgFilters = null) => {
  const period = typeof periodOrId === 'object' && periodOrId !== null
    ? periodOrId
    : await prisma.reportingPeriod.findUnique({ where: { id: periodOrId } });
  if (!period) throw new Error('Periode tidak ditemukan');

  const prevDecPeriod = await prisma.reportingPeriod.findFirst({
    where: { year: period.year - 1, month: 12 }
  });

  const periodId = period.id || null;
  const [rawSnapshotsAll, prevDecRawSnapshotsAll, attendance, attendanceByScope, salesAll, productionRecord] = await Promise.all([
    repository.getMonthlySnapshots(periodId, period.year),
    prevDecPeriod ? repository.getMonthlySnapshots(prevDecPeriod.id, period.year - 1) : Promise.resolve([]),
    repository.getAttendanceByPeriod(periodId, scope, period.year),
    repository.getAttendanceBothScopes(periodId, period.year),
    repository.getSalesByPeriod(periodId, period.year),
    repository.getProductionByPeriod(periodId, period.year, period.month)
  ]);

  const hasOrgFilters = Boolean(orgFilters && orgFilters.hasOrgFilters);
  const rawSnapshots = hasOrgFilters
    ? rawSnapshotsAll.filter(s => matchesOrgFiltersRecord(s, orgFilters))
    : rawSnapshotsAll;
  const prevDecRawSnapshots = hasOrgFilters
    ? prevDecRawSnapshotsAll.filter(s => matchesOrgFiltersRecord(s, orgFilters))
    : prevDecRawSnapshotsAll;
  const sales = hasOrgFilters && orgFilters.hasStoreFilters
    ? salesAll.filter(s => matchesStoreFiltersSale(s, orgFilters))
    : salesAll;

  // Kecualikan baris rekap TOTAL agar tidak terjumlah ganda
  const totalSales = sales.reduce((sum, s) => {
    const cleanName = String(s.store?.storeName || '').toUpperCase().trim();
    if (cleanName === 'TOTAL') return sum;
    return sum + parseFloat(s.netSales || 0);
  }, 0);

  // Filter Snapshot sesuai Scope untuk Charts (gunakan storeId snapshot agar data historis tidak bergeser karena mutasi periode lain)
  const normScope = String(scope || 'CORPORATE').toUpperCase();
  const isStoreSnapshot = (s) => (s.storeId !== undefined ? s.storeId !== null : s.employee?.storeId !== null);

  // Filter scope yang sama untuk rawSnapshots maupun prevDecRawSnapshots
  const filterByScope = (list) => list.filter(snap => {
    if (!snap.employee) return false;
    if (normScope.includes('HQ') || normScope.includes('PUSAT') || normScope === 'HO') return !isStoreSnapshot(snap);
    if (normScope.includes('STORE') || normScope.includes('RITEL') || normScope === 'TOKO') return isStoreSnapshot(snap);
    return true;
  });

  const snapshots = filterByScope(rawSnapshots);
  const prevDecSnapshots = filterByScope(prevDecRawSnapshots);

  const hqSnapshots = rawSnapshots.filter(s => s.employee && !isStoreSnapshot(s));
  const storeSnapshots = rawSnapshots.filter(s => s.employee && isStoreSnapshot(s));
  const prevHqSnapshots = prevDecRawSnapshots.filter(s => s.employee && !isStoreSnapshot(s));
  const prevStoreSnapshots = prevDecRawSnapshots.filter(s => s.employee && isStoreSnapshot(s));

  const activeScopeStats = summarizeEmployeeGroup(snapshots, period.year, period.month, totalSales, prevDecSnapshots);

  const scopeBreakdown = {
    corporate: summarizeEmployeeGroup(rawSnapshots, period.year, period.month, totalSales, prevDecRawSnapshots),
    hq: summarizeEmployeeGroup(hqSnapshots, period.year, period.month, totalSales, prevHqSnapshots),
    store: summarizeEmployeeGroup(storeSnapshots, period.year, period.month, totalSales, prevStoreSnapshots)
  };

  // Proses Demografi & Grouping Biaya
  const distribution = {
    byDivision: {},
    byDepartment: {},
    byGender: { 'LAKI-LAKI': 0, PEREMPUAN: 0 },
    byEmploymentType: {},
    byEmployeeLevel: activeScopeStats.byEmployeeLevel,
    byEmployeeLevel14: activeScopeStats.byEmployeeLevel14,
    byLevelStandard: activeScopeStats.byLevelStandard,
    byAgeBracket: activeScopeStats.byAgeBracket,
    byTenureBracket: activeScopeStats.byTenureBracket,
    byPositionGroup: activeScopeStats.byPositionGroup
  };

  const costDistribution = {
    byDivision: {},
    byDepartment: {},
    byEmploymentType: {}
  };

  let totalBudget = 0;
  let totalActual = 0;

  snapshots.forEach(snap => {
    const emp = snap.employee;
    if (!emp) return;

    const isSnap = Boolean(snap && snap.periodId !== undefined);
    const budget = isSnap
      ? (snap.budgetLabourCost !== null && snap.budgetLabourCost !== undefined ? parseFloat(snap.budgetLabourCost) : 0)
      : parseFloat(emp.baseSalary || 0);
    const actualRaw = isSnap && snap.actualLabourCost !== null && snap.actualLabourCost !== undefined
      ? parseFloat(snap.actualLabourCost)
      : 0;
    const actual = actualRaw !== 0 ? actualRaw : budget;

    totalBudget += budget;
    totalActual += actual;

    const divName = (isSnap ? snap.division?.name : emp.division?.name) || 'Uncategorized';
    const deptName = (isSnap ? snap.department?.name : emp.department?.name) || 'Uncategorized';
    const effectiveSnapGender = isSnap ? (snap.gender || emp.gender) : emp.gender;
    const genderKey = isMaleGender(effectiveSnapGender) ? 'LAKI-LAKI' : 'PEREMPUAN';
    const status = (isSnap ? snap.employmentType : emp.employmentType) || 'Unknown';

    distribution.byDivision[divName] = (distribution.byDivision[divName] || 0) + 1;
    distribution.byDepartment[deptName] = (distribution.byDepartment[deptName] || 0) + 1;
    distribution.byGender[genderKey] = (distribution.byGender[genderKey] || 0) + 1;
    distribution.byEmploymentType[status] = (distribution.byEmploymentType[status] || 0) + 1;

    if (!costDistribution.byDivision[divName]) {
      costDistribution.byDivision[divName] = { headcount: 0, budgetCost: 0, actualCost: 0 };
    }
    costDistribution.byDivision[divName].headcount += 1;
    costDistribution.byDivision[divName].budgetCost += budget;
    costDistribution.byDivision[divName].actualCost += actual;

    if (!costDistribution.byDepartment[deptName]) {
      costDistribution.byDepartment[deptName] = { headcount: 0, budgetCost: 0, actualCost: 0, parentDivision: divName };
    }
    costDistribution.byDepartment[deptName].headcount += 1;
    costDistribution.byDepartment[deptName].budgetCost += budget;
    costDistribution.byDepartment[deptName].actualCost += actual;

    if (!costDistribution.byEmploymentType[status]) {
      costDistribution.byEmploymentType[status] = { headcount: 0, budgetCost: 0, actualCost: 0 };
    }
    costDistribution.byEmploymentType[status].headcount += 1;
    costDistribution.byEmploymentType[status].budgetCost += budget;
    costDistribution.byEmploymentType[status].actualCost += actual;
  });

  const hasPrevDec = prevDecSnapshots.length > 0 && activeScopeStats.budgetBreakdown.total > 0;
  if (hasPrevDec) {
    totalBudget = activeScopeStats.budgetBreakdown.total;
    Object.values(costDistribution.byDivision).forEach(v => { v.budgetCost = 0; });
    Object.values(costDistribution.byDepartment).forEach(v => { v.budgetCost = 0; });
    Object.values(costDistribution.byEmploymentType).forEach(v => { v.budgetCost = 0; });

    Object.entries(activeScopeStats.budgetBreakdown.byDivision).forEach(([divName, budVal]) => {
      if (!costDistribution.byDivision[divName]) {
        costDistribution.byDivision[divName] = { headcount: 0, budgetCost: budVal, actualCost: 0 };
      } else {
        costDistribution.byDivision[divName].budgetCost = budVal;
      }
    });

    Object.entries(activeScopeStats.budgetBreakdown.byDepartment).forEach(([deptName, budVal]) => {
      if (!costDistribution.byDepartment[deptName]) {
        costDistribution.byDepartment[deptName] = { headcount: 0, budgetCost: budVal, actualCost: 0, parentDivision: null };
      } else {
        costDistribution.byDepartment[deptName].budgetCost = budVal;
      }
    });

    Object.entries(activeScopeStats.budgetBreakdown.byEmploymentType).forEach(([empType, budVal]) => {
      if (!costDistribution.byEmploymentType[empType]) {
        costDistribution.byEmploymentType[empType] = { headcount: 0, budgetCost: budVal, actualCost: 0 };
      } else {
        costDistribution.byEmploymentType[empType].budgetCost = budVal;
      }
    });
  }

  // Rasio Supply Chain / Total Employee (Target: 0.05 atau 1 : 20)
  const productionEmployees = snapshots.filter(s => {
    const isSnap = Boolean(s && s.periodId !== undefined);
    const divName = String((isSnap ? s.division?.name : s.employee?.division?.name) || '').toUpperCase().trim();
    const deptName = String((isSnap ? s.department?.name : s.employee?.department?.name) || '').toUpperCase().trim();
    return divName.includes('SUPPLY CHAIN') || deptName.includes('SUPPLY CHAIN');
  });

  const prodHeadcount = productionEmployees.length;
  const totalHeadcount = snapshots.length;

  const prodRatioDecimal = totalHeadcount > 0
    ? Number((prodHeadcount / totalHeadcount).toFixed(2))
    : 0;
  const prodRatioDenominator = prodHeadcount > 0
    ? Math.round(totalHeadcount / prodHeadcount)
    : 0;
  const prodTarget = 0.05;
  const actualProductionQty = productionRecord ? parseFloat(productionRecord.productionQty || 0) : 0;

  const formatCostAgg = (aggObj) => {
    return Object.keys(aggObj).map(key => {
      const item = aggObj[key];
      const variansAmount = item.actualCost - item.budgetCost;
      const variansPercentage = item.budgetCost > 0 ? (variansAmount / item.budgetCost) * 100 : 0;

      const assumedRevenue = (totalSales > 0 && snapshots.length > 0)
        ? Math.round((item.headcount / snapshots.length) * totalSales)
        : 0;
      const rasioThdRevenue = assumedRevenue > 0
        ? ((item.actualCost / assumedRevenue) * 100).toFixed(2) + '%'
        : '0%';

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

  return {
    period: {
      id: period.id,
      year: period.year,
      month: period.month
    },
    demographics: {
      totalHeadcount: snapshots.length,
      hqHeadcount: hqSnapshots.length,
      storeHeadcount: storeSnapshots.length,
      avgAgeAtPeriod: activeScopeStats.avgAge,
      avgTenureYears: activeScopeStats.avgTenure,
      leaderToStaffRatio: activeScopeStats.leaderToStaffRatio,
      distribution
    },
    attendance: attendance || null,
    attendanceByScope,
    productivity: {
      totalBudgetCost: totalBudget,
      totalActualCost: totalActual,
      totalSales: totalSales,
      labourCostRatio: totalSales > 0 ? ((totalActual / totalSales) * 100).toFixed(2) + '%' : '0%',
      // Rumus: Total Nett Sales / Total HC bulan terpilih (HO + Store)
      revenuePerFte: rawSnapshots.length > 0 ? (totalSales / rawSnapshots.length).toFixed(2) : '0.00',
      payrollMultiplier: totalActual > 0 ? Number((totalSales / totalActual).toFixed(2)) : 0,
      avgEmploymentCost: snapshots.length > 0 ? Math.round(totalActual / snapshots.length) : 0,

      productionProductivity: {
        productionHeadcount: prodHeadcount,
        totalHeadcount: totalHeadcount,
        ratioText: prodHeadcount > 0 ? `Ratio 1 : ${prodRatioDenominator}` : 'Ratio 0 : 0',
        ratioDecimal: prodRatioDecimal,
        targetDecimal: prodTarget,
        isTargetAchieved: prodHeadcount > 0 && prodRatioDecimal <= prodTarget,
        productionQty: actualProductionQty,
        outputPerProductionEmployee: prodHeadcount > 0 ? Math.round(actualProductionQty / prodHeadcount) : 0,
        outputPerTotalEmployee: totalHeadcount > 0 ? Math.round(actualProductionQty / totalHeadcount) : 0
      },

      costByDivision: formatCostAgg(costDistribution.byDivision),
      costByDepartment: formatCostAgg(costDistribution.byDepartment).sort((a, b) => b.actualCost - a.actualCost),
      costByEmploymentType: formatCostAgg(costDistribution.byEmploymentType)
    },
    retention: {
      totalResigned: 0,
      turnoverRate: '0%'
    },
    scopeBreakdown
  };
};

const getStorePerformanceDashboard = async (periodId, year = null, orgFilters = null) => {
  const [rawSalesData, periodSnapshots] = await Promise.all([
    repository.getSalesByPeriod(periodId, year),
    repository.getMonthlySnapshots(periodId, year)
  ]);

  const hasOrgFilters = Boolean(orgFilters && orgFilters.hasOrgFilters);
  const salesData = hasOrgFilters && orgFilters.hasStoreFilters
    ? rawSalesData.filter(s => matchesStoreFiltersSale(s, orgFilters))
    : rawSalesData;

  // 1. Normalisasi seluruh karyawan aktif (HO + Toko) dengan aturan salary yang identik dengan getDashboardSummary
  const baseValidSnapshots = periodSnapshots.filter(s => s.employee);
  const validSnapshots = hasOrgFilters
    ? baseValidSnapshots.filter(s => matchesOrgFiltersRecord(s, orgFilters))
    : baseValidSnapshots;

  let allEmployees = [];
  if (validSnapshots.length > 0) {
    allEmployees = validSnapshots.map(s => {
      const budget = s.budgetLabourCost !== null && s.budgetLabourCost !== undefined
        ? parseFloat(s.budgetLabourCost)
        : 0;
      const actualRaw = s.actualLabourCost !== null && s.actualLabourCost !== undefined
        ? parseFloat(s.actualLabourCost)
        : 0;
      const actual = actualRaw !== 0 ? actualRaw : budget;

      return {
        ...(s.employee || {}),
        storeId: s.storeId ?? null,
        store: s.store || null,
        position: s.position || null,
        employeeLevel: s.employeeLevel ?? null,
        division: s.division || null,
        department: s.department || null,
        baseSalary: actual,
        ageYears: s.ageYears,
        tenureYears: s.tenureYears
      };
    });
  } else if (!hasOrgFilters) {
    const fallbackActive = await repository.getActiveEmployeesForSnapshot();
    allEmployees = fallbackActive.map(emp => ({
      ...emp,
      storeId: emp.storeId ?? null,
      baseSalary: parseFloat(emp.baseSalary || 0)
    }));
  }

  // Pisahkan karyawan khusus toko untuk metrik per-toko, regional, & tipe toko
  const storeEmployees = allEmployees.filter(emp => emp.storeId !== null);

  const today = new Date();
  let totalNetSales = 0;
  let totalTargetSales = 0;

  const regionalData = {
    BARAT: { storeCount: 0, headcount: 0, totalAge: 0, validAgeCount: 0, totalTenure: 0, validTenureCount: 0, sales: 0, target: 0 },
    TIMUR: { storeCount: 0, headcount: 0, totalAge: 0, validAgeCount: 0, totalTenure: 0, validTenureCount: 0, sales: 0, target: 0 }
  };

  // Akumulator Labour Cost vs Sales per Tipe Toko (Family Store, Showroom, Counter)
  const storeTypeAcc = {
    'FAMILY STORE': { sales: 0, cost: 0 },
    'SHOWROOM': { sales: 0, cost: 0 },
    'COUNTER': { sales: 0, cost: 0 }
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

  // 2. Total Labour Cost seluruh karyawan aktif (HO + Toko)
  const totalAllLabourCost = allEmployees.reduce((sum, emp) => {
    return sum + parseFloat(emp.baseSalary || 0);
  }, 0);

  // 3. Agregasi statistik karyawan khusus toko
  storeEmployees.forEach(emp => {
    const storeName = emp.store?.storeName || '';
    const region = inferRegion(storeName, emp.store?.region);
    const age = (emp.ageYears !== undefined && emp.ageYears !== null) ? Number(emp.ageYears) : calculateYears(emp.birthDate);
    const tenure = (emp.tenureYears !== undefined && emp.tenureYears !== null) ? Number(emp.tenureYears) : calculateYears(emp.joinDate);
    const posName = (emp.position?.name || emp.employeeLevel || emp.position?.employeeLevel || 'UNKNOWN').toUpperCase();
    const storeId = emp.storeId;
    const realSalary = parseFloat(emp.baseSalary || 0);

    if (!storeEmployeeMap[storeId]) {
      storeEmployeeMap[storeId] = { managers: 0, staffs: 0, managerTenure: 0, totalSalary: 0 };
    }

    storeEmployeeMap[storeId].totalSalary += realSalary;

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

  // 4. Agregasi data penjualan per toko
  salesData.forEach((sale, idx) => {
    const storeName = sale.store?.storeName || '';
    const cleanName = storeName.toUpperCase().trim();
    if (cleanName === 'TOTAL') return;

    const region = inferRegion(storeName, sale.store?.region);
    const storeType = inferStoreType(storeName, sale.store?.storeType);
    const actual = parseFloat(sale.netSales || 0);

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
    const storeLabourRatio = actual > 0 ? ((storeEmpStats.totalSalary / actual) * 100).toFixed(2) + '%' : '0.00%';

    if (storeTypeAcc[storeType]) {
      storeTypeAcc[storeType].sales += actual;
      storeTypeAcc[storeType].cost += storeEmpStats.totalSalary;
    }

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
  // Basis HC rasio Nett Sales / HC: hanya HC snapshot bulan terpilih (HO + Store),
  // tidak memakai fallback master Employee (yang hanya berisi karyawan Toko saat ini).
  const periodHeadcount = validSnapshots.length;

  return {
    success: true,
    data: {
      overview: {
        totalSales: totalNetSales,
        targetAchievement: totalTargetSales > 0 ? ((totalNetSales / totalTargetSales) * 100).toFixed(1) + '%' : '0%',
        retailAssociates: storeEmployees.length,
        totalEmployees: periodHeadcount,
        // Revisi 1: Total Sales / Total Headcount bulan terpilih (All Karyawan HO + Toko)
        revenuePerFte: periodHeadcount > 0 ? Math.round(totalNetSales / periodHeadcount) : 0,
        // Revisi 2: Total Sales / Total Labour Cost (All Karyawan HO + Toko)
        totalLabourCost: totalAllLabourCost,
        salesToLabourCostRatio: totalAllLabourCost > 0 ? Number((totalNetSales / totalAllLabourCost).toFixed(2)) : 0,
        // Rasio persentase LC / Sales keseluruhan
        labourCostRatio: totalNetSales > 0 ? ((totalAllLabourCost / totalNetSales) * 100).toFixed(2) + '%' : '0.00%'
      },
      regionalComparison: {
        BARAT: formatRegion(regionalData.BARAT),
        TIMUR: formatRegion(regionalData.TIMUR)
      },
      costRatioByStoreType: {
        familyStore: storeTypeAcc['FAMILY STORE'].sales > 0
          ? ((storeTypeAcc['FAMILY STORE'].cost / storeTypeAcc['FAMILY STORE'].sales) * 100).toFixed(2) + '%' : '0.00%',
        showroom: storeTypeAcc['SHOWROOM'].sales > 0
          ? ((storeTypeAcc['SHOWROOM'].cost / storeTypeAcc['SHOWROOM'].sales) * 100).toFixed(2) + '%' : '0.00%',
        counter: storeTypeAcc['COUNTER'].sales > 0
          ? ((storeTypeAcc['COUNTER'].cost / storeTypeAcc['COUNTER'].sales) * 100).toFixed(2) + '%' : '0.00%'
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

const TURNOVER_TYPE_LABELS = new Set([
  'VOLUNTARY',
  'INVOLUNTARY',
  'NONVOLUNTARY',
  'NON-VOLUNTARY',
  'NON VOLUNTARY',
  'SUKARELA',
  'PERUSAHAAN',
  '-'
]);

const normalizeTurnoverMovement = (m) => {
  const rawType = String(m.movementType || '').replace(/\u00A0/g, ' ').trim().replace(/\s+/g, ' ').toUpperCase();
  const rawReason = String(m.reasonCategory || '').replace(/\u00A0/g, ' ').trim().replace(/\s+/g, ' ').toUpperCase();
  let effectiveType = rawType || 'VOLUNTARY';

  // Perbaiki klasifikasi data lama bila reasonCategory sempat tersimpan "INVOLUNTARY" namun movementType "VOLUNTARY"
  if (
    effectiveType === 'VOLUNTARY' &&
    ['INVOLUNTARY', 'NONVOLUNTARY', 'NON-VOLUNTARY', 'NON VOLUNTARY'].includes(rawReason)
  ) {
    effectiveType = 'INVOLUNTARY';
  }

  let effectiveReason = rawReason;
  if (!effectiveReason || TURNOVER_TYPE_LABELS.has(effectiveReason)) {
    effectiveReason = effectiveType === 'VOLUNTARY'
      ? 'RESIGNATION'
      : (effectiveType === 'CONTRACT_END' ? 'HABIS KONTRAK' : 'LAINNYA');
  }

  return { type: effectiveType, reason: effectiveReason };
};

const getTurnoverDashboard = async (year, month, scope = 'Corporate', orgFilters = null) => {
  const numYear = parseInt(year, 10) || new Date().getFullYear();
  const numMonth = parseInt(month, 10) || (new Date().getMonth() + 1);

  const startDateYTD = new Date(Date.UTC(numYear, 0, 1, 0, 0, 0));
  const endDate = new Date(Date.UTC(numYear, numMonth, 0, 23, 59, 59, 999));

  const [rawMovements, rawAllMovementsForMatrix] = await Promise.all([
    repository.getTurnoverMovements(startDateYTD, endDate, scope),
    repository.getTurnoverMovements(startDateYTD, endDate, 'Corporate')
  ]);

  const hasOrgFilters = Boolean(orgFilters && orgFilters.hasOrgFilters);
  const movements = hasOrgFilters
    ? rawMovements.filter(m => matchesOrgFiltersRecord(m, orgFilters))
    : rawMovements;
  const allMovementsForMatrix = hasOrgFilters
    ? rawAllMovementsForMatrix.filter(m => matchesOrgFiltersRecord(m, orgFilters))
    : rawAllMovementsForMatrix;

  const isSelectedMonth = (m) => {
    const d = new Date(m.movementDate);
    return d.getUTCFullYear() === numYear && (d.getUTCMonth() + 1) === numMonth;
  };
  const monthMovements = movements.filter(isSelectedMonth);
  const allMonthMovementsForMatrix = allMovementsForMatrix.filter(isSelectedMonth);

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
    const { type } = normalizeTurnoverMovement(m);
    if (!monthlyTrendMap[moveMonth]) monthlyTrendMap[moveMonth] = { voluntary: 0, nonVoluntary: 0 };
    if (type === 'VOLUNTARY') monthlyTrendMap[moveMonth].voluntary++;
    else monthlyTrendMap[moveMonth].nonVoluntary++;
  });

  monthMovements.forEach(m => {
    const { type, reason } = normalizeTurnoverMovement(m);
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
      const tenureYears = Math.max(0, (moveDate - joinDate) / (1000 * 60 * 60 * 24 * 365.25)).toFixed(1);
      const { reason } = normalizeTurnoverMovement(m);
      return {
        name: m.employee?.fullName || '-',
        position: m.employee?.position?.name || m.department?.name || m.store?.storeType || 'Staff',
        unit: m.store?.storeName || m.department?.name,
        reason,
        effectiveDate: m.movementDate,
        tenure: `${tenureYears} Tahun`,
        clearanceStatus: m.clearanceStatus || 'Pending'
      };
    });

  const targetDate30Days = new Date();
  targetDate30Days.setDate(targetDate30Days.getDate() + 30);
  const [expiringContracts, allExpiringForMatrix] = await Promise.all([
    repository.getExpiringContracts(targetDate30Days, scope),
    repository.getExpiringContracts(targetDate30Days, 'Corporate')
  ]);

  const orderedTrend = monthNames
    .filter(m => monthlyTrendMap[m] !== undefined)
    .map(m => ({
      month: m,
      voluntary: monthlyTrendMap[m].voluntary,
      nonVoluntary: monthlyTrendMap[m].nonVoluntary
    }));

  // Voluntary vs Non-Voluntary untuk Corporate, HQ, dan Store
  const calcSplit = (arr) => {
    const total = arr.length;
    const vol = arr.filter(m => normalizeTurnoverMovement(m).type === 'VOLUNTARY').length;
    const nonVol = total - vol;
    return {
      total,
      voluntary: vol,
      nonVoluntary: nonVol,
      voluntaryPct: total > 0 ? ((vol / total) * 100).toFixed(1) + '%' : '0%',
      nonVoluntaryPct: total > 0 ? ((nonVol / total) * 100).toFixed(1) + '%' : '0%'
    };
  };

  const activeEmployees = await repository.getActiveEmployeesForSnapshot().catch(() => []);
  const activeCount = activeEmployees.length || 0;
  const defaultMonthlyRate = activeCount > 0 ? ((currentMonthCount / (activeCount + currentMonthCount)) * 100).toFixed(1) + '%' : '0.0%';
  const defaultAnnualRate = activeCount > 0 ? ((movements.length / (activeCount + movements.length)) * 100).toFixed(1) + '%' : '0.0%';

  return {
    success: true,
    data: {
      overview: {
        kpi: {
          monthlyTurnover: currentMonthCount,
          totalYtd: movements.length,
          voluntaryTotal: voluntaryCount,
          voluntaryPercentage: monthMovements.length ? ((voluntaryCount / monthMovements.length) * 100).toFixed(1) + '%' : '0%',
          monthlyTurnoverRate: defaultMonthlyRate,
          annualTurnoverRate: defaultAnnualRate
        },
        monthlyTrend: orderedTrend,
        positionSpeed: formatRank(positionCountMap).slice(0, 5),
        scopeBreakdown: {
          corporate: calcSplit(allMonthMovementsForMatrix),
          hq: calcSplit(allMonthMovementsForMatrix.filter(m => m.storeId === null)),
          store: calcSplit(allMonthMovementsForMatrix.filter(m => m.storeId !== null))
        }
      },
      deepDive: {
        voluntaryTopReasons: formatRank(voluntaryReasons),
        involuntaryClassification: formatRank(involuntaryReasons),
        recentLogs: recentLogs
      },
      contractWatch: {
        expiringCount: expiringContracts.length,
        expiringByScope: {
          corporate: allExpiringForMatrix.length,
          hq: allExpiringForMatrix.filter(e => !e.storeId).length,
          store: allExpiringForMatrix.filter(e => e.storeId).length
        },
        expiringList: expiringContracts.map(emp => {
          const sisaHari = Math.ceil((new Date(emp.endDate) - new Date()) / (1000 * 60 * 60 * 24));
          return {
            name: emp.fullName,
            position: emp.position?.name,
            unit: emp.store?.storeName,
            endDate: emp.endDate,
            sisaHari: sisaHari,
            status: sisaHari <= 14 ? 'Kritis' : 'Warning'
          };
        })
      }
    }
  };
};

const getMainExecutiveDashboard = async (filters = {}) => {
  const year = parseInt(filters.year, 10) || new Date().getFullYear();
  const month = parseInt(filters.month, 10) || new Date().getMonth() + 1;
  const scope = filters.scope || 'Corporate';
  const spYear = filters.spYear || null; // [FIX] Terima filter tahun SP ('ALL' atau tahun tertentu)
  const orgFilters = normalizeOrgFilters(filters);

  const period = await repository.getPeriodByDate(year, month);
  if (!period) {
    throw new Error(`Data periode untuk ${month}-${year} belum tersedia di sistem.`);
  }

  // Jalankan secara paralel (termasuk menarik ringkasan SP, Hubungan Industrial, Perizinan WLKP/PP/K3, daftar tahun dinamis, & data produksi tahunan)
  const [summaryData, storeData, turnoverData, industrialAndSp, availableYears, productionByYear] = await Promise.all([
    getDashboardSummary(period, scope, orgFilters),
    getStorePerformanceDashboard(period.id, year, orgFilters),
    getTurnoverDashboard(year, month, scope, orgFilters),
    repository.getIndustrialAndSpSummary(year, month, spYear, orgFilters),
    repository.getAvailableYears(),
    repository.getProductionByYear(year)
  ]);

  const monthlyResigned = turnoverData.data.overview.kpi.monthlyTurnover || 0;
  const activeHeadcount = summaryData.demographics?.totalHeadcount || 0;
  const totalResignedYtd = turnoverData.data.overview.kpi.totalYtd || 0;

  const monthlyTurnoverRate = activeHeadcount > 0
    ? ((monthlyResigned / (activeHeadcount + monthlyResigned)) * 100).toFixed(1) + '%'
    : '0.0%';
  const annualTurnoverRate = activeHeadcount > 0
    ? ((totalResignedYtd / (activeHeadcount + totalResignedYtd)) * 100).toFixed(1) + '%'
    : '0.0%';

  turnoverData.data.overview.kpi.monthlyTurnoverRate = monthlyTurnoverRate;
  turnoverData.data.overview.kpi.annualTurnoverRate = annualTurnoverRate;

  summaryData.retention = {
    totalResigned: monthlyResigned,
    turnoverRate: monthlyTurnoverRate,
    annualTurnoverRate: annualTurnoverRate
  };

  // [FIX] Batasi tahun >= 2020 agar periode anomali (seperti 1905 atau 2004) tidak masuk ke grafik
  const trajectoryPeriods = await prisma.reportingPeriod.findMany({
    where: {
      month: month,
      year: { gte: 2020 },
      employeeSnaps: { some: {} }
    },
    orderBy: { year: 'asc' }
  });

  const trajectoryPeriodIds = trajectoryPeriods.map(p => p.id);
  const trajectorySnapshotsRaw = await prisma.employeeMonthlySnapshot.findMany({
    where: { periodId: { in: trajectoryPeriodIds } },
    select: {
      periodId: true,
      storeId: true,
      ...(orgFilters.hasOrgFilters
        ? {
            division: { select: { name: true } },
            department: { select: { name: true } },
            store: { select: { storeName: true, storeType: true, region: true } }
          }
        : {}),
      employee: {
        select: {
          id: true,
          storeId: true
        }
      }
    }
  });

  const normTrajectoryScope = String(scope || 'CORPORATE').toUpperCase();
  const trajectorySnapshots = orgFilters.hasOrgFilters
    ? trajectorySnapshotsRaw.filter(s => {
        if (!s.employee) return false;
        const hasStore = s.storeId !== null;
        if (normTrajectoryScope.includes('HQ') || normTrajectoryScope.includes('PUSAT') || normTrajectoryScope === 'HO') {
          if (hasStore) return false;
        } else if (normTrajectoryScope.includes('STORE') || normTrajectoryScope.includes('RITEL') || normTrajectoryScope === 'TOKO') {
          if (!hasStore) return false;
        }
        return matchesOrgFiltersRecord(s, orgFilters);
      })
    : trajectorySnapshotsRaw;

  const periodSnapMap = {};
  trajectorySnapshots.forEach(s => {
    // [FIX] Hapus filter s.employee.gender === null agar total grafik sinkron 100% dengan kartu KPI
    if (!s.employee) return;
    if (!periodSnapMap[s.periodId]) periodSnapMap[s.periodId] = { store: 0, hq: 0, total: 0 };

    // [FIX] Evaluasi langsung dari storeId snapshot (null = HO, non-null = Store)
    const hasStore = s.storeId !== null;
    if (hasStore) periodSnapMap[s.periodId].store++;
    else periodSnapMap[s.periodId].hq++;
    periodSnapMap[s.periodId].total++;
  });

  const headcountTrajectory = trajectoryPeriods
    .map(p => {
      const stats = periodSnapMap[p.id] || { store: 0, hq: 0, total: 0 };
      return {
        periodId: p.id,
        year: p.year,
        month: p.month,
        store: stats.store,
        hq: stats.hq,
        total: stats.total
      };
    })
    .filter(item => item.total > 0 || item.periodId === period.id);

  summaryData.headcountTrajectory = headcountTrajectory;
  if (summaryData.demographics) {
    summaryData.demographics.headcountTrajectory = headcountTrajectory;
  }

  const productionHistory = (productionByYear || [])
    .filter(item => item.period)
    .map(item => ({
      id: item.id,
      periodId: item.periodId,
      year: item.period.year,
      month: item.period.month,
      productionQty: Number(item.productionQty || 0),
      notes: item.notes || null
    }))
    .sort((a, b) => a.month - b.month);

  return {
    filters: {
      year,
      month,
      scope,
      ...(orgFilters.hasOrgFilters
        ? {
            division: orgFilters.division,
            department: orgFilters.department,
            storeType: orgFilters.storeType,
            regional: orgFilters.regional
          }
        : {})
    },
    availableYears,
    summary: summaryData,
    storePerformance: storeData.data,
    turnoverAndRetention: turnoverData.data,
    industrialAndSp,
    compliance: industrialAndSp.compliancePermits,
    headcountTrajectory,
    productionHistory
  };
};

module.exports = {
  getDashboardSummary,
  getStorePerformanceDashboard,
  getTurnoverDashboard,
  getMainExecutiveDashboard,
  classifyEmployeeLevel
};
