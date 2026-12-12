// ============================================================================
// main/config/market-holidays.js
// Stock-exchange (NSE / BSE) trading holidays that fall on a weekday.
// Saturdays and Sundays are handled automatically — only list weekday closures.
//
// Used to work out "next working day" dates for an IPO:
//   refund / unblock-funds / demat-credit date = next working day after allotment.
//
// Add next year's holidays here once the exchange publishes them. You can also
// add extra dates without touching code via the app setting `market.holidays`
// (an array of "YYYY-MM-DD" strings).
// ============================================================================

const HOLIDAYS = [
  // 2025
  "2025-02-26", "2025-03-14", "2025-03-31", "2025-04-10", "2025-04-14", "2025-04-18",
  "2025-05-01", "2025-08-15", "2025-08-27", "2025-10-02", "2025-10-21", "2025-10-22",
  "2025-11-05", "2025-12-25",
  // 2026
  "2026-01-26", // Republic Day
  "2026-03-03", // Holi
  "2026-03-26", // Shri Ram Navami
  "2026-03-31", // Shri Mahavir Jayanti
  "2026-04-03", // Good Friday
  "2026-04-14", // Dr. Baba Saheb Ambedkar Jayanti
  "2026-05-01", // Maharashtra Day
  "2026-05-28", // Bakri Id
  "2026-06-26", // Muharram
  "2026-09-14", // Ganesh Chaturthi
  "2026-10-02", // Mahatma Gandhi Jayanti
  "2026-10-20", // Dussehra
  "2026-11-10", // Diwali Balipratipada
  "2026-11-24", // Guru Nanak Jayanti
  "2026-12-25"  // Christmas
];

module.exports = { HOLIDAYS };
