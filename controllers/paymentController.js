const crypto = require('crypto');
const db = require('../config/db');
const paymentService = require('../services/paymentService');
const paymentConfig = require('../config/payment');
const auditHelper = require('../helpers/auditHelper');

/**
 * Renders the mock payment checkout simulator page
 */
async function renderMockCheckout(req, res) {
  const config = await paymentConfig.getLetPayConfig();
  if (config.apiKey !== 'api_key_sandbox_mock' || !config.sandboxMode) {
    return res.status(403).send('Forbidden: Mock payment simulation is disabled in production.');
  }

  const { transactionNo, amount, planName } = req.query;
  const csrfToken = req.session.csrfToken || '';
  
  res.render('payment/mock-checkout', {
    layout: false,
    transactionNo,
    amount,
    planName,
    csrfToken
  });
}

/**
 * Endpoint to simulate LetPay webhook callback safely on local environment.
 * Signs transaction details using active callback secret key and invokes the callback webhook code directly.
 */
async function simulateCallback(req, res) {
  const config = await paymentConfig.getLetPayConfig();
  if (config.apiKey !== 'api_key_sandbox_mock' || !config.sandboxMode) {
    return res.status(403).send('Forbidden: Mock callback simulation is disabled in production.');
  }

  const { transactionNo, amount, status } = req.body;
  const paymentStatus = status === 'success' ? 'paid' : 'failed';
  const letpayTrxId = 'LP-MOCK-' + Date.now();
  
  // Calculate signature: letpayTrxId + merchantOrderId + status + callbackSecret
  const rawCallbackStr = `${letpayTrxId}${transactionNo}${paymentStatus}${config.callbackSecret}`;
  const signature = crypto.createHash('sha256').update(rawCallbackStr).digest('hex');

  // Form mock callback payload
  const mockPayload = {
    letpayTrxId: letpayTrxId,
    merchantOrderId: transactionNo,
    amount: Math.round(amount),
    feeAmount: 300,
    netAmount: Math.round(amount) - 300,
    status: paymentStatus,
    paymentMethod: 'SP',
    paidTime: new Date().toISOString(),
    signature: signature
  };

  try {
    // Process internal webhook logic directly to avoid port loopbacks
    const success = await processCallbackLogic(mockPayload);
    
    if (success) {
      res.redirect(`/payment/status?status=${status}&orderId=${transactionNo}`);
    } else {
      res.redirect(`/payment/status?status=failed&orderId=${transactionNo}`);
    }
  } catch (err) {
    console.error('Callback simulation error:', err.message);
    res.redirect(`/payment/status?status=error&message=${encodeURIComponent(err.message)}`);
  }
}

/**
 * Process LetPay payment gateway callback webhook (POST)
 */
async function processCallback(req, res) {
  const body = req.body;
  console.log('[Payment Webhook] Received callback payload:', body);

  try {
    const success = await processCallbackLogic(body);
    if (success) {
      return res.status(200).json({ success: true });
    } else {
      return res.status(400).send('Verification Failed');
    }
  } catch (err) {
    console.error('[Payment Webhook] Exception error:', err.message);
    return res.status(500).send('Internal Server Error');
  }
}

/**
 * Internal logic engine to execute payment callback updates
 */
async function processCallbackLogic(payload) {
  const { letpayTrxId, merchantOrderId, status, amount, signature, paymentMethod } = payload;
  const config = await paymentConfig.getLetPayConfig();

  // 1. Verify LetPay signature hash integrity
  const verified = paymentService.verifyCallbackSignature(payload, config.callbackSecret);
  if (!verified) {
    console.error(`[Payment Verification] Signature verification failed!`);
    return false;
  }

  // 2. Fetch transaction details
  const txRows = await db.query('SELECT * FROM tbl_transactions WHERE transaction_no = ? LIMIT 1', [merchantOrderId]);
  if (txRows.length === 0) {
    console.error(`[Payment Verification] Transaction Invoice ${merchantOrderId} not found.`);
    return false;
  }
  const transaction = txRows[0];

  if (transaction.status !== 'pending') {
    console.log(`[Payment Verification] Transaction ${merchantOrderId} has already been processed: ${transaction.status}`);
    return true;
  }

  // 3. Update database status
  if (status === 'paid') {
    // Payment Success
    await db.transaction(async (conn) => {
      // a. Mark transaction success
      await conn.execute(
        'UPDATE tbl_transactions SET status = "success", payment_method = ?, payment_gateway_ref = ?, callback_payload = ? WHERE id = ?',
        [paymentMethod || null, letpayTrxId || null, JSON.stringify(payload), transaction.id]
      );

      // b. Fetch plan details
      const [planRows] = await conn.execute('SELECT * FROM tbl_subscription_plans WHERE id = ? LIMIT 1', [transaction.plan_id]);
      const plan = planRows[0];

      // c. Upgrade Workspace parameters
      const billingEnd = new Date();
      billingEnd.setDate(billingEnd.getDate() + 30); // Extend active period by 30 days

      const workspaceType = plan.slug === 'family' ? 'family' : 'personal';
      const [userRows] = await conn.execute('SELECT full_name FROM tbl_users WHERE id = ? LIMIT 1', [transaction.user_id]);
      const ownerName = userRows.length > 0 ? userRows[0].full_name : 'User';
      const wsName = plan.slug === 'family' ? `Family Workspace - Keluarga ${ownerName}` : `Personal Workspace - ${ownerName}`;

      await conn.execute(
        'UPDATE tbl_workspaces SET plan_id = ?, type = ?, name = ?, storage_capacity = ?, billing_cycle_end = ?, status = "active" WHERE id = ?',
        [plan.id, workspaceType, wsName, plan.storage_capacity, billingEnd, transaction.workspace_id]
      );
      const targetWorkspaceId = transaction.workspace_id;

      // d. Create user notification alert
      await conn.execute(
        'INSERT INTO tbl_notifications (user_id, title, message) VALUES (?, "Pembayaran Berhasil", ?)',
        [
          transaction.user_id, 
          `Pembayaran invoice ${merchantOrderId} sukses! Workspace Anda ditingkatkan ke paket ${plan.name} (${Math.round(plan.storage_capacity/1024/1024/1024)}GB).`
        ]
      );

      // e. Log Activity
      await conn.execute(
        'INSERT INTO tbl_activity_logs (user_id, workspace_id, activity, details) VALUES (?, ?, "PaymentSuccess", ?)',
        [transaction.user_id, targetWorkspaceId, `Payment success for invoice: ${merchantOrderId}. Plan: ${plan.name}`]
      );
    });

    console.log(`[Payment Success] Workspace ID ${transaction.workspace_id} successfully upgraded/separated.`);
    return true;
  } else {
    // Payment Failed / Expired
    await db.query('UPDATE tbl_transactions SET status = "failed", callback_payload = ? WHERE id = ?', [JSON.stringify(payload), transaction.id]);
    await auditHelper.logActivity(transaction.user_id, transaction.workspace_id, 'PaymentFailed', `Payment failed or expired for invoice: ${merchantOrderId}`);
    console.log(`[Payment Failed] Invoice ${merchantOrderId} status marked failed.`);
    return true;
  }
}

/**
 * Renders status result feedback to users after checkout redirect
 */
async function renderStatus(req, res) {
  const orderId = req.query.merchantOrderId || req.query.orderId;
  const resultCode = req.query.resultCode;
  const mockStatus = req.query.status;

  const isSuccess = (resultCode === '00') || (mockStatus === 'success');
  const isFailed = (resultCode && resultCode !== '00') || (mockStatus === 'failed');

  let dbStatus = 'pending';
  try {
    if (orderId) {
      const txRows = await db.query('SELECT status FROM tbl_transactions WHERE transaction_no = ? LIMIT 1', [orderId]);
      if (txRows.length > 0) {
        dbStatus = txRows[0].status;
      }
    }
  } catch (err) {
    console.error('Error fetching transaction status for redirect:', err.message);
  }

  // Determine actual message based on database status
  let successMsg = null;
  let errorMsg = null;

  if (dbStatus === 'success') {
    successMsg = `Terima kasih! Pembayaran invoice ${orderId} berhasil diproses.`;
  } else if (dbStatus === 'pending') {
    errorMsg = `Pembayaran invoice ${orderId} belum diselesaikan (Status: PENDING). Silakan klik tombol Bayar di bawah untuk mencoba lagi.`;
  } else {
    errorMsg = `Pembayaran invoice ${orderId} gagal, dibatalkan, atau telah kadaluarsa.`;
  }

  // If user has active session, redirect straight back to subscription details with alerts
  if (req.session && req.session.user) {
    const targetUrl = orderId ? `/subscription/pay/${orderId}` : '/subscription';
    if (dbStatus === 'success') {
      req.flash('success', successMsg);
      return res.redirect(targetUrl);
    } else {
      req.flash('error', errorMsg);
      return res.redirect(targetUrl);
    }
  }

  res.render('auth/login', {
    layout: 'layouts/auth',
    title: 'Status Pembayaran',
    success_msg: successMsg,
    error_msg: errorMsg
  });
}

module.exports = {
  renderMockCheckout,
  simulateCallback,
  processCallback,
  renderStatus,
  processCallbackLogic
};
