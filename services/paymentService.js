const crypto = require('crypto');
const db = require('../config/db');
const paymentConfig = require('../config/payment');

/**
 * Generates SHA-256 signature for LetPay request
 * Formula: apiKey + merchantOrderId + amount + secretKey
 */
function generateRequestSignature(apiKey, merchantOrderId, amount, secretKey) {
  const rawString = `${apiKey}${merchantOrderId}${amount}${secretKey}`;
  return crypto.createHash('sha256').update(rawString).digest('hex');
}

/**
 * Verifies callback signature from LetPay
 * Formula: letpayTrxId + merchantOrderId + status + callbackSecret
 */
function verifyCallbackSignature(body, callbackSecret) {
  const { letpayTrxId, merchantOrderId, status, signature } = body;
  const rawCallbackStr = `${letpayTrxId}${merchantOrderId}${status}${callbackSecret}`;
  const calculatedSignature = crypto.createHash('sha256').update(rawCallbackStr).digest('hex');
  return calculatedSignature === signature;
}

/**
 * Requests a checkout URL from LetPay, or returns a mock checkout link if using sandbox mock.
 */
async function createInvoice(transactionNo, amount, planName, userEmail) {
  const config = await paymentConfig.getLetPayConfig();
  
  // Only return the local simulator if sandbox mode is active and the mock key is used
  if (config.sandboxMode && config.apiKey === 'api_key_sandbox_mock') {
    console.log(`[Payment] Using mock payment flow for order ${transactionNo}`);
    return `/payment/mock-checkout?transactionNo=${transactionNo}&amount=${amount}&planName=${encodeURIComponent(planName)}`;
  }

  // Fetch user full name from DB
  let customerName = 'Customer LetCloud';
  try {
    const userRows = await db.query('SELECT full_name FROM tbl_users WHERE email = ? LIMIT 1', [userEmail]);
    if (userRows.length > 0) {
      customerName = userRows[0].full_name;
    }
  } catch (err) {
    console.error('[Payment] Failed to query user name:', err.message);
  }

  const roundedAmount = Math.round(amount);
  const signature = generateRequestSignature(config.apiKey, transactionNo, roundedAmount, config.secretKey);

  const payload = {
    merchantOrderId: transactionNo,
    amount: roundedAmount,
    paymentMethod: 'SP', // SP is ShopeePay QRIS (standard scan)
    productDetails: `LetCloud Subscription - Plan: ${planName}`,
    customerName: customerName,
    customerEmail: userEmail,
    customerPhone: '081234567890', // fallback mock phone number
    callbackUrl: config.callbackUrl,
    returnUrl: `${config.callbackUrl.replace('/payment/callback', '/payment/status')}`
  };

  try {
    const response = await fetch(config.checkoutUrl, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        'X-LetPay-API-Key': config.apiKey,
        'X-LetPay-Signature': signature
      },
      body: JSON.stringify(payload)
    });

    const data = await response.json();
    if (data.success && data.data && data.data.invoiceUrl) {
      return data.data.invoiceUrl;
    } else {
      console.warn('LetPay Inquiry returned error details:', data);
      throw new Error(data.message || 'Payment initiation failed');
    }
  } catch (err) {
    console.error('LetPay API Connection failed:', err.message);
    throw err;
  }
}

/**
 * Polls the LetPay transaction status using LetPay Transaction ID
 */
async function checkTransactionStatus(letpayTrxId) {
  const config = await paymentConfig.getLetPayConfig();
  if (config.apiKey === 'api_key_sandbox_mock' || !config.apiKey) {
    // Return mock status paid if mock flow
    return { success: true, data: { status: 'paid' } };
  }

  try {
    const response = await fetch(`${config.baseUrl}/api/v1/payments/status/${letpayTrxId}`, {
      method: 'GET',
      headers: {
        'X-LetPay-API-Key': config.apiKey
      }
    });

    const data = await response.json();
    return data;
  } catch (err) {
    console.error('Failed to poll status from LetPay:', err.message);
    throw err;
  }
}

module.exports = {
  createInvoice,
  verifyCallbackSignature,
  checkTransactionStatus
};
