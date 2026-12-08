const MS_PER_YEAR = 1000 * 60 * 60 * 24 * 365.25;

/**
 * Hitung usia penuh (ulang tahun yang sudah lewat) per tanggal akhir bulan periode (UTC).
 * Setara dengan rumus Excel DATEDIF(TGL_LAHIR, EOMONTH(PERIODE, 0), "Y").
 */
const computeCompletedAgeYears = (birthDateInput, periodYear, periodMonth) => {
  if (!birthDateInput || !periodYear || !periodMonth) return null;
  const bd = birthDateInput instanceof Date ? birthDateInput : new Date(birthDateInput);
  if (isNaN(bd.getTime())) return null;

  const ref = new Date(Date.UTC(periodYear, periodMonth, 0));
  let age = ref.getUTCFullYear() - bd.getUTCFullYear();
  const refMonth = ref.getUTCMonth();
  const bdMonth = bd.getUTCMonth();

  if (refMonth < bdMonth || (refMonth === bdMonth && ref.getUTCDate() < bd.getUTCDate())) {
    age--;
  }

  return age > 0 ? age : null;
};

/**
 * Hitung masa kerja dalam bulan penuh per tanggal akhir bulan periode (UTC).
 * Setara dengan rumus Excel DATEDIF(TGL_MASUK, EOMONTH(PERIODE, 0), "M").
 */
const computeCompletedTenureMonths = (joinDateInput, periodYear, periodMonth) => {
  if (!joinDateInput || !periodYear || !periodMonth) return null;
  const jd = joinDateInput instanceof Date ? joinDateInput : new Date(joinDateInput);
  if (isNaN(jd.getTime())) return null;

  const ref = new Date(Date.UTC(periodYear, periodMonth, 0));
  const refUtcMs = Date.UTC(ref.getUTCFullYear(), ref.getUTCMonth(), ref.getUTCDate());
  const joinUtcMs = Date.UTC(jd.getUTCFullYear(), jd.getUTCMonth(), jd.getUTCDate());
  if (joinUtcMs > refUtcMs) return 0;

  let months =
    (ref.getUTCFullYear() - jd.getUTCFullYear()) * 12 +
    (ref.getUTCMonth() - jd.getUTCMonth());

  if (ref.getUTCDate() < jd.getUTCDate()) {
    months--;
  }

  return Math.max(0, months);
};

/**
 * Konversi masa kerja bulan penuh (DATEDIF "M") ke satuan tahun desimal 2 angka (bulan / 12)
 * untuk disimpan ke kolom snapshot tenureYears Decimal(5,2).
 * Pemetaan batas terhadap rumus HR:
 *   < 12 bln  -> 0.00..0.92 (< 1)        => <1 Tahun
 *   12..35 bln -> 1.00..2.92 (>= 1, < 3) => 1-3 Tahun
 *   36..60 bln -> 3.00..5.00 (>= 3, <=5) => 3-5 Tahun
 *   61..84 bln -> 5.08..7.00 (> 5, <=7)  => >5-7 Tahun
 *   85..120 bln-> 7.08..10.00 (> 7, <=10)=> >7-10 Tahun
 *   > 120 bln -> >= 10.08 (> 10)         => >10 Tahun
 */
const computeTenureYearsDecimal = (joinDateInput, periodYear, periodMonth) => {
  const months = computeCompletedTenureMonths(joinDateInput, periodYear, periodMonth);
  if (months === null) return null;
  return Number((months / 12).toFixed(2));
};

/**
 * Rumus legacy (hari / 365.25) hanya untuk mendeteksi & meng-upgrade nilai snapshot lama secara otomatis saat dibaca.
 */
const computeLegacyTenure36525 = (joinDateInput, periodYear, periodMonth) => {
  if (!joinDateInput || !periodYear || !periodMonth) return null;
  const jd = joinDateInput instanceof Date ? joinDateInput : new Date(joinDateInput);
  if (isNaN(jd.getTime())) return null;

  const refUtcMs = Date.UTC(periodYear, periodMonth, 0);
  const joinUtcMs = Date.UTC(jd.getUTCFullYear(), jd.getUTCMonth(), jd.getUTCDate());
  return Number(Math.max(0, (refUtcMs - joinUtcMs) / MS_PER_YEAR).toFixed(2));
};

module.exports = {
  computeCompletedAgeYears,
  computeCompletedTenureMonths,
  computeTenureYearsDecimal,
  computeLegacyTenure36525
};
