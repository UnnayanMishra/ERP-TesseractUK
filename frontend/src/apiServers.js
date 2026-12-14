// Production API servers, in order of preference. The website talks to the
// first one; if it cannot be reached (network error, or 502/503/504 from
// Render), the tab switches to the next one for the rest of its session.
//
// Kept in the repo, not only in Vercel settings, so the code itself says
// where production lives. Override at build time with VITE_API_URLS
// (comma-separated), e.g. for a staging build.
//
// All servers must share DATABASE_URL and SECRET_KEY, allow the website in
// CORS_ORIGINS, and have their Google callback registered in Google Cloud.
export const PRODUCTION_API_URLS = [
  // Singapore, next to the database. Render service ERP-TesseractUK
  // (erp-tesseractuk.onrender.com) under our own domain, so its login cookies are
  // same-site with hrms.tesseractuk.in and browsers that block third-party
  // cookies (Safari, Brave, Chrome incognito) keep the session.
  'https://api.tesseractuk.in',
  // The Oregon fallback (tesseract-hrms-api) was suspended 2026-12; a dead
  // fallback strands a tab on a broken login. Add a live one here to re-enable failover.
]
