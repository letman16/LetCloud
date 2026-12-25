const express = require('express');
const router = express.Router();
const dashboardController = require('../controllers/dashboardController');
const { requireAuth } = require('../middleware/authMiddleware');

router.use(requireAuth);

router.get('/', dashboardController.index);
router.get('/switch-workspace/:id', dashboardController.switchWorkspace);
router.get('/read-notification/:id', dashboardController.readNotification);
router.post('/read-all-notifications', dashboardController.readAllNotifications);

module.exports = router;
