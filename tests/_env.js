// Required FIRST by every test that loads the scraper: points it at made-up addresses (see scraper/demo-sources.js),
// so no real address is ever needed — or stored — here.
process.env.IPO_SOURCES = JSON.stringify(require("../scraper/demo-sources"));
