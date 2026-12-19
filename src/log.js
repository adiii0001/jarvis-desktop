// Simple file + console logger. The log lives in the settings folder.
const fs = require('fs');
const path = require('path');

let file = null;
function init(dir) {
  fs.mkdirSync(dir, { recursive: true });
  file = path.join(dir, 'jarvis.log');
  try { if (fs.statSync(file).size > 5e6) fs.renameSync(file, file + '.old'); } catch {}
}
function write(level, args) {
  const line = `[${new Date().toISOString()}] ${level} ${args.map(a => (a instanceof Error ? a.stack : typeof a === 'string' ? a : JSON.stringify(a))).join(' ')}`;
  console.log(line);
  if (file) try { fs.appendFileSync(file, line + '\n'); } catch {}
}
module.exports = {
  init,
  path: () => file,
  info: (...a) => write('INFO', a),
  warn: (...a) => write('WARN', a),
  error: (...a) => write('ERROR', a),
};
