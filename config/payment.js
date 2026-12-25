const db = require('./db');

/**
 * Retrieves the LetPay payment configuration from database or env.
 * Dynamic database values configured by the Super Admin take precedence unless they are default sandbox placeholders.
 */
async function getLetPayConfig() {
  try {
    const settings = await db.query('SELECT key_name, value_data FROM tbl_system_settings WHERE key_name LIKE "letpay_%"');
    
    // Parse key-value map
    const map = {};
    settings.forEach(row => {
      map[row.key_name] = row.value_data;
    });

    const apiKey = (map['letpay_api_key'] && map['letpay_api_key'] !== 'api_key_sandbox_mock')
      ? map['letpay_api_key']
      : (process.env.LETPAY_API_KEY || 'api_key_sandbox_mock');

    const secretKey = (map['letpay_secret_key'] && map['letpay_secret_key'] !== 'secret_key_sandbox_mock')
      ? map['letpay_secret_key']
      : (process.env.LETPAY_SECRET_KEY || 'secret_key_sandbox_mock');

    const callbackSecret = (map['letpay_callback_secret'] && map['letpay_callback_secret'] !== 'callback_secret_sandbox_mock')
      ? map['letpay_callback_secret']
      : (process.env.LETPAY_CALLBACK_SECRET || 'callback_secret_sandbox_mock');

    const sandboxMode = (map['letpay_sandbox_mode'] !== undefined && map['letpay_sandbox_mode'] !== '')
      ? (map['letpay_sandbox_mode'] === '1' || map['letpay_sandbox_mode'] === 'true')
      : (process.env.LETPAY_SANDBOX_MODE === 'true');

    const callbackUrl = (map['letpay_callback_url'] && map['letpay_callback_url'] !== '')
      ? map['letpay_callback_url']
      : (process.env.LETPAY_CALLBACK_URL || 'http://localhost:3004/payment/callback');

    const baseUrl = (map['letpay_base_url'] && map['letpay_base_url'] !== '')
      ? map['letpay_base_url']
      : (process.env.LETPAY_BASE_URL || 'https://letpay.hk1m.com');

    return {
      apiKey,
      secretKey,
      callbackSecret,
      sandboxMode,
      callbackUrl,
      baseUrl,
      get checkoutUrl() {
        return `${this.baseUrl}/api/v1/payments/create`;
      }
    };
  } catch (err) {
    console.error('Failed to load LetPay configurations from database, using env fallbacks:', err.message);
    return {
      apiKey: process.env.LETPAY_API_KEY || 'api_key_sandbox_mock',
      secretKey: process.env.LETPAY_SECRET_KEY || 'secret_key_sandbox_mock',
      callbackSecret: process.env.LETPAY_CALLBACK_SECRET || 'callback_secret_sandbox_mock',
      sandboxMode: process.env.LETPAY_SANDBOX_MODE === 'true',
      callbackUrl: process.env.LETPAY_CALLBACK_URL || 'http://localhost:3004/payment/callback',
      baseUrl: process.env.LETPAY_BASE_URL || 'https://letpay.hk1m.com',
      get checkoutUrl() {
        return `${this.baseUrl}/api/v1/payments/create`;
      }
    };
  }
}

module.exports = {
  getLetPayConfig,
  getDuitkuConfig: getLetPayConfig
};
