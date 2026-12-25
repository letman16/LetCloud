const express = require('express');
const router = express.Router();
const authController = require('../controllers/authController');
const { requireGuest } = require('../middleware/authMiddleware');
const { authLimiter } = require('../middleware/rateLimiter');

// Login
router.get('/login', requireGuest, authController.renderLogin);
router.post('/login', requireGuest, authLimiter, authController.processLogin);

// Register
router.get('/register', requireGuest, authController.renderRegister);
router.post('/register', requireGuest, authLimiter, authController.processRegister);

// Forgot Password
router.get('/forgot-password', requireGuest, authController.renderForgotPassword);
router.post('/forgot-password', requireGuest, authLimiter, authController.processForgotPassword);

// Logout
router.get('/logout', authController.logout);

module.exports = router;
