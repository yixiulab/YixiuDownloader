// 易修下载器插件逻辑自检：分类 / 分片过滤 / 平台页识别 / 文件名 / 黑名单
// 运行：node test/sniff-test.js（在 extension/ 目录下）
import assert from 'node:assert/strict';
import {
  classify, detectPlatformPage, filenameFrom, formatSize, isBlacklisted,
  isFragmentUrl, normalizeResourceKey, parseSize, shouldKeepResource,
} from '../lib/sniff.js';

let passed = 0;
function check(name, fn) {
  fn();
  passed++;
  console.log(`  ✓ ${name}`);
}

console.log('分类 classify');
check('m3u8 按扩展名识别为 hls', () => {
  assert.equal(classify('https://cdn.example.com/live/index.m3u8?token=abc', ''), 'hls');
});
check('m3u8 按 MIME 识别为 hls（无扩展名）', () => {
  assert.equal(classify('https://cdn.example.com/playlist?id=9', 'application/vnd.apple.mpegurl'), 'hls');
});
check('mpd 识别为 dash', () => {
  assert.equal(classify('https://cdn.example.com/manifest.mpd', 'application/dash+xml'), 'dash');
});
check('mp4/webm 识别为 video', () => {
  assert.equal(classify('https://example.com/a/movie.mp4', 'video/mp4'), 'video');
  assert.equal(classify('https://example.com/a/clip.webm', ''), 'video');
});
check('mp3/flac 识别为 audio', () => {
  assert.equal(classify('https://example.com/song.mp3', 'audio/mpeg'), 'audio');
  assert.equal(classify('https://example.com/song.flac', ''), 'audio');
});
check('zip/7z/iso 识别为 archive', () => {
  assert.equal(classify('https://example.com/pack.zip', 'application/zip'), 'archive');
  assert.equal(classify('https://example.com/pack.7z', ''), 'archive');
  assert.equal(classify('https://example.com/disc.iso', ''), 'archive');
});
check('pdf/docx/epub 识别为 document', () => {
  assert.equal(classify('https://example.com/book.pdf', 'application/pdf'), 'document');
  assert.equal(classify('https://example.com/doc.docx', ''), 'document');
  assert.equal(classify('https://example.com/book.epub', ''), 'document');
});
check('exe/apk 识别为 file', () => {
  assert.equal(classify('https://example.com/setup.exe', ''), 'file');
  assert.equal(classify('https://example.com/app.apk', ''), 'file');
});
check('接口 JSON / 页面 / 图片 / 脚本不收', () => {
  assert.equal(classify('https://example.com/api/list', 'application/json'), null);
  assert.equal(classify('https://example.com/page', 'text/html'), null);
  assert.equal(classify('https://example.com/pic.png', 'image/png'), null);
  assert.equal(classify('https://example.com/app.js', 'application/javascript'), null);
  assert.equal(classify('https://example.com/style.css', 'text/css'), null);
});
check('octet-stream 仅 attachment 时收为 file', () => {
  assert.equal(classify('https://example.com/download?id=3', 'application/octet-stream'), null);
  assert.equal(
    classify('https://example.com/download?id=3', 'application/octet-stream', { attachment: true }),
    'file',
  );
});
check('非 http(s) 不收', () => {
  assert.equal(classify('blob:https://example.com/1234', 'video/mp4'), null);
  assert.equal(classify('data:video/mp4;base64,AAAA', 'video/mp4'), null);
});

console.log('分片过滤 isFragmentUrl / shouldKeepResource');
check('.ts / .m4s 分片过滤', () => {
  assert.equal(isFragmentUrl('https://cdn.example.com/hls/seg001.ts'), true);
  assert.equal(isFragmentUrl('https://cdn.example.com/dash/chunk-42.m4s'), true);
  assert.equal(shouldKeepResource({ url: 'https://cdn.example.com/hls/seg001.ts', mime: 'video/mp2t', size: 900000 }).keep, false);
});
check('videoplayback 块请求过滤', () => {
  assert.equal(isFragmentUrl('https://rr1---sn-abc.googlevideo.com/videoplayback?id=x&range=0-999'), true);
  assert.equal(isFragmentUrl('https://example.com/videoplayback?itag=22'), true);
});
check('range / sq 查询参数过滤', () => {
  assert.equal(isFragmentUrl('https://cdn.example.com/v.mp4?range=1000-2000'), true);
  assert.equal(isFragmentUrl('https://cdn.example.com/v.mp4?sq=17'), true);
});
check('分片命名 seg-12.mp4 / init.mp4 过滤，正常 mp4 保留', () => {
  assert.equal(isFragmentUrl('https://cdn.example.com/seg-12.mp4'), true);
  assert.equal(isFragmentUrl('https://cdn.example.com/init.mp4'), true);
  assert.equal(isFragmentUrl('https://cdn.example.com/movie-2024.mp4'), false);
  assert.equal(shouldKeepResource({ url: 'https://cdn.example.com/movie.mp4', mime: 'video/mp4', size: 50 * 1024 * 1024 }).keep, true);
});
check('过小媒体过滤，清单不受大小影响', () => {
  assert.equal(shouldKeepResource({ url: 'https://example.com/tiny.mp4', mime: 'video/mp4', size: 40 * 1024 }).keep, false);
  assert.equal(shouldKeepResource({ url: 'https://example.com/beep.mp3', mime: 'audio/mpeg', size: 8 * 1024 }).keep, false);
  const hls = shouldKeepResource({ url: 'https://example.com/live.m3u8', mime: 'application/x-mpegurl', size: 800 });
  assert.equal(hls.keep, true);
  assert.equal(hls.category, 'hls');
});
check('API JSON 噪音过滤', () => {
  assert.equal(shouldKeepResource({ url: 'https://example.com/api/feed', mime: 'application/json', size: 5000 }).keep, false);
});

console.log('平台页识别 detectPlatformPage');
check('各平台视频页命中', () => {
  const cases = [
    ['https://www.youtube.com/watch?v=abc123', 'youtube'],
    ['https://youtu.be/abc123', 'youtube'],
    ['https://www.youtube.com/shorts/abc123', 'youtube'],
    ['https://www.bilibili.com/video/BV1xx411c7mD', 'bilibili'],
    ['https://www.tiktok.com/@someone/video/7300000000000000000', 'tiktok'],
    ['https://x.com/someone/status/1700000000000000000', 'x'],
    ['https://www.reddit.com/r/videos/comments/abc123/title/', 'reddit'],
    ['https://vimeo.com/123456789', 'vimeo'],
    ['https://www.twitch.tv/videos/1234567890', 'twitch'],
    ['https://www.instagram.com/reel/Cabc123/', 'instagram'],
    ['https://www.facebook.com/watch?v=123456', 'facebook'],
    ['https://www.dailymotion.com/video/x8abcde', 'dailymotion'],
  ];
  for (const [url, platform] of cases) {
    assert.equal(detectPlatformPage(url)?.platform, platform, url);
  }
});
check('平台首页/列表页不误判', () => {
  assert.equal(detectPlatformPage('https://www.youtube.com/'), null);
  assert.equal(detectPlatformPage('https://www.youtube.com/results?search_query=test'), null);
  assert.equal(detectPlatformPage('https://www.bilibili.com/'), null);
  assert.equal(detectPlatformPage('https://www.tiktok.com/@someone'), null);
  assert.equal(detectPlatformPage('https://x.com/home'), null);
  assert.equal(detectPlatformPage('https://www.twitch.tv/directory'), null);
  assert.equal(detectPlatformPage('https://example.com/watch?v=abc'), null);
});

console.log('文件名 / 大小 / 黑名单');
check('Content-Disposition 文件名优先（含 UTF-8 编码）', () => {
  assert.equal(
    filenameFrom({ url: 'https://example.com/dl?id=1', disposition: 'attachment; filename="report.pdf"', category: 'document' }),
    'report.pdf',
  );
  assert.equal(
    filenameFrom({ url: 'https://example.com/dl?id=1', disposition: "attachment; filename*=UTF-8''%E4%B8%AD%E6%96%87.zip", category: 'archive' }),
    '中文.zip',
  );
});
check('URL 路径文件名与标题兜底', () => {
  assert.equal(filenameFrom({ url: 'https://example.com/a/movie%20one.mp4', category: 'video' }), 'movie one.mp4');
  assert.equal(filenameFrom({ url: 'https://example.com/stream', title: '我的视频', category: 'hls' }), 'stream.m3u8');
  assert.equal(filenameFrom({ url: 'https://example.com/', title: '页面标题', category: 'video-platform' }), '页面标题');
});
check('parseSize 取 Content-Range total', () => {
  assert.equal(parseSize([{ name: 'Content-Range', value: 'bytes 0-999/123456' }]), 123456);
  assert.equal(parseSize([{ name: 'Content-Length', value: '2048' }]), 2048);
  assert.equal(parseSize([]), 0);
});
check('黑名单命中域名与子域名', () => {
  assert.equal(isBlacklisted('https://example.com/a.zip', ['example.com']), true);
  assert.equal(isBlacklisted('https://cdn.example.com/a.zip', ['example.com']), true);
  assert.equal(isBlacklisted('https://notexample.com/a.zip', ['example.com']), false);
  assert.equal(isBlacklisted('https://example.com/a.zip', []), false);
});
check('去重键去掉分片参数，formatSize 正常', () => {
  assert.equal(
    normalizeResourceKey('https://cdn.example.com/v.mp4?range=0-9&token=a#x'),
    normalizeResourceKey('https://cdn.example.com/v.mp4?token=a'),
  );
  assert.equal(formatSize(0), '未知大小');
  assert.equal(formatSize(1536), '1.5 KB');
  assert.equal(formatSize(50 * 1024 * 1024), '50 MB');
});

console.log(`\n全部通过：${passed} 组断言`);
