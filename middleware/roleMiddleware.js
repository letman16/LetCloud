/**
 * Protects route based on user roles (e.g. 'super_admin')
 */
function requireRole(allowedRoles) {
  return (req, res, next) => {
    if (!req.session || !req.session.user) {
      return res.status(401).redirect('/auth/login');
    }

    const userRole = req.session.user.role;
    const rolesArray = Array.isArray(allowedRoles) ? allowedRoles : [allowedRoles];

    if (rolesArray.includes(userRole)) {
      return next();
    }

    // Access Denied
    if (req.xhr || req.headers.accept.indexOf('json') > -1) {
      return res.status(403).json({ error: 'Access Denied: You do not have the required permissions.' });
    }

    res.status(403).render('error', { 
      message: 'Access Denied: You do not have permission to access this page.',
      user: req.session.user
    });
  };
}

module.exports = {
  requireRole
};
