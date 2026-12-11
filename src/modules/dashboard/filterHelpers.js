const TIMUR_KEYWORDS = [
  'SEMARANG',
  'SMG',
  'SOLO',
  'SIDOARJO',
  'JOMBANG',
  'TUBAN',
  'SALATIGA',
  'CENDRAWASIH',
  'MKS',
  'MAKASSAR'
];

const inferRegion = (storeName, dbRegion) => {
  const cleanDb = String(dbRegion || '').trim().toUpperCase();
  if (cleanDb === 'BARAT' || cleanDb === 'TIMUR') return cleanDb;
  if (cleanDb.includes('TIMUR')) return 'TIMUR';
  if (cleanDb.includes('BARAT')) return 'BARAT';
  const name = String(storeName || '').toUpperCase();
  return TIMUR_KEYWORDS.some((k) => name.includes(k)) ? 'TIMUR' : 'BARAT';
};

const inferStoreType = (storeName, dbType) => {
  const cleanDb = String(dbType || '').trim().toUpperCase();
  if (cleanDb) {
    if (cleanDb.includes('FAMILY') || cleanDb === 'FS') return 'FAMILY STORE';
    if (cleanDb.includes('SHOWROOM') || cleanDb.includes('MALL') || cleanDb === 'SR') return 'SHOWROOM';
    if (cleanDb.includes('COUNTER') || cleanDb.includes('YDS') || cleanDb.includes('DEPT')) return 'COUNTER';
    return cleanDb;
  }
  const name = String(storeName || '').toUpperCase().trim();
  if (name.startsWith('FS ') || name.startsWith('FAMILY STORE')) return 'FAMILY STORE';
  if (name.startsWith('SHOWROOM') || name.startsWith('SR ')) return 'SHOWROOM';
  return 'COUNTER';
};

const normalizeStoreTypeFilter = (raw) => {
  const val = String(raw || '').trim().toUpperCase();
  if (!val || val.includes('SEMUA')) return null;
  if (val.includes('FAMILY') || val === 'FS') return 'FAMILY STORE';
  if (val.includes('SHOWROOM') || val.includes('MALL') || val === 'SR') return 'SHOWROOM';
  if (val.includes('COUNTER') || val.includes('YDS') || val.includes('DEPT')) return 'COUNTER';
  return val;
};

const normalizeRegionalFilter = (raw) => {
  const val = String(raw || '').trim().toUpperCase();
  if (!val || val.includes('SEMUA')) return null;
  if (val.includes('BARAT')) return 'BARAT';
  if (val.includes('TIMUR')) return 'TIMUR';
  return null;
};

const normalizeTextFilter = (raw) => {
  const val = String(raw || '').split('(')[0].trim().toUpperCase();
  if (!val || val.includes('SEMUA')) return null;
  return val;
};

const normalizeOrgFilters = (filters = {}) => {
  const division = normalizeTextFilter(filters.division);
  const department = normalizeTextFilter(filters.department);
  const storeType = normalizeStoreTypeFilter(filters.storeType);
  const regional = normalizeRegionalFilter(filters.regional);
  const hasHqFilters = Boolean(division || department);
  const hasStoreFilters = Boolean(storeType || regional);
  const hasOrgFilters = hasHqFilters || hasStoreFilters;

  return {
    division,
    department,
    storeType,
    regional,
    hasHqFilters,
    hasStoreFilters,
    hasOrgFilters
  };
};

const matchesOrgFiltersRecord = (record, orgFilters) => {
  if (!orgFilters || !orgFilters.hasOrgFilters) return true;
  if (!record) return false;

  const storeObj = record.store || record.employee?.store || null;
  const hasStore = record.storeId !== undefined
    ? record.storeId !== null
    : Boolean(record.employee?.storeId || storeObj);

  if (orgFilters.division) {
    const divName = String(
      record.division?.name || record.employee?.division?.name || ''
    ).trim().toUpperCase();
    if (divName !== orgFilters.division) return false;
  }

  if (orgFilters.department) {
    const deptName = String(
      record.department?.name || record.employee?.department?.name || ''
    ).trim().toUpperCase();
    if (deptName !== orgFilters.department) return false;
  }

  if (orgFilters.storeType) {
    if (!hasStore) return false;
    const resolvedType = inferStoreType(storeObj?.storeName, storeObj?.storeType);
    if (resolvedType !== orgFilters.storeType) return false;
  }

  if (orgFilters.regional) {
    if (!hasStore) return false;
    const resolvedRegion = inferRegion(storeObj?.storeName, storeObj?.region);
    if (resolvedRegion !== orgFilters.regional) return false;
  }

  return true;
};

const matchesStoreFiltersSale = (sale, orgFilters) => {
  if (!orgFilters || !orgFilters.hasStoreFilters) return true;
  if (!sale) return false;

  const storeName = sale.store?.storeName || '';
  if (orgFilters.storeType) {
    const resolvedType = inferStoreType(storeName, sale.store?.storeType);
    if (resolvedType !== orgFilters.storeType) return false;
  }
  if (orgFilters.regional) {
    const resolvedRegion = inferRegion(storeName, sale.store?.region);
    if (resolvedRegion !== orgFilters.regional) return false;
  }
  return true;
};

module.exports = {
  inferRegion,
  inferStoreType,
  normalizeOrgFilters,
  matchesOrgFiltersRecord,
  matchesStoreFiltersSale
};
