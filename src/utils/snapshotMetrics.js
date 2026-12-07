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
 * Hitung masa kerja desimal presisi (hari / 365.25) per tanggal akhir bulan periode (UTC).
 * Dibulatkan 2 desimal sesuai kolom Decimal(5,2) dengan penjaga batas bracket (<1, <=3, <=5, <=7, <=10)
 * agar pembulatan penyimpanan DB tidak pernah menggeser kategori masa kerja.
 */
const computeTenureYearsDecimal = (joinDateInput, periodYear, periodMonth) => {
  if (!joinDateInput || !periodYear || !periodMonth) return null;
  const jd = joinDateInput instanceof Date ? joinDateInput : new Date(joinDateInput);
  if (isNaN(jd.getTime())) return null;

  const refUtcMs = Date.UTC(periodYear, periodMonth, 0);
  const joinUtcMs = Date.UTC(jd.getUTCFullYear(), jd.getUTCMonth(), jd.getUTCDate());
  const rawYears = Math.max(0, (refUtcMs - joinUtcMs) / MS_PER_YEAR);

  let rounded = Number(rawYears.toFixed(2));
  if (rawYears < 1 && rounded >= 1) {
    rounded = 0.99;
  } else {
    for (const boundary of [3, 5, 7, 10]) {
      if (rawYears > boundary && rounded <= boundary) {
        rounded = Number((boundary + 0.01).toFixed(2));
        break;
      }
    }
  }

  return rounded;
};

module.exports = {
  computeCompletedAgeYears,
  computeTenureYearsDecimal
};
