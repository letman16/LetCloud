const express = require('express');
const router = express.Router();
const paymentController = require('../controllers/paymentController');

// Webhook Callback (POST) - Hits from payment gateway directly, no Auth/CSRF
router.post('/callback', paymentController.processCallback);

// Mock Checkout Page (GET) - Simulates payment screen
router.get('/mock-checkout', paymentController.renderMockCheckout);

// Simulate Callback Trigger (POST)
router.post('/simulate-callback', paymentController.simulateCallback);

// Transaction Status Return (GET)
router.get('/status', paymentController.renderStatus);

module.exports = router;
