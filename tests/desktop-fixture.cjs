const fs = require("node:fs");
const http = require("node:http");

const html = fs.readFileSync("index.html", "utf8").replace("<body>", `<body>
  <div style="position:fixed;top:0;right:0;z-index:9999;background:#703b00;color:white;padding:8px;font-weight:bold">
  SYNTHETIC TEST DATA ONLY — NO MIXER OR LIVE AUDIO</div>`);
const server = http.createServer((request, response) => {
  if (request.method !== "GET") return response.writeHead(405).end();
  response.setHeader("Cache-Control", "no-store");
  if (request.url === "/" || request.url.startsWith("/?view=chat")) {
    response.setHeader("Content-Type", "text/html; charset=utf-8");
    return response.end(html);
  }
  response.setHeader("Content-Type", "application/json");
  const fixtures = {
    "/api/healthz": { status: "ready", copilotChat: "enabled" },
    "/api/audio/devices": { supported: true, devices: [] },
    "/api/audio/state": { active: false, lastError: null, measurements: [] },
    "/api/audio/mappings": { deviceName: "", mappings: [] },
    "/api/console/monitor": { active: false, lastError: null, channels: [] },
    "/api/console/history": { observations: [], processing: [], changes: [] },
    "/api/advice/history": { status: { lastError: null }, reviewVersion: 2, entries: [] },
    "/api/audio/history?limit=360": { status: {}, entries: [] },
    "/api/snapshot": { snapshot: null, comparisons: [] },
    "/api/advisor/settings": { peakThresholds: { warningDbfs: -6, criticalDbfs: -3 } },
    "/api/change-comparisons": [], "/api/demo/advice": { advice: [] }
  };
  response.writeHead(request.url in fixtures ? 200 : 404);
  response.end(JSON.stringify(fixtures[request.url] || {}));
});
server.listen(18871, "127.0.0.1", () => console.log("Synthetic fixture ready on 127.0.0.1:18871"));
