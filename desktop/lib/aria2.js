'use strict';
/*
 * 易修下载器 - aria2 引擎（原创代码）
 * aria2 (GPL-2.0-or-later) 只作为独立进程运行，本模块通过其 JSON-RPC 驱动：
 * 随机本地端口 + 随机 secret，只绑 127.0.0.1，子进程 windowsHide 无黑框。
 *
 * 未完成文件方案（防误判）：
 *  下载中文件名加 .part 后缀（aria2 的 out 参数），aria2 的控制文件随之
 *  成为 "<名字>.part.aria2"。完成后才改名为正式文件名，所以目录里看到
 *  正式文件名 = 一定下完了。
 *  与断点续传的兼容性：续传靠的是同一 out 名 + 同一控制文件 +
 *  continue=true，重启后用完全相同的 dir/out 重新 addUri 即可接着下，
 *  不依赖 aria2 的 session 文件。allow-overwrite=true 的语义是
 *  "控制文件不存在时从头下"，控制文件在时仍按 continue 续传，
 *  两者组合正好覆盖崩溃后控制文件丢失的情况。
 */
const http = require('http');
const crypto = require('crypto');
const { spawn } = require('child_process');
const { getFreePort, sleep, clampConnections } = require('./util');
const { t } = require('./i18n');

class Aria2Engine {
  constructor(kernels, options) {
    this.kernels = kernels;
    this.log = (options && options.log) || (() => {});
    this.proc = null;
    this.port = 0;
    this.secret = '';
    this._starting = null;
    this._rpcId = 0;
  }

  isRunning() {
    return !!this.proc && !this.proc.killed && this.proc.exitCode === null;
  }

  async ensureRunning() {
    if (this.isRunning()) return;
    if (this._starting) return this._starting;
    this._starting = this._start().finally(() => {
      this._starting = null;
    });
    return this._starting;
  }

  async _start() {
    const bin = await this.kernels.ensure('aria2');
    this.port = await getFreePort();
    this.secret = crypto.randomBytes(24).toString('hex');
    const args = [
      '--enable-rpc=true',
      '--rpc-listen-all=false',
      `--rpc-listen-port=${this.port}`,
      `--rpc-secret=${this.secret}`,
      '--continue=true',
      '--allow-overwrite=true',
      '--auto-file-renaming=false',
      '--file-allocation=none',
      '--max-concurrent-downloads=5',
      '--max-tries=5',
      '--retry-wait=3',
      // 家里网络 IPv6 经常半通：DNS 有 AAAA 但路由不通，aria2 会
      // 报 unreachable network 且不回退 IPv4（2026-12-27 Drive 直下实测）。
      // 禁用 IPv6 走 IPv4，对绝大多数下载无影响。
      '--disable-ipv6=true',
      '--connect-timeout=30',
      '--timeout=60',
      '--summary-interval=0',
      '--console-log-level=warn',
      '--download-result=hide'
    ];
    this.log(`启动 aria2c，RPC 端口 ${this.port}`);
    const proc = spawn(bin, args, {
      windowsHide: true,
      stdio: ['ignore', 'pipe', 'pipe']
    });
    this.proc = proc;
    proc.stdout.on('data', (d) => this.log('[aria2] ' + String(d).trim()));
    proc.stderr.on('data', (d) => this.log('[aria2] ' + String(d).trim()));
    proc.on('exit', (code) => {
      this.log(`aria2c 已退出，代码 ${code}`);
      if (this.proc === proc) this.proc = null;
    });
    proc.on('error', (err) => {
      this.log(`aria2c 启动失败：${err.message}`);
      if (this.proc === proc) this.proc = null;
    });
    // 等 RPC 就绪（最多约 10 秒）
    const deadline = Date.now() + 10000;
    let lastError = null;
    while (Date.now() < deadline) {
      if (!this.isRunning()) {
        throw new Error(t('aria2ExitedEarly'));
      }
      try {
        await this._rpcRaw('aria2.getVersion', []);
        return;
      } catch (err) {
        lastError = err;
        await sleep(250);
      }
    }
    throw new Error(t('aria2NotReady', { error: lastError ? lastError.message : t('requestTimeout') }));
  }

  _rpcRaw(method, params) {
    const body = JSON.stringify({
      jsonrpc: '2.0',
      id: String(++this._rpcId),
      method,
      params: [`token:${this.secret}`, ...params]
    });
    return new Promise((resolve, reject) => {
      const req = http.request(
        {
          host: '127.0.0.1',
          port: this.port,
          path: '/jsonrpc',
          method: 'POST',
          headers: {
            'Content-Type': 'application/json',
            'Content-Length': Buffer.byteLength(body)
          },
          timeout: 15000
        },
        (res) => {
          const chunks = [];
          res.on('data', (c) => chunks.push(c));
          res.on('end', () => {
            try {
              const json = JSON.parse(Buffer.concat(chunks).toString('utf8'));
              if (json.error) {
                const err = new Error(json.error.message || t('aria2RpcError'));
                err.code = json.error.code;
                reject(err);
              } else {
                resolve(json.result);
              }
            } catch (e) {
              reject(e);
            }
          });
        }
      );
      req.on('timeout', () => req.destroy(new Error(t('aria2RpcTimeout'))));
      req.on('error', reject);
      req.end(body);
    });
  }

  /* RPC 入口：进程不在就先拉起（崩溃后任务层靠 GID 失效感知并重新添加） */
  async rpc(method, params) {
    await this.ensureRunning();
    return this._rpcRaw(method, params || []);
  }

  /*
   * 组装 addUri 选项。多连接：split 与 max-connection-per-server 同步，
   * min-split-size=1M 保证小文件也能拆（太小则 aria2 自动单连接）。
   */
  static buildOptions(task, connections) {
    const conn = clampConnections(connections, 16);
    const options = {
      dir: task.dir,
      continue: 'true',
      split: String(conn),
      'max-connection-per-server': String(conn),
      'min-split-size': '1M',
      'max-tries': '5',
      'retry-wait': '3'
    };
    // 磁力/种子是多文件任务，不指定 out，也不走 .part 方案
    if (!task.isMagnet && task.partName) {
      options.out = task.partName;
    }
    const headers = [];
    const src = task.headers || {};
    for (const [key, value] of Object.entries(src)) {
      if (value && !/^referer$/i.test(key)) headers.push(`${key}: ${value}`);
    }
    if (headers.length) options.header = headers;
    const referer = task.referer || src.Referer || src.referer;
    if (referer) options.referer = referer;
    return options;
  }

  async add(task, connections) {
    const options = Aria2Engine.buildOptions(task, connections);
    return this.rpc('aria2.addUri', [[task.url], options]);
  }

  async tell(gid) {
    return this.rpc('aria2.tellStatus', [
      gid,
      [
        'gid',
        'status',
        'totalLength',
        'completedLength',
        'downloadSpeed',
        'errorCode',
        'errorMessage',
        'files'
      ]
    ]);
  }

  async pause(gid) {
    return this.rpc('aria2.pause', [gid]);
  }

  async unpause(gid) {
    return this.rpc('aria2.unpause', [gid]);
  }

  async remove(gid) {
    // forceRemove 立即停；任务已结束/不存在时忽略错误
    try {
      return await this.rpc('aria2.forceRemove', [gid]);
    } catch (_) {
      return null;
    }
  }

  async shutdown() {
    if (!this.isRunning()) return;
    const proc = this.proc;
    try {
      await this._rpcRaw('aria2.shutdown', []);
    } catch (_) {
      /* 直接杀进程兜底 */
    }
    await sleep(300);
    if (proc.exitCode === null) {
      try {
        proc.kill();
      } catch (_) {}
    }
    if (this.proc === proc) this.proc = null;
  }
}

module.exports = { Aria2Engine };
