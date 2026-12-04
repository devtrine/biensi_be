const prisma = require('../../config/database');

const normalizeText = (val) => {
  if (!val) return null;
  let clean = String(val).replace(/\u00A0/g, ' ').trim().replace(/\s+/g, ' ').toUpperCase();
  if (clean === 'COMERCIAL BUSSINESS' || clean === 'COMERCIAL BUSINESS') {
    clean = 'COMMERCIAL BUSINESS';
  }
  return clean;
};

const getAllMovements = async (filters) => {
  const { page = 1, limit = 10, search, movementType } = filters;
  const skip = (page - 1) * limit;

  const where = {};
  if (movementType) where.movementType = movementType;
  if (search) {
    where.employee = {
      fullName: { contains: search, mode: 'insensitive' }
    };
  }

  const [data, total] = await Promise.all([
    prisma.employeeMovement.findMany({
      where,
      skip: parseInt(skip),
      take: parseInt(limit),
      orderBy: { movementDate: 'desc' },
      include: {
        employee: { select: { fullName: true, employeeNo: true, joinDate: true } },
        store: { select: { storeName: true, region: true } }
      }
    }),
    prisma.employeeMovement.count({ where })
  ]);

  return {
    data,
    meta: {
      total,
      page: parseInt(page),
      lastPage: Math.ceil(total / limit)
    }
  };
};

const getMovementById = async (id) => {
  return await prisma.employeeMovement.findUnique({
    where: { id },
    include: {
      employee: { select: { fullName: true, employeeNo: true, joinDate: true, status: true } },
      store: { select: { storeName: true, storeType: true, region: true } }
    }
  });
};

const createMovement = async (data) => {
  return await prisma.employeeMovement.create({ data });
};

const deleteMovement = async (id) => {
  return await prisma.employeeMovement.delete({ where: { id } });
};

const processBulkMovement = async (parsedData) => {
  let successCount = 0;
  let errorList = [];

  // Hitung kemunculan identitas di dalam file agar dedup koreksi tanggal aman terhadap kasus resign-rehire-resign
  const identityCountMap = new Map();
  for (const r of parsedData) {
    const noKey = r.employeeNo ? `NO:${String(r.employeeNo).replace(/\u00A0/g, ' ').trim().toUpperCase()}` : null;
    const nameKey = normalizeText(r.employeeName);
    const idKey = noKey || (nameKey ? `NAME:${nameKey}` : null);
    if (idKey) identityCountMap.set(idKey, (identityCountMap.get(idKey) || 0) + 1);
  }

  const claimedEmpDateKeys = new Set();
  const allKeptMovementIds = new Set();
  const keptIdsByBucket = new Map();
  const failedBuckets = new Set();

  const toUtcDateKey = (dateObj) => {
    const d = new Date(dateObj);
    return `${d.getUTCFullYear()}-${String(d.getUTCMonth() + 1).padStart(2, '0')}-${String(d.getUTCDate()).padStart(2, '0')}`;
  };

  for (const row of parsedData) {
    const prelimStoreName = normalizeText(row.storeName);
    const prelimScope = prelimStoreName && prelimStoreName !== 'TOTAL' ? 'STORE' : 'HQ';
    const prelimMoveDate = row.movementDate instanceof Date && !isNaN(row.movementDate.getTime()) ? row.movementDate : null;
    const prelimPeriodKey = prelimMoveDate
      ? `${prelimMoveDate.getUTCFullYear()}-${String(prelimMoveDate.getUTCMonth() + 1).padStart(2, '0')}`
      : null;

    try {
      const cleanEmpName = normalizeText(row.employeeName);
      if (!cleanEmpName || !prelimMoveDate) continue;

      const cleanEmpNo = row.employeeNo ? String(row.employeeNo).replace(/\u00A0/g, ' ').trim().toUpperCase() : null;
      const idKey = cleanEmpNo ? `NO:${cleanEmpNo}` : `NAME:${cleanEmpName}`;
      const isSingleOccurrenceInBatch = (identityCountMap.get(idKey) || 0) === 1;
      const moveDayKey = toUtcDateKey(prelimMoveDate);

      // 1. === AUTO-UPDATE / CREATE STORE ===
      let storeId = null;
      const cleanStoreName = prelimStoreName;
      if (cleanStoreName && cleanStoreName !== 'TOTAL') {
        let store = await prisma.store.findFirst({
          where: { storeName: { equals: cleanStoreName, mode: 'insensitive' } }
        });

        if (!store) {
          store = await prisma.store.create({
            data: {
              storeName: cleanStoreName,
              storeCode: `STR-${Date.now()}-${Math.floor(Math.random() * 1000)}`,
              region: normalizeText(row.region),
              storeType: normalizeText(row.storeType),
              asstHead: normalizeText(row.asstHead)
            }
          });
        } else {
          await prisma.store.update({
            where: { id: store.id },
            data: {
              region: normalizeText(row.region) || store.region,
              storeType: normalizeText(row.storeType) || store.storeType,
              asstHead: normalizeText(row.asstHead) || store.asstHead
            }
          });
        }
        storeId = store.id;
      }

      // 2. === AUTO-CREATE / CARI DIVISI, DEPARTEMEN & POSISI ===
      let divisionId = null;
      const cleanDivName = normalizeText(row.divisionName);
      if (cleanDivName) {
        let division = await prisma.division.findFirst({
          where: { name: { equals: cleanDivName, mode: 'insensitive' } }
        });
        if (!division) {
          division = await prisma.division.create({
            data: {
              name: cleanDivName,
              code: `DIV-${Date.now()}-${Math.floor(Math.random() * 1000)}`
            }
          });
        }
        divisionId = division.id;
      }

      let departmentId = null;
      const cleanDeptName = normalizeText(row.departmentName);
      if (cleanDeptName) {
        let department = await prisma.department.findFirst({
          where: { name: { equals: cleanDeptName, mode: 'insensitive' } }
        });
        if (!department && divisionId) {
          department = await prisma.department.create({
            data: {
              name: cleanDeptName,
              code: `DPT-${Date.now()}-${Math.floor(Math.random() * 1000)}`,
              divisionId: divisionId
            }
          });
        }
        if (department) departmentId = department.id;
      }

      let positionId = null;
      const cleanPosName = normalizeText(row.positionName);
      if (cleanPosName) {
        let position = await prisma.position.findFirst({
          where: { name: { equals: cleanPosName, mode: 'insensitive' } }
        });
        if (!position) {
          position = await prisma.position.create({
            data: {
              name: cleanPosName,
              code: `POS-${Date.now()}-${Math.floor(Math.random() * 1000)}`
            }
          });
        }
        positionId = position.id;
      }

      // 3. === CARI KARYAWAN (PRIORITAS 1: NIK, PRIORITAS 2: NAMA) & AUTO-INACTIVE ===
      let employee = null;

      if (cleanEmpNo) {
        employee = await prisma.employee.findFirst({
          where: { employeeNo: { equals: cleanEmpNo, mode: 'insensitive' } }
        });
      }
      if (!employee) {
        let candidates = await prisma.employee.findMany({
          where: { fullName: { equals: cleanEmpName, mode: 'insensitive' } }
        });

        // Antisipasi karakter non-breaking space (\u00A0) atau spasi ganda pada fullName di tabel employees
        if (candidates.length === 0 && cleanEmpName.includes(' ')) {
          const firstToken = cleanEmpName.split(' ')[0];
          if (firstToken.length >= 3) {
            const loose = await prisma.employee.findMany({
              where: { fullName: { contains: firstToken, mode: 'insensitive' } }
            });
            candidates = loose.filter(c => normalizeText(c.fullName) === cleanEmpName);
          }
        }

        const available = candidates.filter(c => !claimedEmpDateKeys.has(`${c.id}|${moveDayKey}`));

        if (available.length > 0) {
          if (row.joinDate instanceof Date && !isNaN(row.joinDate.getTime())) {
            const targetTime = row.joinDate.getTime();
            const moveTime = prelimMoveDate.getTime();
            // Prioritas 1: tanggal masuk cocok (toleransi 36 jam)
            employee = available.find(c => c.joinDate && Math.abs(new Date(c.joinDate).getTime() - targetTime) <= 36 * 3600 * 1000) || null;
            // Prioritas 2: kandidat masih ACTIVE dengan tahun masuk yang sama
            if (!employee) {
              employee = available.find(
                c => c.status === 'ACTIVE' && (!c.joinDate || new Date(c.joinDate).getUTCFullYear() === row.joinDate.getUTCFullYear())
              ) || null;
            }
            // Prioritas 3: re-upload di mana status sudah INACTIVE tetapi endDate cocok (misal joinDate dikoreksi di Excel)
            if (!employee) {
              employee = available.find(
                c => c.endDate && Math.abs(new Date(c.endDate).getTime() - moveTime) <= 36 * 3600 * 1000
              ) || null;
            }
            // Prioritas 4: kandidat bayangan EX-... tunggal dengan nama persis sama saat koreksi tanggal
            if (!employee && isSingleOccurrenceInBatch && available.length === 1 && String(available[0].employeeNo || '').startsWith('EX-')) {
              employee = available[0];
            }
          } else {
            employee = available.find(c => c.status === 'ACTIVE') || available[0];
          }
        }
      }

      const safeJoinDate = row.joinDate || new Date(Date.UTC(prelimMoveDate.getUTCFullYear(), 0, 1, 12, 0, 0));

      if (!employee) {
        const formatDate = (date) => {
          if (!date) return '00000000';
          const d = new Date(date);
          return `${d.getUTCFullYear()}${String(d.getUTCMonth() + 1).padStart(2, '0')}${String(d.getUTCDate()).padStart(2, '0')}`;
        };

        const joinStr = formatDate(safeJoinDate);
        const endStr = formatDate(prelimMoveDate);
        const randomSuffix = Math.floor(Math.random() * 1000).toString().padStart(3, '0');
        const finalNIK = cleanEmpNo || `EX-${joinStr}-${endStr}-${randomSuffix}`;

        employee = await prisma.employee.create({
          data: {
            employeeNo: finalNIK,
            fullName: cleanEmpName,
            joinDate: safeJoinDate,
            endDate: prelimMoveDate,
            status: 'INACTIVE',
            storeId: storeId,
            divisionId: divisionId,
            departmentId: departmentId,
            positionId: positionId
          }
        });
      } else {
        // ✅ OTOMATIS SET INACTIVE: Saat karyawan di Master masuk ke Bulk Turnover akhir bulan,
        // langsung matikan statusnya dan warisi relasi jabatannya!
        employee = await prisma.employee.update({
          where: { id: employee.id },
          data: {
            status: 'INACTIVE',
            endDate: prelimMoveDate,
            ...(row.joinDate instanceof Date && !isNaN(row.joinDate.getTime()) && String(employee.employeeNo || '').startsWith('EX-')
              ? { joinDate: row.joinDate }
              : {}),
            storeId: storeId || (!cleanDivName && !cleanDeptName ? employee.storeId : null),
            divisionId: employee.divisionId || divisionId,
            departmentId: employee.departmentId || departmentId,
            positionId: employee.positionId || positionId
          }
        });
      }

      claimedEmpDateKeys.add(`${employee.id}|${moveDayKey}`);

      // Pastikan baris HO (memiliki Divisi/Departemen tanpa Nama Toko) tidak mewarisi storeId nyasar
      const effectiveStoreId = storeId || (!cleanDivName && !cleanDeptName ? employee.storeId : null);
      const effectiveScope = effectiveStoreId ? 'STORE' : 'HQ';
      const bucketKey = `${effectiveScope}|${prelimPeriodKey}`;

      // 4. === SMART UPSERT LOG MOVEMENT (ANTI REDUNDAN & SINKRON KOREKSI TANGGAL) ===
      const dayStart = new Date(Date.UTC(prelimMoveDate.getUTCFullYear(), prelimMoveDate.getUTCMonth(), prelimMoveDate.getUTCDate(), 0, 0, 0));
      const dayEnd = new Date(Date.UTC(prelimMoveDate.getUTCFullYear(), prelimMoveDate.getUTCMonth(), prelimMoveDate.getUTCDate(), 23, 59, 59, 999));

      let existingMovement = await prisma.employeeMovement.findFirst({
        where: {
          employeeId: employee.id,
          movementDate: { gte: dayStart, lte: dayEnd },
          ...(allKeptMovementIds.size > 0 ? { id: { notIn: Array.from(allKeptMovementIds) } } : {})
        }
      });

      // Jika tanggal resign dikoreksi lintas bulan pada re-upload (misal dari April ke Mei), perbarui record lama agar tidak meninggalkan hantu
      if (!existingMovement && isSingleOccurrenceInBatch) {
        const windowStart = new Date(prelimMoveDate.getTime() - 120 * 86400 * 1000);
        const windowEnd = new Date(prelimMoveDate.getTime() + 120 * 86400 * 1000);
        const lowerBound = (row.joinDate instanceof Date && !isNaN(row.joinDate.getTime()) && row.joinDate > windowStart)
          ? new Date(Date.UTC(row.joinDate.getUTCFullYear(), row.joinDate.getUTCMonth(), row.joinDate.getUTCDate(), 0, 0, 0))
          : windowStart;

        existingMovement = await prisma.employeeMovement.findFirst({
          where: {
            employeeId: employee.id,
            movementType: { in: ['VOLUNTARY', 'INVOLUNTARY', 'CONTRACT_END'] },
            storeId: effectiveScope === 'STORE' ? { not: null } : null,
            movementDate: { gte: lowerBound, lte: windowEnd },
            ...(allKeptMovementIds.size > 0 ? { id: { notIn: Array.from(allKeptMovementIds) } } : {})
          },
          orderBy: { movementDate: 'desc' }
        });
      }

      const movementPayload = {
        employeeId: employee.id,
        movementType: row.movementType,
        movementDate: prelimMoveDate,
        reasonCategory: row.reason,
        storeId: effectiveStoreId,
        divisionId: divisionId || employee.divisionId,
        departmentId: departmentId || employee.departmentId
      };

      let savedMovement;
      if (existingMovement) {
        savedMovement = await prisma.employeeMovement.update({
          where: { id: existingMovement.id },
          data: movementPayload
        });
      } else {
        savedMovement = await prisma.employeeMovement.create({
          data: movementPayload
        });
      }

      allKeptMovementIds.add(savedMovement.id);
      if (!keptIdsByBucket.has(bucketKey)) keptIdsByBucket.set(bucketKey, new Set());
      keptIdsByBucket.get(bucketKey).add(savedMovement.id);

      successCount++;
    } catch (error) {
      if (prelimPeriodKey) failedBuckets.add(`${prelimScope}|${prelimPeriodKey}`);
      errorList.push(`Gagal memproses '${row.employeeName}': ${error.message}`);
    }
  }

  // 5. === REKONSILIASI PERIODE & SCOPE (BERSIHKAN BARIS SISA / DUPLIKAT LAMA SAAT RE-UPLOAD) ===
  for (const [bucketKey, keptSet] of keptIdsByBucket.entries()) {
    if (failedBuckets.has(bucketKey) || keptSet.size === 0) continue;
    const [scopeKey, periodKey] = bucketKey.split('|');
    const [yStr, mStr] = periodKey.split('-');
    const y = parseInt(yStr, 10);
    const m = parseInt(mStr, 10);
    if (!y || !m) continue;

    const monthStart = new Date(Date.UTC(y, m - 1, 1, 0, 0, 0));
    const monthEnd = new Date(Date.UTC(y, m, 0, 23, 59, 59, 999));

    await prisma.employeeMovement.deleteMany({
      where: {
        movementDate: { gte: monthStart, lte: monthEnd },
        movementType: { in: ['VOLUNTARY', 'INVOLUNTARY', 'CONTRACT_END'] },
        storeId: scopeKey === 'STORE' ? { not: null } : null,
        id: { notIn: Array.from(keptSet) }
      }
    });
  }

  return { sukses: successCount, gagal: errorList.length, errorList };
};

const getTurnoverMovements = async (startDate, endDate) => {
  return await prisma.employeeMovement.findMany({
    where: {
      movementDate: { gte: startDate, lte: endDate },
      movementType: { in: ['VOLUNTARY', 'INVOLUNTARY', 'CONTRACT_END'] }
    },
    include: {
      employee: { include: { position: true } },
      store: true,
      department: true
    }
  });
};

const getExpiringContracts = async (targetDate) => {
  return await prisma.employee.findMany({
    where: {
      endDate: { lte: targetDate, gt: new Date() },
      status: 'ACTIVE',
      baseSalary: { not: null } 
    },
    include: { store: true, position: true },
    orderBy: { endDate: 'asc' },
    take: 6
  });
};

const getActiveEmployeesCount = async () => {
  return await prisma.employee.count({
    where: { status: 'ACTIVE' }
  });
};

module.exports = {
  getAllMovements,
  getMovementById,
  createMovement,
  deleteMovement,
  processBulkMovement,
  getExpiringContracts,
  getTurnoverMovements,
  getActiveEmployeesCount
};
