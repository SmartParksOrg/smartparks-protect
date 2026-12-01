// The downlink bytes of the Smart Parks settings app, as a fixture (decision D446).
//
// Runs the app's own encoder (functions.js of SmartParksOrg/ble-settings-app, the code behind
// its HEX composer) for every bundled firmware schema: each setting at its default, lowest and
// highest value, a read request for each setting and value, and each command without an
// argument. tests/shared/test_opencollar_downlink_vectors.py holds Protect's encoder against
// the result, so the two cannot drift apart unseen.
//
//   node scripts/opencollar_downlink_vectors.cjs /path/to/ble-settings-app
const fs = require("node:fs");
const path = require("node:path");
const vm = require("node:vm");
const { execFileSync } = require("node:child_process");

const root = path.resolve(process.argv[2] || "");
if (!fs.existsSync(path.join(root, "functions.js"))) {
  throw new Error("give the path of a ble-settings-app checkout");
}
const out = path.resolve(__dirname, "../tests/fixtures/opencollar_downlinks/vectors.json");

function app() {
  const context = vm.createContext({
    window: {},
    document: { addEventListener() {}, getElementById() { return null; } },
    console, TextEncoder, TextDecoder,
    fetch: async (file) => ({
      ok: true,
      json: async () => JSON.parse(fs.readFileSync(path.join(root, file), "utf8")),
    }),
  });
  vm.runInContext(fs.readFileSync(path.join(root, "functions.js"), "utf8"), context);
  context.evaluate = (code) => vm.runInContext(code, context);
  return context;
}

// Runs inside the app's context, so its own maps and functions do the work.
const COLLECT = `(() => {
  const hex = bytes => Array.from(bytes, b => b.toString(16).padStart(2, '0')).join('');
  const vectors = [];
  const skipped = [];
  for (const [, [key, item]] of settingsMap) {
    if (item.type === 'setting') {
      let values;
      if (item.conversion === 'bool') values = ['true', 'false'];
      else if (item.conversion === 'byte_array')
        values = [Array.from({ length: item.length }, (_, i) => (i + 1).toString(16).padStart(2, '0')).join('')];
      else if (item.conversion === 'string') values = ['A', 'ABCDEFGHIJKLMNOP'.slice(0, item.length)];
      else values = [...new Set([item.default, item.min, item.max].map(String))];
      for (const value of values) {
        try {
          vectors.push({ kind: 'set', name: key, value, port: 3,
            hex: hex(encodeProtocolRecord(item, settingToBytes(key, item, value))) });
        } catch (error) {
          skipped.push({ kind: 'set', name: key, value, reason: String(error.message) });
        }
      }
      vectors.push({ kind: 'read_setting', name: key, port: 32,
        hex: hex(encodeReadRequest(item.id, getByName('cmd_send_single_setting').id)) });
    } else if (item.type === 'value') {
      vectors.push({ kind: 'read_value', name: key, port: 32,
        hex: hex(encodeReadRequest(item.id, getByName('cmd_send_single_val').id)) });
    } else if (item.type === 'command' && item.length === 0) {
      vectors.push({ kind: 'command', name: key, port: 32,
        hex: hex(encodeProtocolRecord(item, [])) });
    }
  }
  return JSON.stringify({ vectors, skipped });
})()`;

(async () => {
  const files = fs.readdirSync(path.join(root, "settings")).filter((f) => f.endsWith(".json")).sort();
  const schemas = {};
  for (const file of files) {
    const version = file.match(/v(\d+\.\d+\.\d+)/)[1];
    const ctx = app();
    await ctx.loadSettings(`settings/${file}`);
    ctx.evaluate(`var getByName = name => { for (const [, [key, item]] of settingsMap) if (key === name) return item; throw new Error('no ' + name); }`);
    schemas[version] = JSON.parse(ctx.evaluate(COLLECT));
  }
  const commit = execFileSync("git", ["-C", root, "rev-parse", "--short", "HEAD"]).toString().trim();
  const document = {
    source: "SmartParksOrg/ble-settings-app functions.js (settingToBytes, encodeProtocolRecord, encodeReadRequest)",
    app_commit: commit,
    note: "LoRaWAN sends hex on the port; Iridium and Bluetooth put the port byte in front.",
    schemas,
  };
  fs.writeFileSync(out, JSON.stringify(document) + "\n");
  for (const [version, s] of Object.entries(schemas)) {
    console.log(version, s.vectors.length, "vectors", s.skipped.length, "skipped");
  }
})();
