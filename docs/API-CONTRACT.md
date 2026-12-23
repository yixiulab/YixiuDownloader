# 易修下载器本机 API 契约 v0.1（内部开发约定）

桌面端在本机启动 HTTP 服务，默认端口 **37652**，只绑 `127.0.0.1`。

## 鉴权
- `POST /api/capture`（插件专用）：必须带请求头 `X-YD-Client: extension`，否则 403。
- 其余 `/api/*` 管理接口：必须带 `Authorization: Bearer <token>`。令牌由桌面端首次启动随机生成，存用户数据目录 `api-token.txt`，界面设置页可查看/复制。
- `GET /api/health` 无需鉴权，返回 `{ok:true,name:"YixiuDownloader",version:"0.1.2"}`。

## 建任务
`POST /api/capture` 与 `POST /api/tasks` 请求体相同（JSON）：
```json
{
  "url": "https://example.com/file.zip",
  "filename": "file.zip",
  "kind": "http | hls | dash | video-platform | audio | archive | document | file",
  "mime": "application/zip",
  "size": 123456,
  "referer": "https://example.com/page",
  "pageUrl": "https://example.com/page",
  "title": "页面标题",
  "headers": {"User-Agent": "...", "Cookie": "..."},
  "quality": "best | 1080 | 720 | audio",
  "type": "auto | http | video"
}
```
只有 `url` 必填。返回 `201 {ok:true,task:{...}}`。

任务类型判定（桌面端）：`type=video` 或 `kind=video-platform` 或 URL 是已知视频平台页面 → yt-dlp；`kind=hls/dash` 或 .m3u8/.mpd → yt-dlp（分片并发+ffmpeg 合并 MP4）；其余 → aria2。

## 查/控任务（需 Bearer）
- `GET /api/tasks` → `{ok:true,tasks:[...]}`
- `GET /api/tasks/:id`
- `POST /api/tasks/:id/pause` `/resume` `/delete`（delete 带 `{"removeFile":false}` 可选）

## 任务对象
```json
{"id":"...","url":"...","filename":"...","kind":"http","engine":"aria2|yt-dlp",
 "status":"waiting|downloading|paused|merging|done|error",
 "total":123,"downloaded":45,"speed":678,"eta":9,"dir":"C:\\...\\Downloads",
 "error":"","createdAt":0,"connections":16}
```
