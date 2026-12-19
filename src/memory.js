// What Jarvis knows about you: a folder of Markdown/text notes.
// "remember that ..." appends to memories.md; about-me.md is yours to edit.
const fs = require('fs');
const path = require('path');

class Memory {
  constructor(dir, userName) {
    this.dir = dir;
    fs.mkdirSync(dir, { recursive: true });
    const about = path.join(dir, 'about-me.md');
    if (!fs.existsSync(about)) {
      fs.writeFileSync(about, `# About me\n\nName: ${userName}\n\n<!-- Write facts Jarvis should always know: where you live, work, family, likes, how you like answers. -->\n`);
    }
    this.memFile = path.join(dir, 'memories.md');
  }

  files() {
    const out = [];
    const walk = d => {
      for (const e of fs.readdirSync(d, { withFileTypes: true })) {
        if (e.name.startsWith('.')) continue;
        const p = path.join(d, e.name);
        if (e.isDirectory()) walk(p);
        else if (/\.(md|txt|markdown)$/i.test(e.name)) out.push(p);
      }
    };
    try { walk(this.dir); } catch {}
    return out;
  }

  // Everything, trimmed to a size that fits a system prompt.
  summary(maxChars = 12000) {
    let text = '';
    for (const f of this.files()) {
      const body = fs.readFileSync(f, 'utf8').replace(/<!--[\s\S]*?-->/g, '').trim();
      if (!body) continue;
      text += `\n--- ${path.relative(this.dir, f)} ---\n${body}\n`;
      if (text.length > maxChars) break;
    }
    return text.slice(0, maxChars);
  }

  remember(fact) {
    const line = `- ${new Date().toISOString().slice(0, 10)}: ${fact.trim()}\n`;
    if (!fs.existsSync(this.memFile)) fs.writeFileSync(this.memFile, '# Things Jarvis remembers\n\n');
    fs.appendFileSync(this.memFile, line);
    return 'Saved.';
  }

  recall(query) {
    const words = query.toLowerCase().split(/\W+/).filter(w => w.length > 2);
    const hits = [];
    for (const f of this.files()) {
      for (const line of fs.readFileSync(f, 'utf8').split('\n')) {
        const l = line.toLowerCase();
        const score = words.filter(w => l.includes(w)).length;
        if (score) hits.push({ score, line: line.trim(), file: path.basename(f) });
      }
    }
    hits.sort((a, b) => b.score - a.score);
    return hits.slice(0, 15).map(h => `${h.line} (${h.file})`).join('\n') || 'Nothing found in the notes.';
  }
}

module.exports = { Memory };
