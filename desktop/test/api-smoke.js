'use strict';
/*
 * 易修下载器 - 冒烟测试（原创代码）
 * 无 Electron 环境单独启动本机 API 服务模块，注入 mock 任务回调，
 * 验证契约的 health / capture 鉴权 / 管理接口 Bearer 鉴权 / 任务增删查控，
 * 并附带分类、重试阶梯、文件名清洗、引擎参数组装的单元断言。
 * 用法：node test/api-smoke.js（退出码 0 = 全部通过）
 */
const assert = require('assert');
const { createApiServer } = require('../lib/server');
const {
  classifyTask,
  connectionLadder,
  sanitizeFilename,
  parseChecksumList
} = require('../lib/util');
const { Aria2Engine } = require('../lib/aria2');
const { buildArgs, parseLine } = require('../lib/ytdlp');
const { compareVersions } = require('../lib/update');

let passed = 0;
let failed = 0;

async function check(name, fn) {
  try {
    await fn();
    passed++;
    console.log(`PASS ${name}`);
  } catch (err) {
    failed++;
    console.log(`FAIL ${name}：${err.message}`);
  }
}

function unitChecks() {
  return Promise.all([
    check('分类：m3u8 -> yt-dlp/hls', () => {
      assert.deepStrictEqual(classifyTask({ url: 'https://a.com/x.m3u8?t=1' }), {
        engine: 'yt-dlp',
        kind: 'hls'
      });
    }),
    check('分类：mpd -> yt-dlp/dash', () => {
      assert.strictEqual(classifyTask({ url: 'https://a.com/x.mpd' }).engine, 'yt-dlp');
    }),
    check('分类：kind=hls 即使 type=http 也走 yt-dlp', () => {
      assert.strictEqual(
        classifyTask({ url: 'https://a.com/play', kind: 'hls', type: 'http' }).engine,
        'yt-dlp'
      );
    }),
    check('分类：type=video -> yt-dlp', () => {
      assert.strictEqual(
        classifyTask({ url: 'https://a.com/watch', type: 'video' }).engine,
        'yt-dlp'
      );
    }),
    check('分类：视频平台页面 -> yt-dlp', () => {
      assert.strictEqual(
        classifyTask({ url: 'https://www.youtube.com/watch?v=abc' }).engine,
        'yt-dlp'
      );
      assert.strictEqual(
        classifyTask({ url: 'https://www.bilibili.com/video/BV1xx' }).engine,
        'yt-dlp'
      );
    }),
    check('分类：普通文件 -> aria2', () => {
      assert.deepStrictEqual(classifyTask({ url: 'https://a.com/file.zip' }), {
        engine: 'aria2',
        kind: 'http'
      });
    }),
    check('重试阶梯 16->8->4->1', () => {
      assert.deepStrictEqual(connectionLadder(16), [16, 8, 4, 1]);
      assert.deepStrictEqual(connectionLadder(8), [8, 4, 1]);
      assert.deepStrictEqual(connectionLadder(1), [1]);
    }),
    check('文件名清洗（Windows 非法字符/保留名）', () => {
      assert.strictEqual(sanitizeFilename('a<b>c:d.zip'), 'a_b_c_d.zip');
      assert.strictEqual(sanitizeFilename('CON.txt'), '_CON.txt');
      assert.strictEqual(sanitizeFilename('中文 文件.mp4'), '中文 文件.mp4');
      assert.strictEqual(sanitizeFilename(''), 'download');
    }),
    check('校验和清单解析', () => {
      const hash = 'a'.repeat(64);
      const map = parseChecksumList(`${hash}  yt-dlp.exe\n${'b'.repeat(64)} *other.zip\n`);
      assert.strictEqual(map.get('yt-dlp.exe'), hash);
      assert.strictEqual(map.get('other.zip'), 'b'.repeat(64));
    }),
    check('aria2 选项：多连接/续传/.part/请求头', () => {
      const options = Aria2Engine.buildOptions(
        {
          dir: 'C:\\Downloads',
          partName: 'file.zip.part',
          referer: 'https://a.com/page',
          headers: { 'User-Agent': 'UA', Cookie: 'x=1' }
        },
        16
      );
      assert.strictEqual(options.split, '16');
      assert.strictEqual(options['max-connection-per-server'], '16');
      assert.strictEqual(options['min-split-size'], '1M');
      assert.strictEqual(options.continue, 'true');
      assert.strictEqual(options.out, 'file.zip.part');
      assert.strictEqual(options.referer, 'https://a.com/page');
      assert.ok(options.header.includes('Cookie: x=1'));
    }),
    check('yt-dlp 参数：清晰度/分片并发/合并 MP4', () => {
      const args = buildArgs(
        { url: 'https://a.com/v', dir: '/tmp/dl', kind: 'video-platform', quality: '720' },
        '/tmp/kernels/ffmpeg'
      );
      assert.ok(args.includes('bv*[height<=720]+ba[acodec^=mp4a]/bv*[height<=720]+ba/b[height<=720]/b'));
      assert.ok(args.includes('--concurrent-fragments'));
      assert.ok(args.includes('8'));
      assert.ok(args.includes('--merge-output-format'));
      assert.ok(args.includes('mp4'));
      assert.ok(args.includes('--ffmpeg-location'));
      assert.strictEqual(args[args.length - 1], 'https://a.com/v');
    }),
    check('yt-dlp 参数：仅音频抽 MP3', () => {
      const args = buildArgs(
        { url: 'https://a.com/v', dir: '/tmp/dl', kind: 'audio', quality: 'audio' },
        ''
      );
      assert.ok(args.includes('--extract-audio'));
      assert.ok(args.includes('mp3'));
      assert.ok(!args.includes('--merge-output-format'));
    }),
    check('yt-dlp 进度行解析', () => {
      const event = parseLine('YDPROGRESS|1048576|NA|2097152|524288|2');
      assert.strictEqual(event.type, 'progress');
      assert.strictEqual(event.downloaded, 1048576);
      assert.strictEqual(event.total, 2097152);
      assert.strictEqual(event.speed, 524288);
      assert.strictEqual(event.eta, 2);
      assert.deepStrictEqual(parseLine('[Merger] Merging formats into "/tmp/a.mp4"'), {
        type: 'merging',
        filename: 'a.mp4'
      });
    }),
    check('版本号比较', () => {
      assert.strictEqual(compareVersions('0.2.0', '0.1.0'), 1);
      assert.strictEqual(compareVersions('v0.1.0', '0.1.0'), 0);
      assert.strictEqual(compareVersions('0.1.0', '0.2.0'), -1);
    })
  ]);
}

async function apiChecks() {
  const TOKEN = 'smoke-test-token-0123456789abcdef';
  const store = new Map();
  let seq = 0;
  const mockHandlers = {
    createTask(input) {
      const task = {
        id: `task-${++seq}`,
        url: input.url,
        filename: input.filename || 'file.zip',
        kind: input.kind || 'http',
        engine: 'aria2',
        status: 'waiting',
        total: input.size || 0,
        downloaded: 0,
        speed: 0,
        eta: null,
        dir: '/tmp/downloads',
        error: '',
        createdAt: Date.now(),
        connections: 16
      };
      store.set(task.id, task);
      return task;
    },
    listTasks: () => [...store.values()],
    getTask: (id) => store.get(id) || null,
    pauseTask(id) {
      const task = store.get(id);
      if (!task) return null;
      task.status = 'paused';
      return task;
    },
    resumeTask(id) {
      const task = store.get(id);
      if (!task) return null;
      task.status = 'downloading';
      return task;
    },
    deleteTask: (id) => store.delete(id)
  };

  const api = createApiServer({ token: TOKEN, version: '0.1.0', port: 0, handlers: mockHandlers });
  const port = await api.listen();
  const base = `http://127.0.0.1:${port}`;
  const bearer = { Authorization: `Bearer ${TOKEN}`, 'Content-Type': 'application/json' };
  let createdId = '';

  try {
    await check('GET /api/health 无需鉴权', async () => {
      const res = await fetch(`${base}/api/health`);
      assert.strictEqual(res.status, 200);
      const body = await res.json();
      assert.deepStrictEqual(body, { ok: true, name: 'YixiuDownloader', version: '0.1.0' });
    });

    await check('POST /api/capture 无 X-YD-Client 头 -> 403', async () => {
      const res = await fetch(`${base}/api/capture`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ url: 'https://example.com/file.zip' })
      });
      assert.strictEqual(res.status, 403);
    });

    await check('POST /api/capture 带插件头 -> 201 建任务', async () => {
      const res = await fetch(`${base}/api/capture`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', 'X-YD-Client': 'extension' },
        body: JSON.stringify({
          url: 'https://example.com/file.zip',
          filename: 'file.zip',
          kind: 'archive',
          size: 123456
        })
      });
      assert.strictEqual(res.status, 201);
      const body = await res.json();
      assert.strictEqual(body.ok, true);
      assert.ok(body.task.id);
      createdId = body.task.id;
    });

    await check('POST /api/capture 缺 url -> 400', async () => {
      const res = await fetch(`${base}/api/capture`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', 'X-YD-Client': 'extension' },
        body: JSON.stringify({ filename: 'x.zip' })
      });
      assert.strictEqual(res.status, 400);
    });

    await check('GET /api/tasks 无令牌 -> 401', async () => {
      const res = await fetch(`${base}/api/tasks`);
      assert.strictEqual(res.status, 401);
    });

    await check('GET /api/tasks 错误令牌 -> 401', async () => {
      const res = await fetch(`${base}/api/tasks`, {
        headers: { Authorization: 'Bearer wrong-token' }
      });
      assert.strictEqual(res.status, 401);
    });

    await check('GET /api/tasks 带令牌 -> 任务列表', async () => {
      const res = await fetch(`${base}/api/tasks`, { headers: bearer });
      assert.strictEqual(res.status, 200);
      const body = await res.json();
      assert.strictEqual(body.ok, true);
      assert.strictEqual(body.tasks.length, 1);
      assert.strictEqual(body.tasks[0].id, createdId);
    });

    await check('POST /api/tasks 带令牌建任务 -> 201', async () => {
      const res = await fetch(`${base}/api/tasks`, {
        method: 'POST',
        headers: bearer,
        body: JSON.stringify({ url: 'https://example.com/video.m3u8', kind: 'hls' })
      });
      assert.strictEqual(res.status, 201);
    });

    await check('GET /api/tasks/:id 查询单个', async () => {
      const res = await fetch(`${base}/api/tasks/${createdId}`, { headers: bearer });
      assert.strictEqual(res.status, 200);
      const body = await res.json();
      assert.strictEqual(body.task.filename, 'file.zip');
    });

    await check('GET /api/tasks/:id 不存在 -> 404', async () => {
      const res = await fetch(`${base}/api/tasks/nope`, { headers: bearer });
      assert.strictEqual(res.status, 404);
    });

    await check('POST pause / resume 切换状态', async () => {
      let res = await fetch(`${base}/api/tasks/${createdId}/pause`, {
        method: 'POST',
        headers: bearer,
        body: '{}'
      });
      assert.strictEqual(res.status, 200);
      assert.strictEqual((await res.json()).task.status, 'paused');
      res = await fetch(`${base}/api/tasks/${createdId}/resume`, {
        method: 'POST',
        headers: bearer,
        body: '{}'
      });
      assert.strictEqual(res.status, 200);
      assert.strictEqual((await res.json()).task.status, 'downloading');
    });

    await check('POST delete 删除任务', async () => {
      const res = await fetch(`${base}/api/tasks/${createdId}/delete`, {
        method: 'POST',
        headers: bearer,
        body: JSON.stringify({ removeFile: false })
      });
      assert.strictEqual(res.status, 200);
      const after = await fetch(`${base}/api/tasks/${createdId}`, { headers: bearer });
      assert.strictEqual(after.status, 404);
    });

    await check('非法 JSON -> 400', async () => {
      const res = await fetch(`${base}/api/tasks`, {
        method: 'POST',
        headers: bearer,
        body: '{不是json'
      });
      assert.strictEqual(res.status, 400);
    });

    await check('OPTIONS 预检带私有网络许可头', async () => {
      const res = await fetch(`${base}/api/capture`, {
        method: 'OPTIONS',
        headers: {
          Origin: 'chrome-extension://example',
          'Access-Control-Request-Method': 'POST',
          'Access-Control-Request-Private-Network': 'true'
        }
      });
      assert.strictEqual(res.status, 204);
      assert.strictEqual(res.headers.get('access-control-allow-private-network'), 'true');
      assert.ok(
        (res.headers.get('access-control-allow-headers') || '').includes('X-YD-Client')
      );
    });

    await check('未知接口 -> 404', async () => {
      const res = await fetch(`${base}/api/unknown`, { headers: bearer });
      assert.strictEqual(res.status, 404);
    });
  } finally {
    await api.close();
  }
}

(async () => {
  console.log('== 单元断言 ==');
  await unitChecks();
  console.log('== 本机 API 冒烟 ==');
  await apiChecks();
  console.log(`\n结果：通过 ${passed}，失败 ${failed}`);
  process.exit(failed ? 1 : 0);
})().catch((err) => {
  console.error('冒烟测试异常：', err);
  process.exit(1);
});
