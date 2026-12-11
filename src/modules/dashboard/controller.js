const service = require('./service');
const { isSuperAdminRole } = require('../../middleware/auth');
const { buildDashboardExcelBuffer, buildDashboardPdfBuffer } = require('../../utils/dashboardExport');

// hak akses via controller karena di kompres jadi 1 endpoint
const REDACTION_MAP = {
  productivity: [
    'productionHistory',
    'summary.productivity.productionProductivity',
    'summary.productivity.totalSales',
    'summary.productivity.revenuePerFte',
    'summary.productivity.totalBudgetCost',
    'summary.productivity.totalActualCost',
    'summary.productivity.labourCostRatio',
    'summary.productivity.payrollMultiplier',
    'summary.productivity.avgEmploymentCost',
    'summary.productivity.costByDivision',
    'summary.productivity.costByDepartment',
    'summary.productivity.costByEmploymentType',
    'summary.scopeBreakdown.*.budgetBreakdown',
    'summary.scopeBreakdown.*.productivity.revenuePerFte',
    'summary.scopeBreakdown.*.productivity.budgetCost',
    'summary.scopeBreakdown.*.productivity.actualCost',
    'summary.scopeBreakdown.*.productivity.labourCostRatio',
    'summary.scopeBreakdown.*.productivity.payrollMultiplier',
    'summary.scopeBreakdown.*.productivity.avgEmploymentCost',
    'storePerformance.overview',
    'storePerformance.costRatioByStoreType',
    'storePerformance.storeLeaderboard.*.netSales',
    'storePerformance.storeLeaderboard.*.targetSales',
    'storePerformance.storeLeaderboard.*.achievement',
    'storePerformance.storeLeaderboard.*.revenuePerFte',
    'storePerformance.storeLeaderboard.*.labourCost',
    'storePerformance.storeLeaderboard.*.labourCostRatio'
  ],
  turnover: [
    'turnoverAndRetention',
    'summary.retention'
  ],
  disciplinary: [
    'industrialAndSp.storeSp',
    'industrialAndSp.hqSp',
    'industrialAndSp.corporateSp',
    'industrialAndSp.totalSpIssued',
    'industrialAndSp.allTimeSp',
    'industrialAndSp.byYear'
  ],
  attendance: [
    'summary.attendance',
    'summary.attendanceByScope'
  ],
  // Dipisah sesuai checkbox di FE
  industrialRelation: [
    'industrialAndSp.disputes'
  ],
  compliance: [
    'compliance',
    'industrialAndSp.compliancePermits'
  ],
  recruitment: [
    'recruitment'
  ],
  employees: [
    'headcountTrajectory',
    'summary.headcountTrajectory',
    'summary.demographics.headcountTrajectory',
    'summary.demographics.totalHeadcount',
    'summary.demographics.hqHeadcount',
    'summary.demographics.storeHeadcount',
    'summary.demographics.avgAgeAtPeriod',
    'summary.demographics.avgTenureYears',
    'summary.demographics.leaderToStaffRatio',
    'summary.demographics.distribution',
    'summary.scopeBreakdown.*.headcount',
    'summary.scopeBreakdown.*.avgAge',
    'summary.scopeBreakdown.*.avgTenure',
    'summary.scopeBreakdown.*.leaderToStaffRatio',
    'summary.scopeBreakdown.*.bpjs',
    'summary.scopeBreakdown.*.byGender',
    'summary.scopeBreakdown.*.byAgeBracket',
    'summary.scopeBreakdown.*.byTenureBracket',
    'summary.scopeBreakdown.*.byLevelStandard',
    'summary.scopeBreakdown.*.byEmployeeLevel',
    'summary.scopeBreakdown.*.byEmployeeLevel14',
    'summary.scopeBreakdown.*.byEmploymentStandard',
    'summary.scopeBreakdown.*.byPositionGroup',
    'industrialAndSp.overdueContracts'
  ]
};
// ==============================================================================

// Helper rekursif untuk menghapus properti berdasarkan path (mendukung wildcard '*')
const deletePropertyByPath = (target, pathParts) => {
  if (!target || typeof target !== 'object' || pathParts.length === 0) return;

  const [currentKey, ...restKeys] = pathParts;

  if (currentKey === '*') {
    if (Array.isArray(target)) {
      target.forEach(item => deletePropertyByPath(item, restKeys));
    } else {
      Object.values(target).forEach(val => deletePropertyByPath(val, restKeys));
    }
    return;
  }

  if (restKeys.length === 0) {
    delete target[currentKey];
  } else if (target[currentKey] !== undefined) {
    deletePropertyByPath(target[currentKey], restKeys);
  }
};

const buildAuthorizedDashboardData = async (req) => {
  const filters = {
    year: req.query.year,
    month: req.query.month,
    scope: req.query.scope,
    spYear: req.query.spYear,
    division: req.query.division,
    department: req.query.department,
    storeType: req.query.storeType,
    regional: req.query.regional
  };

  // 1. Ambil data utuh dari service
  const data = await service.getMainExecutiveDashboard(filters);

  // 2. Identifikasi Role & Permissions dari req.user (hasil middleware auth)
  const permissions = req.user?.permissions || {};
  const modulesPerm = permissions.modules || permissions;
  const accessLevel = String(permissions.accessLevel || 'RESTRICTED_READ').toUpperCase();
  const isSuperAdmin = isSuperAdminRole(req.user?.roleId, req.user?.roleName);

  // 3. Jalankan Redaction Map secara dinamis
  if (!isSuperAdmin) {
    for (const [moduleName, pathsToDelete] of Object.entries(REDACTION_MAP)) {
      const modConfig = modulesPerm[moduleName];
      const canView = modConfig && typeof modConfig === 'object'
        ? Boolean(modConfig.view || modConfig.lihat || modConfig.read)
        : accessLevel === 'READ_WRITE' || accessLevel === 'READ';

      if (!canView) {
        pathsToDelete.forEach(path => {
          deletePropertyByPath(data, path.split('.'));
        });
      }
    }
  }

  return data;
};

const getSummary = async (req, res) => {
  try {
    const data = await buildAuthorizedDashboardData(req);
    res.status(200).json({
      success: true,
      message: 'Executive Dashboard berhasil dimuat',
      data
    });
  } catch (error) {
    res.status(500).json({
      success: false,
      message: error.message
    });
  }
};

const exportDashboard = async (req, res) => {
  try {
    const format = String(req.query.format || 'xlsx').trim().toLowerCase();
    if (format !== 'xlsx' && format !== 'pdf') {
      return res.status(400).json({
        success: false,
        message: 'Format export tidak didukung. Gunakan format=xlsx atau format=pdf.'
      });
    }

    const data = await buildAuthorizedDashboardData(req);
    const yr = data.filters?.year || req.query.year || new Date().getFullYear();
    const mo = String(data.filters?.month || req.query.month || (new Date().getMonth() + 1)).padStart(2, '0');
    const sc = String(data.filters?.scope || req.query.scope || 'Corporate').replace(/[^a-zA-Z0-9_-]/g, '');
    const baseName = `HR_Dashboard_Report_${yr}-${mo}_${sc}`;

    if (format === 'pdf') {
      const pdfBuffer = await buildDashboardPdfBuffer(data);
      res.setHeader('Content-Type', 'application/pdf');
      res.setHeader('Content-Disposition', `attachment; filename="${baseName}.pdf"`);
      return res.status(200).send(pdfBuffer);
    }

    const excelBuffer = await buildDashboardExcelBuffer(data);
    res.setHeader('Content-Type', 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet');
    res.setHeader('Content-Disposition', `attachment; filename="${baseName}.xlsx"`);
    return res.status(200).send(excelBuffer);
  } catch (error) {
    return res.status(500).json({
      success: false,
      message: error.message
    });
  }
};

module.exports = {
  getSummary,
  exportDashboard
};