const express = require('express');
const router = express.Router();
const shareController = require('../controllers/shareController');
const { requireAuth } = require('../middleware/authMiddleware');

// === PUBLIC ROUTES (No requireAuth) ===
router.get('/view/:token', shareController.renderPublicShare);
router.post('/verify-password/:token', shareController.verifySharePassword);
router.post('/download/:token', shareController.downloadSharedFile);
router.get('/preview/:token', shareController.previewSharedFile);

// === PRIVATE ROUTES (Protected by requireAuth) ===
router.use(requireAuth);

router.get('/', shareController.index);
router.post('/create', shareController.createShareLink);
router.post('/delete', shareController.revokeShareLink);

module.exports = router;
