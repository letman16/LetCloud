const express = require('express');
const router = express.Router();
const adminController = require('../controllers/adminController');
const { requireAuth } = require('../middleware/authMiddleware');
const { requireRole } = require('../middleware/roleMiddleware');

// Force both auth session and super admin role checks
router.use(requireAuth);
router.use(requireRole('super_admin'));

// Stats dashboard
router.get('/', adminController.index);

// Users management
router.get('/users', adminController.listUsers);
router.post('/users/create', adminController.createUser);
router.post('/users/update', adminController.updateUser);
// router.post('/users/update-role', adminController.updateUserRole);
router.post('/users/delete', adminController.deleteUser);

// Workspaces management
router.get('/workspaces', adminController.listWorkspaces);
router.post('/workspaces/update-status', adminController.updateWorkspaceStatus);
router.post('/workspaces/update-plan', adminController.updateWorkspacePlan);

// Plans management
router.get('/plans', adminController.listPlans);
router.post('/plans/create', adminController.createPlan);
router.post('/plans/update', adminController.updatePlan);
router.post('/plans/delete', adminController.deletePlan);

// Transactions management
router.get('/transactions', adminController.listTransactions);
router.post('/transactions/update-status', adminController.updateTransactionStatus);

// Settings
router.get('/settings', adminController.renderSettings);
router.post('/settings/update-storage', adminController.updateStorageSettings);
router.post('/settings/update-payment', adminController.updatePaymentSettings);
router.post('/settings/toggle-maintenance', adminController.toggleMaintenanceMode);

// Logs audit
router.get('/logs', adminController.listLogs);

module.exports = router;
