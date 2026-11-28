'use strict';
// Node tests for the meme search plugin, run against the official SkyTide SDK mock:
//   node --test test/
// The mock lives in the plugin development repository (sdk/mock.cjs). Point
// SKYTIDE_SDK_MOCK at it when the repositories are not siblings on disk.

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');

const pluginDir = path.resolve(__dirname, '..');
const manifest = JSON.parse(fs.readFileSync(path.join(pluginDir, 'manifest.json'), 'utf8'));
const source = fs.readFileSync(path.join(pluginDir, 'main.js'), 'utf8');
const synonyms = JSON.parse(fs.readFileSync(path.join(pluginDir, 'resources', 'synonyms.json'), 'utf8'));

function loadMock() {
  const candidates = [
    process.env.SKYTIDE_SDK_MOCK,
    path.join(pluginDir, '..', 'plugins', 'sdk', 'mock.cjs'),
    path.join(pluginDir, 'sdk', 'mock.cjs'),
  ].filter(Boolean);
  for (const candidate of candidates) {
    if (fs.existsSync(candidate)) return require(candidate);
  }
  throw new Error('SkyTide SDK mock not found; set SKYTIDE_SDK_MOCK to sdk/mock.cjs');
}
const { createMock } = loadMock();

const IMAGE_A = 'https://www.dogetu.com/dogetu/images/emo_d/aaa111.jpg';
const IMAGE_B = 'https://www.dogetu.com/dogetu/images/emo_d/bbb222.gif';
const IMAGE_C = 'https://www.dogetu.com/dogetu/images/emo_d/eee555.jpg';
const IMAGE_AD = 'https://www.dogetu.com/dogetu/images/emo_d/ccc333.jpg';
const IMAGE_SIDEBAR = 'https://www.dogetu.com/dogetu/images/emo_d/ddd444.jpg';

const PAGE = `<!doctype html><html><body><div class="container"><div class="pic-list row">
<a href="https://www.dogetu.com/view/1001.html"><img data-original="${IMAGE_A}" alt="无语猫猫"></a>
<a href="https://www.dogetu.com/view/1002.html"><img src="${IMAGE_B}" alt="无语动图"></a>
<a href="https://www.dogetu.com/view/1006.html"><img data-original="${IMAGE_C}" alt="无语图三"></a>
<a href="https://www.dogetu.com/view/1003.html"><img data-original="${IMAGE_AD}" alt="靓仔，加QQ？（熊猫头）"></a>
<a href="https://www.dogetu.com/view/1004.html"><img data-original="${IMAGE_A}" alt="重复图"></a>
<a href="https://www.dogetu.com/view/1005.html"><img data-original="https://cdn.example.com/x.jpg" alt="外站图"></a>
</div><div class="col-lg-3 sidebar"><a href="https://www.dogetu.com/view/9.html"><img data-original="${IMAGE_SIDEBAR}" alt="侧栏图"></a></div></div></body></html>`;

function load(options = {}) {
  const storage = new Map();
  const sent = [];
  const responses = Array.isArray(options.responses) ? options.responses.slice() : null;
  const handlers = {
    'http.request': async (args) => {
      if (options.http) return options.http(args);
      if (responses && responses.length) return responses.shift();
      return {status: 200, headers: {}, body: options.body === undefined ? PAGE : options.body};
    },
    'resources.readJson': async () => synonyms,
    'storage.get': async ({key}) => (storage.has(key) ? storage.get(key) : null),
    'storage.set': async ({key, value}) => {
      storage.set(key, value);
      return null;
    },
    'chat.status': async (args) =>
      options.status ? options.status(args) : {status: 'not_found'},
    'chat.sendImage': async (args) => {
      sent.push(args);
      return {
        messageId: 'plugin_' + sent.length,
        botId: 'b1',
        type: 'image',
        status: 'sent',
        duplicate: false,
        timestamp: Date.now(),
        requestId: args.requestId,
      };
    },
    'chat.sendText': async (args) => {
      sent.push({text: args.text});
      return {
        messageId: 'plugin_text',
        botId: 'b1',
        type: 'text',
        status: 'sent',
        duplicate: false,
        timestamp: Date.now(),
        requestId: args.requestId,
      };
    },
    'media.download': async (args) => {
      if (options.downloadFails) throw new Error('HTTP 404');
      return {resourceId: 'res-1', kind: 'image', size: 1024, extension: args.kind};
    },
    'media.release': async () => true,
  };
  const mock = createMock({config: {}, handlers});
  mock.load(source);
  return {mock, storage, sent};
}

const tool = (mock, name, args, contextToken = 'ctx-1') =>
  mock.dispatch('tool', name, {__tideInvocation: true, args, contextToken});

test('manifest tools and commands match runtime registrations', async () => {
  const {mock} = load();
  const tools = await mock.dispatch('validate', '', manifest.tools.map((item) => item.name));
  assert.equal(tools, null);
  assert.deepEqual(manifest.tools.map((item) => item.name).sort(),
    ['search_and_send_meme', 'search_memes', 'send_meme']);
  const commands = await mock.dispatch('validateCommands', '', manifest.commands);
  assert.equal(commands, null);
  assert.deepEqual(manifest.commands, ['meme']);
  assert.ok(manifest.permissions.includes('chat.read'), 'commands need chat.read permission');
  assert.ok(manifest.permissions.includes('storage'), 'recent tracking needs storage permission');
});

test('search parses the result list, drops ads, duplicates and off-site images', async () => {
  const {mock} = load();
  const result = await tool(mock, 'search_memes', {keyword: '无语'});
  assert.equal(result.status, 'ok');
  assert.equal(result.sent, false);
  assert.deepEqual(result.candidates.map((item) => item.send_url), [IMAGE_A, IMAGE_B, IMAGE_C]);
  assert.equal(result.candidates[1].animated, true);
  assert.equal(result.candidates[0].title, '无语猫猫');
  assert.equal(result.cached, false);
});

test('type filter returns only animated or only still images', async () => {
  const {mock} = load();
  const gif = await tool(mock, 'search_memes', {keyword: '无语', type: 'gif'});
  assert.deepEqual(gif.candidates.map((item) => item.send_url), [IMAGE_B]);
  const still = await tool(mock, 'search_memes', {keyword: '无语', type: 'image'});
  assert.deepEqual(still.candidates.map((item) => item.send_url), [IMAGE_A, IMAGE_C]);
});

test('search sends a timeout and browser headers to the host request', async () => {
  const {mock} = load();
  await tool(mock, 'search_memes', {keyword: '无语'});
  const request = mock.calls.find((call) => call.method === 'http.request');
  assert.equal(request.args.timeoutMs, 20000);
  assert.equal(request.args.headers['User-Agent'], 'Mozilla/5.0');
  assert.match(request.args.url, /^https:\/\/www\.dogetu\.com\/search\.html\?keyword=/);
});

test('search retries once on rate limiting and keeps a single request for repeats', async () => {
  const limited = load({responses: [{status: 429, headers: {}, body: ''}, {status: 200, headers: {}, body: PAGE}]});
  const first = await tool(limited.mock, 'search_memes', {keyword: '无语'});
  assert.equal(first.status, 'ok');
  assert.equal(limited.mock.calls.filter((call) => call.method === 'http.request').length, 2);

  const cached = load();
  await tool(cached.mock, 'search_memes', {keyword: '无语'});
  await tool(cached.mock, 'search_memes', {keyword: ' 无语 '});
  assert.equal(cached.mock.calls.filter((call) => call.method === 'http.request').length, 1);
});

test('changed site markup reports parser_mismatch instead of no_results', async () => {
  const {mock} = load({body: '<html><body><p>维护中</p></body></html>'});
  const result = await tool(mock, 'search_memes', {keyword: '无语'});
  assert.equal(result.status, 'parser_mismatch');
  assert.equal(result.candidates.length, 0);
});

test('network failure degrades to unavailable with a retry hint', async () => {
  const {mock} = load({
    http: async () => {
      throw new Error('Timeout after 20000ms');
    },
  });
  const result = await tool(mock, 'search_memes', {keyword: '无语'});
  assert.equal(result.status, 'unavailable');
  assert.match(result.error, /Timeout/);
  assert.ok(result.instruction);
});

test('search_and_send_meme sends in one call and records the image', async () => {
  const {mock, storage, sent} = load();
  const result = await tool(mock, 'search_and_send_meme', {keyword: '无语', requestId: 'req-1'});
  assert.equal(result.sent, true);
  assert.equal(result.status, 'sent');
  assert.equal(sent.length, 1);
  assert.equal(sent[0].resourceId, 'res-1');
  assert.deepEqual(storage.get('recent_sent'), [IMAGE_A]);
});

test('search_and_send_meme with auto_send:false only returns candidates', async () => {
  const {mock, sent} = load();
  const result = await tool(mock, 'search_and_send_meme',
    {keyword: '无语', requestId: 'req-1', auto_send: false});
  assert.equal(result.status, 'ready_to_send');
  assert.equal(result.sent, false);
  assert.equal(result.next_arguments.url, IMAGE_A);
  assert.equal(sent.length, 0);
});

test('consecutive sends avoid the image that was just sent', async () => {
  const {mock, sent} = load();
  const first = await tool(mock, 'search_and_send_meme', {keyword: '无语', requestId: 'req-1'});
  const second = await tool(mock, 'search_and_send_meme', {keyword: '无语', requestId: 'req-2'});
  assert.equal(first.sent, true);
  assert.equal(second.sent, true);
  assert.equal(first.receipt.requestId, 'req-1');
  assert.equal(second.receipt.requestId, 'req-2');
  const urls = mock.calls.filter((call) => call.method === 'media.download').map((call) => call.args.url);
  assert.deepEqual(urls, [IMAGE_A, IMAGE_B]);
  assert.equal(sent.length, 2);
});

test('media download failure falls back to sending the URL directly', async () => {
  const {mock, sent} = load({downloadFails: true});
  const result = await tool(mock, 'send_meme', {url: IMAGE_A, requestId: 'req-1'});
  assert.equal(result.sent, true);
  assert.equal(result.fallback, 'direct_url');
  assert.equal(sent[0].url, IMAGE_A);
  assert.equal(sent[0].resourceId, undefined);
});

test('send_meme rejects foreign URLs and reuses an already delivered request', async () => {
  const foreign = load();
  const rejected = await tool(foreign.mock, 'send_meme', {url: 'https://evil.example.com/a.jpg', requestId: 'r1'});
  assert.equal(rejected.sent, false);
  assert.equal(rejected.status, 'failed');
  assert.equal(rejected.stage, 'validate');

  const delivered = load({
    status: () => ({messageId: 'plugin_9', botId: 'b1', type: 'image', status: 'sent', requestId: 'r1'}),
  });
  const duplicate = await tool(delivered.mock, 'send_meme', {url: IMAGE_A, requestId: 'r1'});
  assert.equal(duplicate.sent, true);
  assert.equal(duplicate.duplicate, true);
  assert.equal(delivered.sent.length, 0);
});

test('/meme command sends an image and explains usage without a keyword', async () => {
  const {mock, sent} = load();
  await mock.dispatch('command', 'meme', {
    __tideInvocation: true,
    args: {text: '无语', botId: 'b1', messageId: 'm1'},
    contextToken: 'ctx-1',
  });
  assert.equal(sent.length, 1);
  assert.equal(sent[0].requestId, 'meme:m1');

  const help = load();
  await help.mock.dispatch('command', 'meme', {
    __tideInvocation: true,
    args: {text: '', botId: 'b1', messageId: 'm2'},
    contextToken: 'ctx-1',
  });
  assert.equal(help.sent.length, 1);
  assert.match(help.sent[0].text, /用法/);
});


test('invalid parameters are rejected before any request', async () => {
  const {mock} = load();
  const badLimit = await tool(mock, 'search_memes', {keyword: '无语', limit: 0});
  assert.equal(badLimit.status, 'failed');
  assert.equal(badLimit.stage, 'validate');
  const badType = await tool(mock, 'search_memes', {keyword: '无语', type: 'video'});
  assert.equal(badType.status, 'failed');
  const emptyKeyword = await tool(mock, 'search_memes', {keyword: '   '});
  assert.equal(emptyKeyword.status, 'failed');
  assert.equal(mock.calls.filter((call) => call.method === 'http.request').length, 0);
});

test('type filter without matches reports no_results instead of failing', async () => {
  const gifOnly = `<div class="pic-list"><a href="https://www.dogetu.com/view/1.html"><img src="${IMAGE_B}" alt="无语动图"></a></div>`;
  const {mock} = load({body: gifOnly});
  const still = await tool(mock, 'search_memes', {keyword: '无语', type: 'image'});
  assert.equal(still.status, 'no_results');
  assert.equal(still.candidates.length, 0);
  assert.match(still.error, /没有静图/);
});
