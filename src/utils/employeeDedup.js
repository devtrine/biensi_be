const parsePositiveNumber = (val) => {
  if (val === undefined || val === null || val === '') return null;
  if (typeof val === 'number') {
    return Number.isFinite(val) && val > 0 ? Math.round(val) : null;
  }
  const clean = String(val).replace(/[^0-9.-]+/g, '');
  if (!clean) return null;
  const num = parseFloat(clean);
  return Number.isFinite(num) && num > 0 ? Math.round(num) : null;
};

const normalizeOverrideMap = (raw) => {
  const map = new Map();
  if (!raw) return map;

  let obj = raw;
  if (typeof raw === 'string') {
    try {
      obj = JSON.parse(raw);
    } catch {
      return map;
    }
  }
  if (!obj || typeof obj !== 'object' || Array.isArray(obj)) return map;

  for (const [key, val] of Object.entries(obj)) {
    const cleanKey = String(key || '').trim().toUpperCase();
    const rowNum = Number(val);
    if (cleanKey && Number.isInteger(rowNum) && rowNum > 0) {
      map.set(cleanKey, rowNum);
    }
  }
  return map;
};

const getPreviousYearMonth = (year, month) => {
  const y = Number(year);
  const m = Number(month);
  if (m <= 1) return { year: y - 1, month: 12 };
  return { year: y, month: m - 1 };
};

const normalizeStoreKey = (storeName) => {
  const cleaned = String(storeName || '').replace(/\s+/g, ' ').trim().toUpperCase();
  return cleaned || 'HO';
};

/**
 * Mengambil lokasi toko (atau 'HO') dari snapshot bulan sebelumnya untuk kandidat NIK mutasi.
 * @param {import('@prisma/client').PrismaClient} prisma
 * @param {Map<string, Set<string>>} periodToEmpNosMap - Map<"YYYY-MM", Set<empNo>>
 * @returns {Promise<Map<string, string>>} Map<`${baseEmpNo}|${currentPeriodKey}`, normalizedStoreKey>
 */
const fetchPreviousMonthStores = async (prisma, periodToEmpNosMap) => {
  const result = new Map();
  if (!prisma || !periodToEmpNosMap || periodToEmpNosMap.size === 0) return result;

  const prevPairByCurrentKey = new Map();
  const prevPairs = [];
  const allCandidateNos = new Set();

  for (const [periodKey, empNos] of periodToEmpNosMap.entries()) {
    if (!empNos || empNos.size === 0) continue;
    const [yStr, mStr] = String(periodKey).split('-');
    const yr = parseInt(yStr, 10);
    const mo = parseInt(mStr, 10);
    if (!yr || !mo || mo < 1 || mo > 12) continue;

    const prev = getPreviousYearMonth(yr, mo);
    prevPairByCurrentKey.set(periodKey, prev);
    prevPairs.push(prev);

    for (const no of empNos) {
      const clean = String(no || '').trim().toUpperCase();
      if (!clean) continue;
      const base = clean.replace(/-(STR|HO)$/, '');
      allCandidateNos.add(clean);
      allCandidateNos.add(base);
      allCandidateNos.add(`${base}-STR`);
      allCandidateNos.add(`${base}-HO`);
    }
  }

  if (prevPairs.length === 0 || allCandidateNos.size === 0) return result;

  const uniquePrevPairs = [];
  const seenPrevPair = new Set();
  for (const p of prevPairs) {
    const k = `${p.year}-${p.month}`;
    if (!seenPrevPair.has(k)) {
      seenPrevPair.add(k);
      uniquePrevPairs.push(p);
    }
  }

  const prevPeriods = await prisma.reportingPeriod.findMany({
    where: { OR: uniquePrevPairs },
    select: { id: true, year: true, month: true }
  });
  if (prevPeriods.length === 0) return result;

  const prevPeriodById = new Map(prevPeriods.map(p => [p.id, `${p.year}-${String(p.month).padStart(2, '0')}`]));
  const currentKeysByPrevKey = new Map();
  for (const [currentKey, prev] of prevPairByCurrentKey.entries()) {
    const pk = `${prev.year}-${String(prev.month).padStart(2, '0')}`;
    if (!currentKeysByPrevKey.has(pk)) currentKeysByPrevKey.set(pk, []);
    currentKeysByPrevKey.get(pk).push(currentKey);
  }

  const prevSnapshots = await prisma.employeeMonthlySnapshot.findMany({
    where: {
      periodId: { in: prevPeriods.map(p => p.id) },
      employee: { employeeNo: { in: Array.from(allCandidateNos) } }
    },
    select: {
      periodId: true,
      storeId: true,
      store: { select: { storeName: true } },
      employee: { select: { employeeNo: true } }
    }
  });

  for (const snap of prevSnapshots) {
    const prevKey = prevPeriodById.get(snap.periodId);
    const currentKeys = currentKeysByPrevKey.get(prevKey) || [];
    const empNo = String(snap.employee?.employeeNo || '').trim().toUpperCase();
    const baseEmpNo = empNo.replace(/-(STR|HO)$/, '');
    const storeKey = snap.storeId === null ? 'HO' : normalizeStoreKey(snap.store?.storeName);

    for (const curKey of currentKeys) {
      if (empNo) result.set(`${empNo}|${curKey}`, storeKey);
      if (baseEmpNo) result.set(`${baseEmpNo}|${curKey}`, storeKey);
    }
  }

  return result;
};

/**
 * Menentukan baris aktif pemenang untuk 1 NIK yang muncul >= 2 kali dalam bulan yang sama.
 * @param {Array<{ rowNum: number, storeKey: string, salaryVal?: any }>} group
 * @param {string|null} prevStoreKey
 * @param {number|null} overrideRowNum
 */
const resolveDuplicateGroup = (group, prevStoreKey = null, overrideRowNum = null) => {
  const distinctStores = new Set(group.map(g => g.storeKey || 'HO'));
  const kind = distinctStores.size >= 2 ? 'STORE_TRANSFER' : 'SAME_STORE_DUPLICATE';

  let winnerIdx = group.length - 1;
  let selectionReason = 'LAST_ROW';

  const matchedOverrideIdx =
    overrideRowNum !== null && overrideRowNum !== undefined
      ? group.findIndex(g => Number(g.rowNum) === Number(overrideRowNum))
      : -1;

  if (matchedOverrideIdx !== -1) {
    winnerIdx = matchedOverrideIdx;
    selectionReason = 'USER_SELECTED';
  } else if (kind === 'STORE_TRANSFER' && prevStoreKey) {
    let diffIdx = -1;
    for (let i = group.length - 1; i >= 0; i--) {
      if ((group[i].storeKey || 'HO') !== prevStoreKey) {
        diffIdx = i;
        break;
      }
    }
    if (diffIdx !== -1) {
      winnerIdx = diffIdx;
      selectionReason = 'PREV_MONTH_HISTORY';
    }
  }

  let effectiveSalary = parsePositiveNumber(group[winnerIdx]?.salaryVal);
  if (effectiveSalary === null) {
    for (let i = group.length - 1; i >= 0; i--) {
      const candidate = parsePositiveNumber(group[i]?.salaryVal);
      if (candidate !== null) {
        effectiveSalary = candidate;
        break;
      }
    }
  }

  return {
    winnerIdx,
    winner: group[winnerIdx],
    kind,
    selectionReason,
    previousMonthStore: prevStoreKey || null,
    effectiveSalary
  };
};

module.exports = {
  parsePositiveNumber,
  normalizeOverrideMap,
  fetchPreviousMonthStores,
  resolveDuplicateGroup
};
