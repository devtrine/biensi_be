const fs = require('fs');
const service = require('./service');
const importService = require('./import');
const { runDryRunOrGuard } = require('../../utils/importValidator');
const { normalizeOverrideMap } = require('../../utils/employeeDedup');

const getEmployees = async (req, res) => {
  try {
    res.status(200).json({
      success: true,
      data: await service.getAllEmployees(req.query.search, req.query.status)
    });
  } catch (error) {
    res.status(400).json({ success: false, message: error.message });
  }
};

const getEmployeeById = async (req, res) => {
  try {
    res.status(200).json({ success: true, data: await service.getEmployeeById(req.params.id) });
  } catch (error) {
    res.status(404).json({ success: false, message: error.message });
  }
};

const createEmployee = async (req, res) => {
  try {
    res.status(201).json({ success: true, message: 'Karyawan ditambahkan', data: await service.createEmployee(req.body) });
  } catch (error) {
    res.status(400).json({ success: false, message: error.message });
  }
};

const updateEmployee = async (req, res) => {
  try {
    res.status(200).json({ success: true, message: 'Data karyawan diupdate', data: await service.updateEmployee(req.params.id, req.body) });
  } catch (error) {
    res.status(400).json({ success: false, message: error.message });
  }
};

const deleteEmployee = async (req, res) => {
  try {
    await service.deleteEmployee(req.params.id);
    res.status(200).json({ success: true, message: 'Data karyawan dinonaktifkan (Soft Delete)' });
  } catch (error) {
    res.status(400).json({ success: false, message: error.message });
  }
};

const importEmployees = async (req, res) => {
  try {
    if (!req.file) {
      return res.status(400).json({ success: false, message: 'File Excel tidak ditemukan' });
    }

    const guard = await runDryRunOrGuard(req, res, 'employees');
    if (guard.handled) return;

    const selectedRowOverrides = normalizeOverrideMap(
      req.body?.selectedRowOverrides ?? req.query?.selectedRowOverrides
    );
    const result = await importService.processExcelImport(
      guard.workbook || req.file.path,
      req.file.originalname,
      { selectedRowOverrides }
    );
    const mergedCount = result.duplicateEmployeeCount ?? result.mutatedEmployeeCount ?? 0;
    const mutationInfo = mergedCount > 0
      ? ` (${result.uniqueHeadcount} karyawan unik aktif; ${mergedCount} NIK digabung otomatis)`
      : '';

    res.status(200).json({
      success: true,
      message: `Import selesai. Sukses: ${result.sukses}, Gagal: ${result.gagal}${mutationInfo}`,
      data: {
        fileName: result.fileName || req.file.originalname,
        period: result.period || guard.periodPolicy?.primaryPeriod || null,
        modules: result.loggedModules || [],
        sukses: result.sukses,
        gagal: result.gagal,
        uniqueHeadcount: result.uniqueHeadcount ?? result.sukses,
        mutatedEmployeeCount: result.mutatedEmployeeCount ?? 0,
        duplicateEmployeeCount: result.duplicateEmployeeCount ?? 0,
        storeTransferCount: result.storeTransferCount ?? 0,
        sameStoreDuplicateCount: result.sameStoreDuplicateCount ?? 0
      },
      errors: result.errorList
    });
  } catch (error) {
    res.status(error.statusCode || 500).json({
      success: false,
      code: error.code || 'IMPORT_ERROR',
      message: error.message,
      details: error.details || null
    });
  } finally {
    if (req.file && fs.existsSync(req.file.path)) {
      try { fs.unlinkSync(req.file.path); } catch (e) {}
    }
  }
};

module.exports = {
  getEmployees,
  getEmployeeById,
  createEmployee,
  updateEmployee,
  deleteEmployee,
  importEmployees
};