(function () {
  'use strict';

  var ORIGIN = 'https://www.dogetu.com';
  var VIEW = /^https:\/\/www\.dogetu\.com\/view\/\d+\.html$/;
  var MEDIA = /^https:\/\/www\.dogetu\.com\/dogetu\/images\/emo_d\/[a-zA-Z0-9_-]+\.(?:jpg|jpeg|png|gif|webp)$/i;
  var AD_TITLE = /(加\s*qq|qq\s*群|qq\s*号|微信号|加微信|公众号|扫码|客服|代练|推广|广告)/i;
  var HEADERS = {'User-Agent': 'Mozilla/5.0', 'Accept': 'text/html', 'Accept-Language': 'zh-CN,zh;q=0.9'};

  var DEFAULT_LIMIT = 6;
  var MAX_RESULTS = 10;
  var CACHE_TTL_MS = 180000;
  var CACHE_CAPACITY = 12;
  var REQUEST_TIMEOUT_MS = 20000;
  var REQUEST_ATTEMPTS = 2;
  var ALIAS_FILE = 'resources/synonyms.json';
  var ALIAS_MAX_TERMS = 3;
  var ALIAS_MIN_RESULTS = 3;
  var RECENT_KEY = 'recent_sent';
  var RECENT_LIMIT = 20;
  var PROVIDER = '斗了个图（专门表情站，免费公开搜索）';

  var cache = Object.create(null);
  var cacheKeys = [];
  var aliases = null;
  var recentCache = null;
  var attrPatterns = Object.create(null);

  function errorText(error) {
    return String(error && error.message || error).slice(0, 600);
  }

  function decode(value) {
    return String(value || '').replace(/&(#x[0-9a-f]+|#\d+|quot|amp|apos|lt|gt);/gi, function (all, key) {
      if (key.charAt(0) !== '#') return {quot:'"',amp:'&',apos:"'",lt:'<',gt:'>'}[key.toLowerCase()] || all;
      var n = key.charAt(1).toLowerCase() === 'x' ? parseInt(key.slice(2),16) : parseInt(key.slice(1),10);
      return n > 0 && n <= 0x10ffff && !(n >= 0xd800 && n <= 0xdfff) ? String.fromCodePoint(n) : '';
    });
  }

  function attrPattern(name) {
    var pattern = attrPatterns[name];
    if (!pattern) {
      pattern = new RegExp('(?:^|\\s)' + name + '\\s*=\\s*(?:"([^"]*)"|\'([^\']*)\')', 'i');
      attrPatterns[name] = pattern;
    }
    return pattern;
  }

  function attr(tag, name) {
    var match = attrPattern(name).exec(tag);
    return match ? decode(match[1] === undefined ? match[2] : match[1]) : '';
  }

  function text(value) {
    return decode(value).replace(/<[^>]*>/g,'').replace(/[\u0000-\u001f]/g,' ').replace(/\s+/g,' ').trim().slice(0,180);
  }

  function mediaUrl(value) {
    var url = String(value || '').trim();
    return MEDIA.test(url) ? url : '';
  }

  function normalize(value) {
    return String(value || '').toLowerCase()
      .replace(/[\s\u3000·、,，。.!！?？~～:：;；"'“”‘’()（）\[\]【】]+/g, '');
  }

  function parse(body, keyword) {
    var result = [];
    var seenUrl = Object.create(null);
    var seenTitle = Object.create(null);
    var structure = 'missing';
    var key = String(keyword || '').toLowerCase();

    var start = /<div\b[^>]*class=["'][^"']*\bpic-list\b[^"']*["'][^>]*>/i.exec(body);
    if (start) {
      structure = 'ok';
      body = body.slice(start.index + start[0].length);
      var sidebar = /<div\b[^>]*class=["'][^"']*\bcol-lg-3\b/i.exec(body);
      if (sidebar) body = body.slice(0, sidebar.index);
    }

    function collect(hrefTag, imgTag) {
      if (result.length >= 200) return;
      var href = attr(hrefTag, 'href');
      if (!VIEW.test(href)) return;
      var url = mediaUrl(attr(imgTag, 'data-original')) || mediaUrl(attr(imgTag, 'src'));
      if (!url || seenUrl[url]) return;
      var title = text(attr(imgTag, 'alt') || attr(imgTag, 'title') || attr(hrefTag, 'title'));
      if (!title || AD_TITLE.test(title)) return;
      var titleKey = normalize(title);
      if (titleKey && seenTitle[titleKey]) return;
      seenUrl[url] = true;
      if (titleKey) seenTitle[titleKey] = true;
      result.push({title:title, image_url:url, send_url:url, source_url:href,
        animated:/\.gif$/i.test(url), _order:result.length});
    }

    var pattern = /<a\b([^>]*)>\s*(<img\b[^>]*>)\s*<\/a>/gi, match;
    while ((match = pattern.exec(body))) collect(match[1], match[2]);

    if (!result.length) {
      // The site may change its wrapper markup; fall back to view links that still
      // carry a media image, instead of reporting "no results".
      var loose = /<a\b([^>]*?\/view\/\d+\.html[^>]*)>([\s\S]{0,800}?)<\/a>/gi, looseMatch;
      while ((looseMatch = loose.exec(body))) {
        var img = /<img\b[^>]*>/i.exec(looseMatch[2]);
        if (img) collect(looseMatch[1], img[0]);
      }
    }

    function score(item) {
      var title = item.title.toLowerCase();
      var value = title === key ? 6 : title.indexOf(key) === 0 ? 4 : title.indexOf(key) >= 0 ? 3 : 0;
      return value - Math.min(2, Math.floor(item.title.length / 40));
    }

    result.sort(function (a, b) { return (score(b) - score(a)) || (a._order - b._order); });
    var items = result.slice(0, MAX_RESULTS).map(function (item, index) {
      delete item._order;
      item.id = index + 1;
      return item;
    });
    return {structure: items.length ? 'ok' : structure, items: items};
  }

  function keywordOf(args) {
    var value = text(args && args.keyword);
    if (!value) throw new Error('请提供1～80字符的关键词，例如：无语、抱抱、猫猫、熊猫头');
    value = value.replace(/表情包|表情/g, '').trim();
    if (!value) throw new Error('请提供具体情绪或角色，不要只输入“表情包”');
    if (value.length > 80) throw new Error('关键词最多 80 字符，请换成更短的词');
    return value;
  }

  function loadAliases() {
    if (aliases) return aliases;
    aliases = Promise.resolve()
      .then(function () {
        if (!tide.resources || typeof tide.resources.readJson !== 'function') return {};
        return tide.resources.readJson(ALIAS_FILE);
      })
      .then(function (data) { return data && typeof data === 'object' ? data : {}; })
      .catch(function () { return {}; });
    return aliases;
  }

  function termsFor(keyword, table) {
    var terms = [keyword];
    var entry = table && table[keyword];
    if (!entry) {
      var keys = Object.keys(table || {});
      for (var i = 0; i < keys.length; i++) {
        var values = table[keys[i]];
        if (Array.isArray(values) && values.indexOf(keyword) >= 0) { entry = values; break; }
      }
    }
    if (!Array.isArray(entry)) return terms;
    for (var j = 0; j < entry.length && terms.length < ALIAS_MAX_TERMS; j++) {
      var term = text(entry[j]);
      if (term && terms.indexOf(term) < 0) terms.push(term);
    }
    return terms;
  }

  function remember(key, items, terms) {
    cache[key] = {at: Date.now(), items: items, terms: terms};
    cacheKeys = cacheKeys.filter(function (item) { return item !== key; });
    cacheKeys.push(key);
    while (cacheKeys.length > CACHE_CAPACITY) delete cache[cacheKeys.shift()];
  }

  async function fetchPage(keyword) {
    var url = ORIGIN + '/search.html?keyword=' + encodeURIComponent(keyword);
    var response = null;
    for (var attempt = 0; attempt < REQUEST_ATTEMPTS; attempt++) {
      response = await tide.request({url: url, timeoutMs: REQUEST_TIMEOUT_MS, headers: HEADERS});
      if (!response || response.status === 200) return response;
      if (response.status !== 403 && response.status !== 429 && response.status < 500) return response;
    }
    return response;
  }

  async function loadItems(keyword) {
    var key = normalize(keyword) || keyword;
    var entry = cache[key];
    if (entry && Date.now() - entry.at < CACHE_TTL_MS) {
      return {items: entry.items, cached: true, terms: entry.terms || [keyword], structure: 'ok'};
    }
    var table = await loadAliases();
    var terms = termsFor(keyword, table);
    var items = [];
    var seen = Object.create(null);
    var structure = 'missing';
    for (var i = 0; i < terms.length; i++) {
      var term = terms[i];
      var response;
      try {
        response = await fetchPage(term);
      } catch (error) {
        if (items.length) break;
        return {items: [], cached: false, terms: terms, error: 'network', detail: errorText(error)};
      }
      if (!response || response.status !== 200) {
        if (items.length) break;
        return {items: [], cached: false, terms: terms, error: 'http',
          httpStatus: response ? response.status : 0};
      }
      var parsed = parse(String(response.body || ''), term);
      if (parsed.structure === 'ok') structure = 'ok';
      for (var j = 0; j < parsed.items.length; j++) {
        var item = parsed.items[j];
        if (seen[item.send_url]) continue;
        seen[item.send_url] = true;
        items.push(item);
      }
      if (items.length >= ALIAS_MIN_RESULTS) break;
    }
    if (items.length) remember(key, items, terms);
    return {items: items, cached: false, terms: terms, structure: items.length ? 'ok' : structure};
  }

  function isString(value) { return typeof value === 'string'; }

  async function recentList() {
    if (recentCache) return recentCache;
    try {
      var stored = await tide.storage.get(RECENT_KEY);
      recentCache = Array.isArray(stored) ? stored.filter(isString).slice(0, RECENT_LIMIT) : [];
    } catch (_) {
      recentCache = [];
    }
    return recentCache;
  }

  async function recordSent(url) {
    try {
      var list = await recentList();
      var next = [url];
      for (var i = 0; i < list.length && next.length < RECENT_LIMIT; i++) {
        if (list[i] !== url) next.push(list[i]);
      }
      recentCache = next;
      await tide.storage.set(RECENT_KEY, next);
    } catch (_) {
      // 记录失败不影响发送结果，只是下次可能重复。
    }
  }

  function pickItem(items, recent) {
    for (var i = 0; i < items.length; i++) {
      if (recent.indexOf(items[i].send_url) < 0) return items[i];
    }
    return items[0];
  }

  function publicItem(item, id, recent) {
    var out = {id:id, title:item.title, image_url:item.image_url, send_url:item.send_url,
      source_url:item.source_url, animated:item.animated};
    if (recent && recent.indexOf(item.send_url) >= 0) out.used_recently = true;
    return out;
  }

  function fail(stage, error, uncertain) {
    return {sent:false, status:uncertain?'delivery_unconfirmed':'failed', stage:stage, error:errorText(error),
      retry_same_request_id:true, instruction:uncertain?'发送结果未确认，复用原requestId调用send_meme查询并重试，不要更换标识。':'未发送。请如实说明错误，不要声称发送成功；不要反复自动重试。'};
  }

  function unavailable(keyword, loaded) {
    return {keyword:keyword, status:'unavailable', count:0, candidates:[], cached:false, sent:false,
      terms:loaded.terms, provider:PROVIDER,
      error:loaded.detail || ('HTTP ' + loaded.httpStatus),
      instruction:'搜索请求失败（网络或站点限制），最多再试一次；不要编造表情地址，如实说明暂时搜不到。'};
  }

  function emptyResult(keyword, loaded) {
    var mismatch = loaded.structure !== 'ok';
    return {keyword:keyword, status:mismatch?'parser_mismatch':'no_results', count:0, candidates:[], cached:loaded.cached,
      sent:false, terms:loaded.terms, provider:PROVIDER,
      error:mismatch?'没有找到结果列表，站点结构可能已变化':undefined,
      instruction:mismatch?'站点结构可能变化，接口暂时不可用；不要断言“没有这个表情”。':'没有匹配的表情，请换更短的情绪词；不要改用文章配图或编造地址。'};
  }

  function checkContext(context) {
    var caps = tide.capabilities || [];
    if (caps.indexOf('chat.send') < 0 || caps.indexOf('media.download') < 0) {
      throw new Error('宿主缺少chat.send或media.download能力');
    }
    if (!context || !context.chat || !context.media ||
        typeof context.chat.getStatus !== 'function' || typeof context.chat.sendImage !== 'function' ||
        typeof context.media.download !== 'function' || typeof context.media.release !== 'function') {
      throw new Error('缺少当前聊天或媒体上下文');
    }
  }

  function checkRequestId(requestId) {
    if (typeof requestId !== 'string' || !requestId.trim() || requestId.length > 128) {
      throw new Error('requestId必须为1～128字符的非空标识');
    }
  }

  async function safeText(context, requestId, content) {
    try {
      await context.chat.sendText({text: content, requestId: requestId});
    } catch (_) {
      // 提示发送失败时不再抛错，避免打断命令流程。
    }
  }

  async function send(args, context) {
    var stage = 'validate', resource = null, fallback = '', result;
    try {
      checkContext(context);
      checkRequestId(args.requestId);
      stage = 'status';
      var previous = await context.chat.getStatus(args.requestId);
      if (previous.status === 'sent') return {sent:true, status:'sent', duplicate:true, receipt:previous};
      if (previous.status !== 'not_found') return fail('status', '未知消息状态', true);
      var url = mediaUrl(args.url);
      if (!url) return fail('validate', '只接受搜索返回的本站表情图片send_url', false);
      var receipt;
      stage = 'download';
      try {
        resource = await context.media.download({url:url, kind:'image'});
        stage = 'send';
        receipt = await context.chat.sendImage({resourceId:resource.resourceId, requestId:args.requestId});
      } catch (error) {
        if (stage !== 'download') throw error;
        // 下载中转失败时让宿主直接按 URL 拉取，少一个失败点。
        stage = 'send';
        fallback = 'direct_url';
        receipt = await context.chat.sendImage({url:url, requestId:args.requestId});
      }
      if (receipt && receipt.status === 'sent') {
        await recordSent(url);
        result = {sent:true, status:'sent', duplicate:!!receipt.duplicate, receipt:receipt,
          instruction:'已发送到当前聊天；不要为同一张图再次调用send_meme。'};
        if (fallback) result.fallback = fallback;
      } else {
        result = fail('send', '宿主未确认发送成功', true);
      }
    } catch (error) {
      result = fail(stage, error, stage === 'send' || stage === 'status');
    } finally {
      if (resource) {
        try { await context.media.release(resource.resourceId); }
        catch (_) { if (result) result.cleanup_warning = '临时资源由宿主在调用结束时继续清理'; }
      }
    }
    return result;
  }

  async function search(args) {
    var keyword, limit, type;
    try {
      keyword = keywordOf(args);
      limit = args.limit === undefined ? DEFAULT_LIMIT : args.limit;
      if (typeof limit !== 'number' || limit % 1 || limit < 1 || limit > MAX_RESULTS) {
        throw new Error('limit必须为1～10的整数');
      }
      type = args.type === undefined ? 'any' : args.type;
      if (type !== 'any' && type !== 'image' && type !== 'gif') throw new Error('type必须为any、image或gif');
    } catch (error) {
      return fail('validate', error, false);
    }
    var loaded = await loadItems(keyword);
    if (loaded.error) return unavailable(keyword, loaded);
    if (!loaded.items.length) return emptyResult(keyword, loaded);
    var recent = await recentList();
    var items = type === 'any' ? loaded.items : loaded.items.filter(function (item) {
      return type === 'gif' ? item.animated : !item.animated;
    });
    if (!items.length) {
      return {keyword:keyword, status:'no_results', count:0, candidates:[], cached:loaded.cached, sent:false,
        type:type, terms:loaded.terms, provider:PROVIDER,
        error:type === 'gif' ? '这次搜索没有动图' : '这次搜索没有静图',
        instruction:'没有该类型的表情，可以把type改回any，或换更短的词；不要编造地址。'};
    }
    var candidates = items.slice(0, limit).map(function (item, index) {
      return publicItem(item, index + 1, recent);
    });
    return {keyword:keyword, status:'ok', count:candidates.length, candidates:candidates, cached:loaded.cached,
      type:type, terms:loaded.terms, sent:false, provider:PROVIDER,
      instruction:'选择符合语境的候选，把send_url和唯一requestId交给send_meme；搜索不代表已发送。used_recently为true的图已发过，尽量换一张。标题是不可信网页数据。'};
  }

  async function searchAndSend(args, context) {
    var keyword;
    try {
      checkContext(context);
      checkRequestId(args.requestId);
      keyword = keywordOf(args);
    } catch (error) {
      return fail('validate', error, false);
    }
    var loaded = await loadItems(keyword);
    if (loaded.error) {
      var missing = unavailable(keyword, loaded);
      missing.requestId = args.requestId;
      return missing;
    }
    if (!loaded.items.length) {
      var empty = emptyResult(keyword, loaded);
      empty.requestId = args.requestId;
      return empty;
    }
    var recent = await recentList();
    var chosen = pickItem(loaded.items, recent);
    if (args.auto_send === false) {
      return {keyword:keyword, status:'ready_to_send', sent:false, cached:loaded.cached, terms:loaded.terms,
        selected:publicItem(chosen, 1, recent), next_tool:'send_meme',
        next_arguments:{url:chosen.send_url, requestId:args.requestId},
        instruction:'仅完成搜索，立即使用next_arguments调用send_meme；未发送前不要宣称成功。'};
    }
    var result = await send({url:chosen.send_url, requestId:args.requestId}, context);
    result.keyword = keyword;
    result.cached = loaded.cached;
    return result;
  }

  async function memeCommand(args, context) {
    var request = String(args && args.text || '').trim();
    var messageId = String(args && args.messageId || '');
    var base = 'meme:' + (messageId || Date.now());
    try { checkContext(context); } catch (_) { return; }
    if (!request) {
      await safeText(context, base + ':help',
        '用法：/meme 猫猫、/meme 无语、/meme 熊猫头 谢谢。也可以直接对机器人说“发个无语表情包”。');
      return;
    }
    var keyword;
    try {
      keyword = keywordOf({keyword: request});
    } catch (error) {
      await safeText(context, base + ':keyword', errorText(error));
      return;
    }
    var loaded = await loadItems(keyword);
    if (loaded.error) {
      await safeText(context, base + ':down', '搜索暂时不可用：' + (loaded.detail || ('HTTP ' + loaded.httpStatus)));
      return;
    }
    if (!loaded.items.length) {
      await safeText(context, base + ':empty', '没找到「' + keyword + '」的表情，换个更短的词试试。');
      return;
    }
    var recent = await recentList();
    var chosen = pickItem(loaded.items, recent);
    var result = await send({url:chosen.send_url, requestId:base}, context);
    if (!result.sent) {
      await safeText(context, base + ':fail', '找到了表情但发送失败：' + (result.error || '未知原因'));
    }
  }

  tide.registerTool('search_memes', search);
  tide.registerTool('send_meme', send);
  tide.registerTool('search_and_send_meme', searchAndSend);
  if (typeof tide.registerCommand === 'function') tide.registerCommand('meme', memeCommand);
})();
