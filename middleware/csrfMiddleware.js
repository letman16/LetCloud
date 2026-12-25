const crypto = require('crypto');

/**
 * Custom CSRF protection middleware.
 * Binds token to session and verifies it on mutative POST/PUT/DELETE requests.
 */
function csrfProtection(req, res, next) {
  // 1. Generate CSRF token if it doesn't exist in session
  if (!req.session.csrfToken) {
    req.session.csrfToken = crypto.randomBytes(32).toString('hex');
  }

  // 2. Share token with template engine local variables
  res.locals.csrfToken = req.session.csrfToken;

  // 3. Skip check for safe methods (GET, HEAD, OPTIONS)
  const safeMethods = ['GET', 'HEAD', 'OPTIONS'];
  if (safeMethods.includes(req.method)) {
    return next();
  }

  // 4. Check for callback paths that should bypass CSRF (like Duitku payment callback)
  if (req.path === '/payment/callback') {
    return next();
  }

  // 5. Verify token presence and correctness
  const requestToken = (req.body ? req.body._csrf : null) || 
                       req.query._csrf || 
                       req.headers['x-csrf-token'] || 
                       req.headers['x-xsrf-token'];

  if (!requestToken || requestToken !== req.session.csrfToken) {
    if (req.xhr || req.headers.accept.indexOf('json') > -1) {
      return res.status(403).json({ error: 'CSRF token validation failed.' });
    }
    return res.status(403).render('error', {
      layout: false,
      message: 'Token keamanan (CSRF) tidak valid atau sesi Anda telah kadaluarsa. Silakan kembali ke halaman sebelumnya dan muat ulang halaman.'
    });
  }

  next();
}

module.exports = csrfProtection;
