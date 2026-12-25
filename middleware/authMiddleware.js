const db = require('../config/db');

/**
 * Ensures user session exists. Otherwise redirects to login.
 */
async function requireAuth(req, res, next) {
  if (req.session && req.session.user) {
    // Session is valid
    if (req.session.user.role === 'super_admin' && !req.originalUrl.startsWith('/admin') && !req.originalUrl.startsWith('/auth/logout')) {
      return res.redirect('/admin');
    }
    res.locals.user = req.session.user;
    res.locals.workspaceId = req.session.workspaceId;
    return next();
  }

  // Handle remember-me token if cookies are available
  if (req.cookies && req.cookies.remember_token) {
    try {
      const [userRows] = await db.query('SELECT * FROM tbl_users WHERE remember_token = ? LIMIT 1', [req.cookies.remember_token]);
      if (userRows && userRows.length > 0) {
        const user = userRows[0];
        // Populate session
        req.session.user = {
          id: user.id,
          email: user.email,
          fullName: user.full_name,
          role: user.role
        };
        
        // Find user's active workspace
        const wsRows = await db.query('SELECT id FROM tbl_workspaces WHERE owner_id = ? LIMIT 1', [user.id]);
        if (wsRows && wsRows.length > 0) {
          req.session.workspaceId = wsRows[0].id;
        }

        res.locals.user = req.session.user;
        res.locals.workspaceId = req.session.workspaceId;
        return next();
      }
    } catch (err) {
      console.error('Failed to resolve remember-me cookie:', err.message);
    }
  }

  // If AJAX request, return unauthorized JSON response
  if (req.xhr || req.headers.accept.indexOf('json') > -1) {
    return res.status(401).json({ error: 'Session expired. Please log in again.' });
  }

  res.redirect('/auth/login');
}

/**
 * Redirects logged in users to dashboard when trying to view guest views.
 */
function requireGuest(req, res, next) {
  if (req.session && req.session.user) {
    return res.redirect('/dashboard');
  }
  next();
}

module.exports = {
  requireAuth,
  requireGuest
};
