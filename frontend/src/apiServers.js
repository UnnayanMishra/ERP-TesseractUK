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
  'https://erp-1-5ovs.onrender.com', // primary: Singapore, next to the database
  'https://tesseract-hrms-api.onrender.com', // secondary: Oregon (slower)
]
