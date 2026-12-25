const express = require('express');
const router = express.Router();

const authRoutes = require('./auth');
const dashboardRoutes = require('./dashboard');
const fileRoutes = require('./files');
const shareRoutes = require('./share');
const subscriptionRoutes = require('./subscription');
const paymentRoutes = require('./payment');
const adminRoutes = require('./admin');

const homeController = require('../controllers/homeController');

// Map Route Modules
router.use('/auth', authRoutes);
router.use('/dashboard', dashboardRoutes);
router.use('/files', fileRoutes);
router.use('/shares', shareRoutes);
router.use('/subscription', subscriptionRoutes);
router.use('/payment', paymentRoutes);
router.use('/admin', adminRoutes);

// Public pages
router.get('/', homeController.renderLanding);
router.get('/download', homeController.renderDownload);
router.get('/privacy-policy', homeController.renderPrivacyPolicy);
router.get('/terms-of-service', homeController.renderTerms);
router.get('/refund-policy', homeController.renderRefundPolicy);
router.get('/contact', homeController.renderContact);

module.exports = router;
