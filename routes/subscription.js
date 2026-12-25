const express = require('express');
const router = express.Router();
const subscriptionController = require('../controllers/subscriptionController');
const { requireAuth } = require('../middleware/authMiddleware');

router.use(requireAuth);

router.get('/', subscriptionController.index);
router.post('/invite-member', subscriptionController.inviteFamilyMember);
router.post('/remove-member', subscriptionController.removeFamilyMember);
router.post('/respond-invitation', subscriptionController.respondInvitation);
router.post('/checkout', subscriptionController.checkout);
router.get('/pay/:transactionNo', subscriptionController.showTransactionDetail);
router.post('/pay/:transactionNo', subscriptionController.payPendingTransaction);

module.exports = router;
