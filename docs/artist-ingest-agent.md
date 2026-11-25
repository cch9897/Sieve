# Artist Pool Ingest API — Agent 对接文档

sieve「画师」页的定向爬取池。你（agent）负责按画师清单爬图，通过本文档的 API 把图+元数据推进来；池子与主图库完全隔离，用户在 Web 页（导航「画师」tab）浏览、打标、导出。

- Base URL: `http://<sieve-host>:8780`（本机也可 `http://127.0.0.1:8780`）
- 数据落点：独立 `artist_images.db` + 独立存储目录，不影响主图库统计与模型

---

## 1. 认证

只有 `POST /api/artist/ingest` 需要认证，其余读接口（清单/统计）内网裸奔。

```
Authorization: Bearer <ARTIST_INGEST_TOKEN>
```

Token 在 sieve 宿主机的 `~/projects/booru-gallery/.env` 里，键名 `ARTIST_INGEST_TOKEN`（部署时向运维索取，不要写进公开仓库）。

- 缺 token / token 错误 → `401 {"detail":"invalid ingest token"}`
- 服务端未配置 token → `503 ingest disabled`

---

## 2. 典型工作流

```
1. GET  /api/artist/artists          → 拉画师清单，过滤 enabled=1，按 liked_count 降序作为爬取优先级
2. 对每个画师爬图（booru/pixiv 等，自选渠道）
3. 逐张 POST /api/artist/ingest      → 服务端去重后落库
4. （可选）GET /api/artist/labeler/stats → 上报/监控池子水位
```

ingest 自动行为：
- 提交了一个清单里没有的 `artist` 名字 → 自动注册进清单（note=auto-registered）
- 重复图不会重复入库也不会报错，响应 `status: "duplicate"`，幂等安全，可放心重试

---

## 3. 拉画师清单

```
GET /api/artist/artists
```

响应：

```json
{
  "total": 283,
  "artists": [
    {
      "name": "sincos",
      "liked_count": 66,
      "enabled": 1,
      "note": "",
      "pooled": 128,
      "pool_liked": 12,
      "last_ingested": "2026-09-15 08:45:22",
      "cover_thumb_url": "/api/artist/thumb/3"
    }
  ]
}
```

字段含义：

| 字段 | 说明 |
|---|---|
| `name` | 画师 booru 规范名（下划线小写）。爬取和 ingest 都用这个 |
| `liked_count` | 用户在主图库点过多少张喜欢，**爬取优先级依据** |
| `enabled` | 1=在爬取范围内，0=用户停用了，跳过 |
| `pooled` | 池内已有该画师多少张（可做增量爬取的水位参考） |
| `last_ingested` | 最近一次该画师入库时间（可做增量爬取的 checkpoint） |

---

## 4. 提交图片

```
POST /api/artist/ingest
Content-Type: multipart/form-data
Authorization: Bearer <token>
```

### 表单字段

| 字段 | 必填 | 说明 |
|---|---|---|
| `file` | ✅ | 图片二进制。支持 jpg/jpeg/png/gif/webp/avif/bmp/mp4/webm，单文件 ≤64MB |
| `artist` | ✅ | 画师规范名（与清单一致；新名字会自动注册进清单） |
| `source` | 强烈建议 | 来源站，小写：`danbooru` / `yandere` / `gelbooru` / `konachan` / `pixiv` / 其他自定义 |
| `source_id` | 强烈建议 | 来源站的帖子 ID。**(source, source_id) 是去重键之一**，给了才能真正幂等 |
| `rating` | 否 | `s`/`q`/`e`/`g`（≤8 字符） |
| `score` | 否 | 来源站分数，整数 |
| `tags` | 否 | 空格或逗号分隔的标签串，画师标签建议带 `artist:xxx` 前缀（与主库口径一致） |
| `post_created_at` | 否 | 原帖发布时间，ISO 格式最佳（≤40 字符），用于「发布时间」排序 |
| `url` | 否 | 原帖 URL，用户在 Lightbox 里可跳转 |

### URL 参数

| 参数 | 默认 | 说明 |
|---|---|---|
| `phash` | `1` | `?phash=0` 关闭感知哈希去重（只在明确要收变体时用） |

### 响应

**成功入库：**

```json
{"ok": true, "status": "inserted", "id": 128}
```

**重复（幂等，非错误）：**

```json
{"ok": true, "status": "duplicate", "id": 97, "reason": "sha256"}
```

| reason | 含义 |
|---|---|
| `sha256` | 池内已有完全相同文件 |
| `source_id` | 池内已有同 (source, source_id) |
| `phash_main` | 与**主图库**某图感知哈希距离 ≤5（带 `hamming` 字段）。主图库爬过的图不会再进池 |
| `phash_pool` | 与**池内**某图距离 ≤5 |

**错误：**

| 状态码 | 含义 |
|---|---|
| 400 | 空文件 / 不支持的格式 |
| 401 | token 缺失或错误 |
| 413 | 超过 64MB |
| 422 | 缺少 `file` 字段（multipart 结构错误） |
| 503 | 服务端未配置 token |

4xx/5xx 时 `status` 不会出现，按 HTTP 状态码处理即可。

### 去重行为须知

- phash 口径 = 主图库 crawler 完全一致（phash 16×16，汉明 ≤5）。**轻微编辑变体（resize/crop/再压缩）抓不到**，这是系统级口径，不是 bug
- 视频（mp4/webm）不算 phash，只走 sha256 + source_id
- 同一批图重复推送是安全的（三种去重都幂等），网络重试不用去重判断

---

## 5. 示例

### curl

```bash
TOKEN="向运维索取"
curl -X POST http://<sieve-host>:8780/api/artist/ingest \
  -H "Authorization: Bearer $TOKEN" \
  -F "file=@/tmp/12345.jpg" \
  -F "artist=sincos" \
  -F "source=danbooru" \
  -F "source_id=7654321" \
  -F "rating=s" \
  -F "score=158" \
  -F "tags=artist:sincos 1girl solo" \
  -F "post_created_at=2026-09-01T12:34:56" \
  -F "url=https://danbooru.donmai.us/posts/7654321"
```

### Python（批量，带限速与重试）

```python
import time
import requests

BASE = "http://<sieve-host>:8780"
TOKEN = "向运维索取"
HEADERS = {"Authorization": f"Bearer {TOKEN}"}

def fetch_watchlist():
    r = requests.get(f"{BASE}/api/artist/artists", timeout=30)
    r.raise_for_status()
    return [a for a in r.json()["artists"] if a["enabled"] == 1]

def ingest(path: str, artist: str, source: str, source_id: str,
           rating="", score=None, tags="", post_created_at="", url="",
           max_retries=3):
    data = {"artist": artist, "source": source, "source_id": source_id,
            "rating": rating, "tags": tags,
            "post_created_at": post_created_at, "url": url}
    if score is not None:
        data["score"] = str(score)
    for attempt in range(max_retries):
        try:
            with open(path, "rb") as f:
                r = requests.post(f"{BASE}/api/artist/ingest",
                                  headers=HEADERS, data=data,
                                  files={"file": f}, timeout=120)
            if r.status_code == 200:
                return r.json()           # inserted / duplicate
            if r.status_code in (400, 401, 413, 422):
                return {"ok": False, "error": r.status_code, "detail": r.json().get("detail")}
            # 5xx: retry
        except requests.RequestException:
            pass
        time.sleep(2 ** attempt)
    return {"ok": False, "error": "retry_exhausted"}

# 主循环示例
artists = fetch_watchlist()               # 已按 liked_count 降序
for a in artists:
    for post in crawl(a["name"]):         # 你自己的爬取逻辑
        result = ingest(post.file, a["name"], post.source, post.id,
                        rating=post.rating, score=post.score,
                        tags=post.tags, post_created_at=post.created_at,
                        url=post.url)
        time.sleep(0.5)                   # 限速，别打满
```

---

## 6. 监控

```
GET /api/artist/labeler/stats
```

```json
{"liked": 12, "disliked": 30, "skipped": 5,
 "total_images": 1024, "artists_with_images": 87, "unlabeled": 977}
```

---

## 7. 注意事项

1. **artist 名字用 booru 规范名**（下划线小写，如 `ningen_mame`），与清单保持一致；中文/日文原名会产生清单分叉
2. `source_id` 尽量给来源站的真实帖子 ID 且全局唯一；别用自增序号（换源就撞）
3. 单张 ingest 是同步处理（含 phash 比对 48k 主库哈希，毫秒级），无需批量接口；0.5s/张节奏足够
4. 不要并发打同一个端点超过 ~4 线程（SQLite 写入串行化，并发高只会排队）
5. 爬到的图**先别在本地自己删重**——服务端的 phash_main 会拦主图库已有图，这正是它的用途；你只管推
6. Token 泄露 = 任何人都能往池子灌图。只走内网，别写进会外发的日志
