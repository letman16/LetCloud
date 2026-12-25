const db = require('../config/db');
const fileHelper = require('../helpers/fileHelper');

/**
 * Render Landing Page GET /
 */
async function renderLanding(req, res) {
  try {
    // Fetch active plans from the database
    const plans = await db.query('SELECT * FROM tbl_subscription_plans WHERE is_active = 1 ORDER BY price ASC');

    res.render('landing', {
      layout: false, // Landing page uses its own clean self-contained public structure
      title: 'LetCloud — Penyimpanan Cloud Pribadi dan Keluarga',
      plans,
      user: req.session.user || null,
      fileHelper
    });
  } catch (err) {
    console.error('Error rendering landing page:', err.message);
    // Fallback if DB fails: render landing page with static plans so it remains online
    const fallbackPlans = [
      { id: 1, name: 'Free', storage_capacity: 5368709120, price: 0, max_members: 1, slug: 'free', features: '["Penyimpanan 5 GB", "Penyimpanan Pribadi"]' },
      { id: 2, name: 'Basic', storage_capacity: 107374182400, price: 15000, max_members: 1, slug: 'basic', features: '["Penyimpanan 100 GB", "Penyimpanan Pribadi", "Dukungan Prioritas"]' },
      { id: 3, name: 'Family', storage_capacity: 536870912000, price: 30000, max_members: 5, slug: 'family', features: '["Penyimpanan 500 GB", "Ruang Bersama Keluarga", "Hingga 5 Anggota", "Folder Publik & Privat"]' }
    ];
    res.render('landing', {
      layout: false,
      title: 'LetCloud — Penyimpanan Cloud Pribadi dan Keluarga',
      plans: fallbackPlans,
      user: req.session.user || null,
      fileHelper
    });
  }
}

/**
 * Render Privacy Policy
 */
function renderPrivacyPolicy(req, res) {
  res.render('legal/privacy-policy', {
    layout: false,
    title: 'Kebijakan Privasi - LetCloud',
    user: req.session.user || null
  });
}

/**
 * Render Terms of Service
 */
function renderTerms(req, res) {
  res.render('legal/terms', {
    layout: false,
    title: 'Syarat dan Ketentuan - LetCloud',
    user: req.session.user || null
  });
}

/**
 * Render Refund Policy
 */
function renderRefundPolicy(req, res) {
  res.render('legal/refund', {
    layout: false,
    title: 'Kebijakan Pengembalian Dana - LetCloud',
    user: req.session.user || null
  });
}

/**
 * Render Contact Page
 */
function renderContact(req, res) {
  res.render('legal/contact', {
    layout: false,
    title: 'Hubungi Kami - LetCloud',
    user: req.session.user || null
  });
}

/**
 * Render PWA Download Page
 */
function renderDownload(req, res) {
  res.render('download', {
    layout: false,
    title: 'Download LetCloud — Aplikasi Cloud Storage Indonesia',
    user: req.session.user || null
  });
}

module.exports = {
  renderLanding,
  renderPrivacyPolicy,
  renderTerms,
  renderRefundPolicy,
  renderContact,
  renderDownload
};
