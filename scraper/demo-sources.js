// Made-up addresses (the reserved ".test" domain) used by the offline demo and by the tests.
// Nothing is ever requested from them: scraper/demo-source.js answers instead of the network.
"use strict";
module.exports = Object.freeze({
  site: "https://www.sampleipo.test",
  gmp: "https://www.samplegmp.test/report/ipo-gmp-live/331/",
  holidayPage: "https://www.sampleexchange.test/resources/exchange-communication-holidays",
  holidayApi: "https://www.sampleexchange.test/api/holiday-master?type=trading"
});
