# 表情包联网搜索

**版本：1.1.0 · 作者：yutan123**

让 SkyTide 机器人从[斗了个图](https://www.dogetu.com)搜索表情包，并把选中的图片发到当前聊天。插件无需额外配置、账号或 API Key。

## 1.1.0 更新

- **一次调用直接发送**：`search_and_send_meme` 默认搜索后立刻发图，不再需要 AI 二次调用；需要先看候选时传 `auto_send: false`。
- **超时与回退**：搜索请求带 20 秒超时，403/429/5xx 同一次调用内重试一次；下载中转失败时改为让宿主直接按 URL 发送。
- **`/meme` 命令**：聊天里直接输入 `/meme 猫猫`，不经过 AI，零 token。命令需要 `chat.read` 权限。
- **避免连发同一张**：用私有存储记录最近 20 张已发送的图，选图时优先避开。
- **质量过滤**：过滤“加QQ / 加微信 / 扫码”等站点广告图、重复图和同标题结果，多图按标题相关度排序。
- **同义词扩展**：内置 `resources/synonyms.json`，`猫猫 → 猫、喵`；结果少于 3 张时自动换词再搜。
- **动图筛选**：`search_memes` 新增 `type: any | image | gif`。
- **结构变化可诊断**：站点改版时返回 `parser_mismatch`，并保留兜底解析，不再静默变成“没有结果”。
- **测试**：新增 `test/meme_search.test.cjs`（13 项，基于官方 SDK mock）。

## 安装或更新

1. 下载 `skytide_meme_search-1.1.0.zip`，无需解压。
2. 在 SkyTide 打开「侧边栏 → 插件 → 导入」，选中该 ZIP。已安装旧版时，用卡片上的「从本地 ZIP 更新」。
3. 启用插件，并确认要使用它的机器人可以调用该插件。如果机器人同时启用了其他表情包插件，可以关闭旧插件，避免选错工具。

## 使用

自然语言（AI 调工具）：

- 发一张无语表情包。
- 找一张猫猫抱抱的表情包发给我。
- 发一个开心的动图表情包。

命令（不经过 AI，最快）：

```text
/meme 无语
/meme 熊猫头
/meme            → 返回用法提示
```

## 工具

| 工具 | 作用 |
| --- | --- |
| `search_memes(keyword, limit, type)` | 只搜索，返回候选（`send_url`、标题、是否动图、`used_recently`），不发送 |
| `send_meme(url, requestId)` | 把候选图片发到当前聊天；`requestId` 同一消息重试时复用 |
| `search_and_send_meme(keyword, requestId, auto_send)` | 搜索并直接发送（默认）；`auto_send: false` 只返回候选 |

发送是否需要动图，由 `search_memes` 的 `type` 控制；`send_meme` 只接受本站 `send_url`。

### 返回状态

| status | 含义 |
| --- | --- |
| `ok` | 搜索成功，`candidates` 有内容 |
| `no_results` | 该关键词没有结果，换更短的词 |
| `parser_mismatch` | 页面里找不到结果列表，站点结构可能变化 |
| `unavailable` | 网络失败或被站点限制（403/429/5xx） |
| `sent` | 已发送并写入聊天（`sent: true`） |
| `ready_to_send` | `auto_send: false` 时只完成搜索 |
| `failed` | 未发送，`stage` 说明失败环节 |
| `delivery_unconfirmed` | 发送结果未确认，复用原 `requestId` 查询 |

## 常见问题

- **机器人只回了文字，没有图片**：确认插件已启用且机器人有权使用；`sent` 为 `true` 才算发送成功，搜到候选不等于已发送。
- **没有匹配结果**：换更短的情绪词或角色名。插件不会用普通照片凑结果。
- **卡片显示「运行异常」**：这是 SkyTide 宿主的插件运行时被关闭（独立进程被系统回收）后的状态，与本插件逻辑无关；在插件页关闭再启用即可恢复。
- **提示网站不可用或图片下载失败**：搜索和下载依赖第三方网站，网站故障、页面变化或限制访问都会影响使用。
- **`/meme` 没反应**：确认该机器人已启用本插件（命令按机器人范围生效）。

## 同义词表

`resources/synonyms.json` 是 `{"主词": ["主词", "别名", ...]}` 结构。加入自己常用的说法即可扩展搜索；每个词最多扩展 3 个检索词，前 3 个结果足够时不会追加请求。

## 联网与隐私

插件只连接 `https://www.dogetu.com`，搜索时会把关键词发送给该站，并从该站下载表情图片。插件不读取聊天历史；`recent_sent` 只保存本插件发送过的图片地址，用于避免连发同一张。图片版权归原权利人所有，公开可访问不代表可以商用。

## 开发

```sh
node --test test/            # 需要 SDK mock：设置 SKYTIDE_SDK_MOCK 指向 sdk/mock.cjs
python3 tools/pack_plugin.py <本目录> --check
```

`test/` 目录只用于开发，打包时可以删除；生成的 ZIP 需要把 `manifest.json` 放在根目录。
