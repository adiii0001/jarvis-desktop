// The agent team for bigger jobs, running in the background:
//   researcher  - searches the web and reads pages
//   extractor   - pulls exact facts (prices, dates, names) out of a page
//   browser     - clicks and types on sites in the Jarvis Browser
//   memory      - remembers and recalls things about you
// One planner model drives them (Gemini, Claude or a stand-in), step by step.
const EventEmitter = require('events');
const browser = require('./browser');
const log = require('./log');

const RISKY = /\b(send|buy|pay|purchase|order|place order|checkout|check out|submit|post|publish|delete|remove|confirm|book|transfer|sign up|subscribe|unsubscribe)\b/i;

const TOOLS = [
  { name: 'web_search', role: 'researcher', description: 'Search the web. Opens results in the Jarvis Browser; then use browser_read.', params: { query: { type: 'string' } }, required: ['query'] },
  { name: 'browser_open', role: 'browser', description: 'Open a web address in the Jarvis Browser.', params: { url: { type: 'string' } }, required: ['url'] },
  { name: 'browser_read', role: 'researcher', description: 'Read the text of the current page.', params: {} },
  { name: 'extract', role: 'extractor', description: 'Pull specific facts out of the current page, e.g. "price and delivery date of the cheapest plan".', params: { what: { type: 'string' } }, required: ['what'] },
  { name: 'browser_elements', role: 'browser', description: 'List numbered clickable/typeable elements on the current page.', params: {} },
  { name: 'browser_click', role: 'browser', description: 'Click element by its number from browser_elements.', params: { id: { type: 'integer' } }, required: ['id'] },
  { name: 'browser_type', role: 'browser', description: 'Type text into element by number. submit=true presses Enter.', params: { id: { type: 'integer' }, text: { type: 'string' }, submit: { type: 'boolean' } }, required: ['id', 'text'] },
  { name: 'browser_scroll', role: 'browser', description: 'Scroll the page up or down.', params: { direction: { type: 'string', enum: ['up', 'down'] } }, required: ['direction'] },
  { name: 'browser_back', role: 'browser', description: 'Go back one page.', params: {} },
  { name: 'remember', role: 'memory', description: 'Save a lasting fact about the user.', params: { fact: { type: 'string' } }, required: ['fact'] },
  { name: 'recall', role: 'memory', description: 'Search the user\'s notes and memories.', params: { query: { type: 'string' } }, required: ['query'] },
  { name: 'ask_user', role: 'planner', description: 'Ask the user a question out loud and wait for the answer (choices, missing details).', params: { question: { type: 'string' } }, required: ['question'] },
  { name: 'request_approval', role: 'planner', description: 'Ask the user to approve a risky step (send, buy, pay, submit, post, delete, book) BEFORE doing it.', params: { action: { type: 'string' } }, required: ['action'] },
  { name: 'finish', role: 'planner', description: 'Finish the task with a short spoken-style answer for the user.', params: { result: { type: 'string' } }, required: ['result'] },
];

function schema(t) {
  return { type: 'object', properties: t.params, required: t.required || [] };
}

const SYSTEM = (userName, notes) => `You are the planner of Jarvis's agent team, working for ${userName} on their computer.
You complete tasks step by step using tools. Rules:
- Use the Jarvis Browser for the web. Use browser_elements before clicking or typing.
- Before ANY step that sends, buys, pays, orders, submits, posts, deletes or books something, call request_approval with a plain description, and only continue if approved.
- Never enter passwords, card numbers or one-time codes. If a site needs a sign-in, ask the user to sign in themselves in the Jarvis Browser window, then continue.
- Ask the user (ask_user) when a choice is theirs to make. Keep questions short.
- Keep it efficient. When done, call finish with a short answer that sounds natural when read aloud (no markdown, no long lists).
Notes about the user:
${notes || '(none)'}`;

// ---------- planner models ----------
class GeminiPlanner {
  constructor(cfg) {
    const { GoogleGenAI } = require('@google/genai');
    this.ai = new GoogleGenAI({ apiKey: cfg.geminiKey });
    this.model = cfg.geminiTextModel;
  }
  start(system, task) {
    this.system = system;
    this.contents = [{ role: 'user', parts: [{ text: task }] }];
  }
  async step() {
    const res = await this.ai.models.generateContent({
      model: this.model, contents: this.contents,
      config: { systemInstruction: this.system, tools: [{ functionDeclarations: TOOLS.map(t => ({ name: t.name, description: t.description, parametersJsonSchema: schema(t) })) }] },
    });
    const content = res.candidates?.[0]?.content;
    if (content) this.contents.push(content);
    return { text: res.text || '', calls: (res.functionCalls || []).map(c => ({ id: c.id, name: c.name, args: c.args || {} })) };
  }
  results(list) {
    this.contents.push({ role: 'user', parts: list.map(r => ({ functionResponse: { id: r.id, name: r.name, response: { result: r.result } } })) });
  }
  async once(prompt) {
    const res = await this.ai.models.generateContent({ model: this.model, contents: prompt });
    return res.text || '';
  }
}

class ClaudePlanner {
  constructor(cfg) { this.key = cfg.anthropicKey; this.model = cfg.anthropicModel; }
  async call(body) {
    const r = await fetch('https://api.anthropic.com/v1/messages', {
      method: 'POST',
      headers: { 'content-type': 'application/json', 'x-api-key': this.key, 'anthropic-version': '2023-06-01' },
      body: JSON.stringify({ model: this.model, max_tokens: 2048, ...body }),
    });
    const j = await r.json();
    if (!r.ok) throw new Error(j.error?.message || `Claude error ${r.status}`);
    return j;
  }
  start(system, task) { this.system = system; this.messages = [{ role: 'user', content: task }]; }
  async step() {
    const j = await this.call({ system: this.system, messages: this.messages, tools: TOOLS.map(t => ({ name: t.name, description: t.description, input_schema: schema(t) })) });
    this.messages.push({ role: 'assistant', content: j.content });
    return {
      text: j.content.filter(b => b.type === 'text').map(b => b.text).join('\n'),
      calls: j.content.filter(b => b.type === 'tool_use').map(b => ({ id: b.id, name: b.name, args: b.input || {} })),
    };
  }
  results(list) {
    this.messages.push({ role: 'user', content: list.map(r => ({ type: 'tool_result', tool_use_id: r.id, content: String(r.result) })) });
  }
  async once(prompt) {
    const j = await this.call({ messages: [{ role: 'user', content: prompt }] });
    return j.content.filter(b => b.type === 'text').map(b => b.text).join('\n');
  }
}

// Stand-in planner: no model, follows a fixed recipe so the plumbing can be tested.
class MockPlanner {
  start(system, task) { this.task = task; this.n = 0; }
  async step() {
    this.n++;
    const q = this.task.replace(/^(please\s+)?(find|search|look up|check)\s+/i, '');
    if (this.n === 1) return { text: '', calls: [{ id: 'm1', name: 'web_search', args: { query: q } }] };
    if (this.n === 2) return { text: '', calls: [{ id: 'm2', name: 'browser_read', args: {} }] };
    return { text: '', calls: [{ id: 'm3', name: 'finish', args: { result: `Stand-in agent: I searched for "${q}" and opened the results in the Jarvis Browser. Add a Gemini or Claude key for real answers.` } }] };
  }
  results() {}
  async once() { return 'Stand-in agent cannot extract without a model key.'; }
}

function makePlanner(cfg) {
  if (cfg.agentModel === 'gemini' && cfg.geminiKey) return new GeminiPlanner(cfg);
  if (cfg.agentModel === 'claude' && cfg.anthropicKey) return new ClaudePlanner(cfg);
  return new MockPlanner();
}

// ---------- a single task ----------
let nextId = 1;
class Task extends EventEmitter {
  constructor(team, description) {
    super();
    this.id = nextId++;
    this.team = team;
    this.description = description;
    this.cancelled = false;
    this.browserSteps = 0;
  }
  step(role, text) {
    log.info(`[task ${this.id}] ${role}: ${text}`);
    this.team.emit('step', { task: this.id, role, text });
  }
  async run() {
    const { cfg, memory, hooks } = this.team;
    const planner = makePlanner(cfg);
    planner.start(SYSTEM(cfg.userName, memory.summary(6000)), this.description);
    this.step('planner', `Starting: ${this.description}`);
    for (let turn = 0; turn < 40; turn++) {
      if (this.cancelled) throw new Error('Stopped');
      const { text, calls } = await planner.step();
      if (this.cancelled) throw new Error('Stopped');
      if (!calls.length) return text || 'Done.';
      const results = [];
      for (const c of calls) {
        if (this.cancelled) throw new Error('Stopped');
        if (c.name === 'finish') return c.args.result;
        let result;
        try { result = await this.exec(c, planner, hooks); }
        catch (e) { result = `Error: ${e.message}`; }
        results.push({ id: c.id, name: c.name, result: String(result).slice(0, 12000) });
      }
      planner.results(results);
    }
    return 'I ran out of steps before finishing.';
  }
  async exec({ name, args }, planner, hooks) {
    const tool = TOOLS.find(t => t.name === name);
    if (!tool) return `Unknown tool ${name}`;
    if (tool.role === 'browser' || tool.role === 'researcher') {
      if (++this.browserSteps > this.team.cfg.browserMaxSteps) return 'Step limit reached: finish now with what you have.';
    }
    const brief = name === 'browser_type' ? `type "${args.text}" into #${args.id}` : `${name} ${JSON.stringify(args)}`;
    this.step(tool.role, brief);
    switch (name) {
      case 'web_search': return browser.search(args.query);
      case 'browser_open': return browser.open(args.url);
      case 'browser_read': return browser.read();
      case 'extract': {
        const page = await browser.read(20000);
        return planner.once(`From this web page, extract: ${args.what}\nAnswer briefly and exactly; say "not found" if it isn't there.\n\n${page}`);
      }
      case 'browser_elements': return browser.elements();
      case 'browser_click': {
        const label = (await browser.labelOf(args.id)) || '';
        if (RISKY.test(label) && !this.approved) {
          const ok = await hooks.confirm(`Click "${label}" on ${await browser.read(0).then(t => t.split('\n')[0].replace('URL: ', ''))}`, this);
          if (!ok) return 'The user declined. Do not do this step.';
        }
        this.approved = false;
        return browser.click(args.id);
      }
      case 'browser_type': return browser.type(args.id, args.text, !!args.submit);
      case 'browser_scroll': return browser.scrollPage(args.direction);
      case 'browser_back': return browser.back();
      case 'remember': return this.team.memory.remember(args.fact);
      case 'recall': return this.team.memory.recall(args.query);
      case 'ask_user': return (await hooks.ask(args.question, this)) || 'No answer.';
      case 'request_approval': {
        const ok = await hooks.confirm(args.action, this);
        this.approved = ok; // the next risky click is covered by this approval
        return ok ? 'Approved. Go ahead with exactly that step.' : 'Declined. Do not do it.';
      }
    }
  }
}

// ---------- the team ----------
class Team extends EventEmitter {
  // hooks: { confirm(text, task) -> Promise<bool>, ask(question, task) -> Promise<string> }
  constructor({ cfg, memory, hooks }) {
    super();
    this.cfg = cfg; this.memory = memory; this.hooks = hooks;
    this.tasks = new Map();
  }
  start(description) {
    if (this.tasks.size >= 3) return { ok: false, message: 'Three tasks are already running. Wait for one to finish or stop them.' };
    const task = new Task(this, description);
    this.tasks.set(task.id, task);
    task.run()
      .then(result => { this.emit('done', { task: task.id, description, result }); })
      .catch(e => { this.emit('done', { task: task.id, description, result: `The task stopped: ${e.message}`, failed: true }); })
      .finally(() => this.tasks.delete(task.id));
    return { ok: true, id: task.id, message: `Task ${task.id} started.` };
  }
  stopAll() {
    for (const t of this.tasks.values()) t.cancelled = true;
    const n = this.tasks.size;
    this.tasks.clear();
    return n;
  }
  list() { return [...this.tasks.values()].map(t => `${t.id}: ${t.description}`); }
}

module.exports = { Team, RISKY };
