require('dotenv').config();
const prisma = require('../src/config/database');
const {
  computeCompletedAgeYears,
  computeTenureYearsDecimal
} = require('../src/utils/snapshotMetrics');

const STORE_SPECS = [
  // BARAT — FAMILY STORE (3 stores, 36 HC, Rp 6.30M)
  { storeCode: 'SEED-STR-01', storeName: 'FS KEPATIHAN BANDUNG', storeType: 'FAMILY STORE', region: 'BARAT', hc: 12, netSales: 2400000000, targetSales: 2200000000 },
  { storeCode: 'SEED-STR-02', storeName: 'FS MARGOCITY DEPOK', storeType: 'FAMILY STORE', region: 'BARAT', hc: 12, netSales: 2100000000, targetSales: 2000000000 },
  { storeCode: 'SEED-STR-03', storeName: 'FS GARUT', storeType: 'FAMILY STORE', region: 'BARAT', hc: 12, netSales: 1800000000, targetSales: 1750000000 },
  // TIMUR — FAMILY STORE (2 stores, 20 HC, Rp 3.40M)
  { storeCode: 'SEED-STR-04', storeName: 'FS SURABAYA TUNJUNGAN', storeType: 'FAMILY STORE', region: 'TIMUR', hc: 10, netSales: 1900000000, targetSales: 1800000000 },
  { storeCode: 'SEED-STR-05', storeName: 'FS SOLO GRAND MALL', storeType: 'FAMILY STORE', region: 'TIMUR', hc: 10, netSales: 1500000000, targetSales: 1450000000 },
  // BARAT — SHOWROOM (2 stores, 20 HC, Rp 3.60M)
  { storeCode: 'SEED-STR-06', storeName: 'SHOWROOM PVJ MALL', storeType: 'SHOWROOM', region: 'BARAT', hc: 10, netSales: 1600000000, targetSales: 1500000000 },
  { storeCode: 'SEED-STR-07', storeName: 'SHOWROOM GRAND INDONESIA', storeType: 'SHOWROOM', region: 'BARAT', hc: 10, netSales: 2000000000, targetSales: 1900000000 },
  // TIMUR — SHOWROOM (2 stores, 18 HC, Rp 2.60M)
  { storeCode: 'SEED-STR-08', storeName: 'SHOWROOM PAKUWON MALL', storeType: 'SHOWROOM', region: 'TIMUR', hc: 9, netSales: 1400000000, targetSales: 1350000000 },
  { storeCode: 'SEED-STR-09', storeName: 'SHOWROOM TSM MAKASSAR', storeType: 'SHOWROOM', region: 'TIMUR', hc: 9, netSales: 1200000000, targetSales: 1250000000 },
  // BARAT — COUNTER (2 stores, 18 HC, Rp 1.80M)
  { storeCode: 'SEED-STR-10', storeName: 'COUNTER YDS BANDUNG', storeType: 'COUNTER', region: 'BARAT', hc: 9, netSales: 950000000, targetSales: 900000000 },
  { storeCode: 'SEED-STR-11', storeName: 'COUNTER YDS CIREBON', storeType: 'COUNTER', region: 'BARAT', hc: 9, netSales: 850000000, targetSales: 820000000 },
  // TIMUR — COUNTER (1 store, 8 HC, Rp 0.75M)
  { storeCode: 'SEED-STR-12', storeName: 'COUNTER YDS SEMARANG', storeType: 'COUNTER', region: 'TIMUR', hc: 8, netSales: 750000000, targetSales: 720000000 }
];

const POSITION_SPECS = [
  { code: 'SEED-POS-SL', name: 'Store Leader', employeeLevel: 'STORE LEADER', salary: 7500000 },
  { code: 'SEED-POS-ASL', name: 'Asst Store Leader', employeeLevel: 'ASST STORE LEADER', salary: 6200000 },
  { code: 'SEED-POS-KSR', name: 'Kasir', employeeLevel: 'KASIR', salary: 4800000 },
  { code: 'SEED-POS-VM', name: 'Vm Store', employeeLevel: 'VM STORE', salary: 5200000 },
  { code: 'SEED-POS-SA', name: 'Sales Advisor', employeeLevel: 'SALES ADVISOR', salary: 4500000 }
];

const ensurePeriod = async (year, month) => {
  const periodStart = new Date(Date.UTC(year, month - 1, 1));
  const periodEnd = new Date(Date.UTC(year, month, 0));
  return await prisma.reportingPeriod.upsert({
    where: { year_month: { year, month } },
    update: {},
    create: { year, month, periodStart, periodEnd }
  });
};

async function main() {
  console.log('🌱 Memulai seed data uji Store (120 Karyawan, 12 Store, Sales, Turnover, SP)...');

  const period202502 = await ensurePeriod(2025, 2);
  const period202402 = await ensurePeriod(2024, 2);

  // 1. Upsert 5 Store Positions
  const posByCode = {};
  for (const spec of POSITION_SPECS) {
    const pos = await prisma.position.upsert({
      where: { code: spec.code },
      update: { name: spec.name, employeeLevel: spec.employeeLevel },
      create: { code: spec.code, name: spec.name, employeeLevel: spec.employeeLevel }
    });
    posByCode[spec.code] = { ...pos, salary: spec.salary };
  }

  // 2. Upsert 12 Stores & SalesMonthly 2025-02
  const storeRecords = [];
  for (const spec of STORE_SPECS) {
    const store = await prisma.store.upsert({
      where: { storeCode: spec.storeCode },
      update: {
        storeName: spec.storeName,
        storeType: spec.storeType,
        region: spec.region,
        isActive: true
      },
      create: {
        storeCode: spec.storeCode,
        storeName: spec.storeName,
        storeType: spec.storeType,
        region: spec.region,
        isActive: true
      }
    });

    await prisma.salesMonthly.upsert({
      where: {
        periodId_storeId: {
          periodId: period202502.id,
          storeId: store.id
        }
      },
      update: {
        netSales: spec.netSales,
        targetSales: spec.targetSales,
        salesQty: Math.round(spec.netSales / 150000)
      },
      create: {
        periodId: period202502.id,
        storeId: store.id,
        netSales: spec.netSales,
        targetSales: spec.targetSales,
        salesQty: Math.round(spec.netSales / 150000)
      }
    });

    storeRecords.push({ store, spec });
  }

  // 3. Upsert 120 Store Employees & Snapshots (2025-02 + eligible 2024-02)
  const seededEmployees = [];
  let empIndex = 1;
  const joinCutoff2024 = new Date('2024-02-01T00:00:00.000Z');

  for (const { store, spec } of storeRecords) {
    for (let i = 0; i < spec.hc; i++) {
      const empNo = `SEED-ST-${String(empIndex).padStart(3, '0')}`;
      const posSpec =
        i === 0 ? POSITION_SPECS[0]
          : i === 1 ? POSITION_SPECS[1]
            : i === 2 ? POSITION_SPECS[2]
              : i === 3 ? POSITION_SPECS[3]
                : POSITION_SPECS[4];
      const pos = posByCode[posSpec.code];

      const gender = empIndex % 3 === 0 ? 'LAKI-LAKI' : 'PEREMPUAN';
      const ageTarget = 21 + (empIndex % 18); // usia 21..38
      const birthYear = 2025 - ageTarget;
      const birthMonth = ((empIndex * 3) % 12) + 1;
      const birthDay = ((empIndex * 5) % 27) + 1;
      const birthDate = new Date(Date.UTC(birthYear, birthMonth - 1, birthDay));

      // Sebagian masuk 2019-2023 (masuk snapshot 2024-02 & 2025-02), sisanya pertengahan 2024 (hanya 2025-02)
      const joinYearsAgo = (empIndex % 6) + 0.5;
      const joinDate = joinYearsAgo >= 1.5
        ? new Date(Date.UTC(2025 - Math.floor(joinYearsAgo), (empIndex % 12), 10))
        : new Date(Date.UTC(2024, 6 + (empIndex % 5), 10));

      const employmentType = i < 3 || empIndex % 4 === 0 ? 'TETAP' : 'KONTRAK';
      const bpjsKet = empIndex % 20 !== 0;
      const bpjsKes = empIndex % 18 !== 0;
      const salary = pos.salary + ((empIndex % 4) * 150000);

      const emp = await prisma.employee.upsert({
        where: { employeeNo: empNo },
        update: {
          fullName: `KARYAWAN STORE ${String(empIndex).padStart(3, '0')}`,
          gender,
          birthDate,
          divisionId: null,
          departmentId: null,
          positionId: pos.id,
          storeId: store.id,
          employmentType,
          joinDate,
          status: 'ACTIVE',
          bpjsKetenagakerjaan: bpjsKet,
          bpjsKesehatan: bpjsKes,
          baseSalary: salary
        },
        create: {
          employeeNo: empNo,
          fullName: `KARYAWAN STORE ${String(empIndex).padStart(3, '0')}`,
          gender,
          birthDate,
          divisionId: null,
          departmentId: null,
          positionId: pos.id,
          storeId: store.id,
          employmentType,
          joinDate,
          status: 'ACTIVE',
          bpjsKetenagakerjaan: bpjsKet,
          bpjsKesehatan: bpjsKes,
          baseSalary: salary
        }
      });

      const age2025 = computeCompletedAgeYears(birthDate, 2025, 2);
      const ten2025 = computeTenureYearsDecimal(joinDate, 2025, 2);

      await prisma.employeeMonthlySnapshot.upsert({
        where: {
          periodId_employeeId: {
            periodId: period202502.id,
            employeeId: emp.id
          }
        },
        update: {
          divisionId: null,
          departmentId: null,
          positionId: pos.id,
          storeId: store.id,
          gender,
          employeeLevel: posSpec.employeeLevel,
          employmentType,
          ageYears: age2025,
          tenureYears: ten2025,
          employmentStatus: 'ACTIVE',
          bpjsKetenagakerjaan: bpjsKet,
          bpjsKesehatan: bpjsKes,
          budgetLabourCost: salary,
          actualLabourCost: salary
        },
        create: {
          periodId: period202502.id,
          employeeId: emp.id,
          divisionId: null,
          departmentId: null,
          positionId: pos.id,
          storeId: store.id,
          gender,
          employeeLevel: posSpec.employeeLevel,
          employmentType,
          ageYears: age2025,
          tenureYears: ten2025,
          employmentStatus: 'ACTIVE',
          bpjsKetenagakerjaan: bpjsKet,
          bpjsKesehatan: bpjsKes,
          budgetLabourCost: salary,
          actualLabourCost: salary
        }
      });

      if (joinDate <= joinCutoff2024) {
        const age2024 = computeCompletedAgeYears(birthDate, 2024, 2);
        const ten2024 = computeTenureYearsDecimal(joinDate, 2024, 2);
        await prisma.employeeMonthlySnapshot.upsert({
          where: {
            periodId_employeeId: {
              periodId: period202402.id,
              employeeId: emp.id
            }
          },
          update: {
            divisionId: null,
            departmentId: null,
            positionId: pos.id,
            storeId: store.id,
            gender,
            employeeLevel: posSpec.employeeLevel,
            employmentType,
            ageYears: age2024,
            tenureYears: ten2024,
            employmentStatus: 'ACTIVE',
            bpjsKetenagakerjaan: bpjsKet,
            bpjsKesehatan: bpjsKes,
            budgetLabourCost: salary,
            actualLabourCost: salary
          },
          create: {
            periodId: period202402.id,
            employeeId: emp.id,
            divisionId: null,
            departmentId: null,
            positionId: pos.id,
            storeId: store.id,
            gender,
            employeeLevel: posSpec.employeeLevel,
            employmentType,
            ageYears: age2024,
            tenureYears: ten2024,
            employmentStatus: 'ACTIVE',
            bpjsKetenagakerjaan: bpjsKet,
            bpjsKesehatan: bpjsKes,
            budgetLabourCost: salary,
            actualLabourCost: salary
          }
        });
      }

      seededEmployees.push({ emp, store, spec });
      empIndex++;
    }
  }

  // 4. Clean & Seed 6 Turnover Movements for 2025-02 across store types & regions
  const seededEmpIds = seededEmployees.map(x => x.emp.id);
  await prisma.employeeMovement.deleteMany({
    where: {
      employeeId: { in: seededEmpIds },
      movementDate: {
        gte: new Date('2025-02-01T00:00:00.000Z'),
        lte: new Date('2025-02-28T23:59:59.999Z')
      }
    }
  });

  const pickByStoreCode = (code) => seededEmployees.find(x => x.spec.storeCode === code);
  const turnoverSpecs = [
    { target: pickByStoreCode('SEED-STR-01'), type: 'VOLUNTARY', reason: 'RESIGNATION', day: 5 },
    { target: pickByStoreCode('SEED-STR-04'), type: 'VOLUNTARY', reason: 'PINDAH DOMISILI', day: 8 },
    { target: pickByStoreCode('SEED-STR-06'), type: 'INVOLUNTARY', reason: 'HABIS KONTRAK', day: 12 },
    { target: pickByStoreCode('SEED-STR-08'), type: 'VOLUNTARY', reason: 'RESIGNATION', day: 15 },
    { target: pickByStoreCode('SEED-STR-10'), type: 'INVOLUNTARY', reason: 'KINERJA', day: 19 },
    { target: pickByStoreCode('SEED-STR-12'), type: 'VOLUNTARY', reason: 'RESIGNATION', day: 22 }
  ];

  for (const t of turnoverSpecs) {
    if (!t.target) continue;
    await prisma.employeeMovement.create({
      data: {
        employeeId: t.target.emp.id,
        storeId: t.target.store.id,
        movementType: t.type,
        movementDate: new Date(Date.UTC(2025, 1, t.day)),
        reasonCategory: t.reason,
        reasonDetail: `Seed turnover store ${t.target.spec.storeName}`,
        clearanceStatus: 'Completed'
      }
    });
  }

  // 5. Clean & Seed 4 DisciplinaryCase (SP) for 2025-02
  const spRefs = ['SEED-SP-01', 'SEED-SP-02', 'SEED-SP-03', 'SEED-SP-04'];
  await prisma.disciplinaryCase.deleteMany({
    where: { referenceNo: { in: spRefs } }
  });

  const spSpecs = [
    { ref: 'SEED-SP-01', target: pickByStoreCode('SEED-STR-01'), disc: 'SP 1', cat: 'Tata Tertib' },
    { ref: 'SEED-SP-02', target: pickByStoreCode('SEED-STR-04'), disc: 'SP 2', cat: 'Tata Tertib' },
    { ref: 'SEED-SP-03', target: pickByStoreCode('SEED-STR-06'), disc: 'SP 1', cat: 'Non Tata Tertib' },
    { ref: 'SEED-SP-04', target: pickByStoreCode('SEED-STR-12'), disc: 'SP 1', cat: 'Tata Tertib' }
  ];

  for (const s of spSpecs) {
    if (!s.target) continue;
    await prisma.disciplinaryCase.create({
      data: {
        employeeId: s.target.emp.id,
        storeId: s.target.store.id,
        referenceNo: s.ref,
        disciplineType: s.disc,
        category: s.cat,
        startDate: new Date('2025-02-10T00:00:00.000Z'),
        endDate: new Date('2025-08-10T00:00:00.000Z'),
        status: 'AKTIF',
        remark: `Seed SP Store ${s.target.spec.storeName}`
      }
    });
  }

  const totalStoreSnap2025 = await prisma.employeeMonthlySnapshot.count({
    where: { periodId: period202502.id, storeId: { not: null } }
  });
  const totalSales2025 = await prisma.salesMonthly.count({
    where: { periodId: period202502.id }
  });

  console.log(`✅ Seed selesai! Total Store Snapshots (2025-02): ${totalStoreSnap2025}, Total Sales Records: ${totalSales2025}`);
}

main()
  .catch((err) => {
    console.error('❌ Seed gagal:', err);
    process.exit(1);
  })
  .finally(async () => {
    await prisma.$disconnect();
  });
