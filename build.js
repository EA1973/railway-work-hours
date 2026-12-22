#!/usr/bin/env node
/**
 * 构建脚本：src/ 模块 → dist/ 单文件 HTML
 *
 * 用法：
 *   node build.js                 只构建 dist/
 *   node build.js --install       构建 + 同步到打包工程（默认 C:\railway-build）
 *   node build.js --install --build-dir D:\railway-build
 *   RAILWAY_BUILD_DIR=/path/to/build node build.js --install
 *   node build.js --version 7.1.0 临时指定版本号（默认取 package.json）
 *   node build.js --version 1.0.0-release --version-code 80000
 */
const fs = require('fs');
const os = require('os');
const path = require('path');

const ROOT = __dirname;
const SRC = path.join(ROOT, 'src');
const DIST = path.join(ROOT, 'dist');

const args = process.argv.slice(2);
const doInstall = args.includes('--install');
const vIdx = args.indexOf('--version');
const codeIdx = args.indexOf('--version-code');
const buildDirIdx = args.indexOf('--build-dir');
const defaultBuildDir = process.platform === 'win32'
  ? 'C:\\railway-build'
  : path.join(os.homedir(), 'railway-build');
const BUILD_DIR = buildDirIdx >= 0
  ? args[buildDirIdx + 1]
  : (process.env.RAILWAY_BUILD_DIR || defaultBuildDir);

const pkg = JSON.parse(fs.readFileSync(path.join(ROOT, 'package.json'), 'utf8'));
const VERSION = vIdx >= 0 ? args[vIdx + 1] : pkg.version;
const versionMatch = VERSION.match(/^(\d+)\.(\d+)\.(\d+)(?:-[0-9A-Za-z.-]+)?$/);
if (!versionMatch) throw new Error('版本号格式不对：' + VERSION);

const fallbackVersionCode = String(
  [versionMatch[1], versionMatch[2], versionMatch[3]]
    .reduce((a, b) => a + b.padStart(2, '0'), '')
);
const VERSION_CODE = codeIdx >= 0
  ? args[codeIdx + 1]
  : (pkg.android && pkg.android.versionCode != null ? String(pkg.android.versionCode) : fallbackVersionCode);
if (!/^\d+$/.test(VERSION_CODE)) throw new Error('versionCode 必须是正整数：' + VERSION_CODE);

const read = f => fs.readFileSync(path.join(SRC, f), 'utf8').replace(/\r\n/g, '\n');
const exists = f => fs.existsSync(path.join(SRC, f));

const css = read('style.css');
const head = read('index.head.html');
const vendor = read('vendor/jsqr.js');

// 业务模块按顺序拼装；calc.js 必须是纯函数且不依赖 DOM
const MODULES = ['calc.js', 'storage.js', 'app.js'].filter(exists).map(read);

const jsParts = [
  "var APP_VERSION = '" + VERSION + "';",
  '',
  '// ==================== vendor: jsQR ====================',
  vendor.trimEnd(),
  '',
  '// ==================== calc.js ====================',
  MODULES[0] === undefined ? '' : MODULES[0].trimEnd(),
  '',
  '// ==================== storage.js ====================',
  MODULES[1] === undefined ? '' : MODULES[1].trimEnd(),
  '',
  '// ==================== app.js ====================',
  MODULES[2] === undefined ? '' : MODULES[2].trimEnd(),
  ''
];

let html = head
  .replace('<style>\n/*__APP_CSS__*/\n</style>', '<style>\n' + css.trimEnd() + '\n</style>')
  .replace('@@VERSION@@', VERSION);

if (html.indexOf('/*__APP_CSS__*/') >= 0) throw new Error('样式占位符未被替换');
if (html.indexOf('@@VERSION@@') >= 0) throw new Error('版本占位符未被替换');

html = html.replace(/\n+$/, '') +
  '\n\n<script>\n' + jsParts.join('\n') + '\n</script>\n</body>\n</html>\n';

fs.mkdirSync(DIST, { recursive: true });
const outFile = path.join(DIST, 'index.html');
fs.writeFileSync(outFile, html, 'utf8');

// 同时输出带版本号的单文件，便于归档/分发
const namedFile = path.join(DIST, '铁路工时管家_v' + VERSION + '_source.html');
fs.writeFileSync(namedFile, html, 'utf8');

const kb = (html.length / 1024).toFixed(0);
console.log('[build] v' + VERSION + ' (versionCode ' + VERSION_CODE + ')');
console.log('[build] dist/index.html  ' + html.length + ' 字节 (' + kb + ' KB)');
console.log('[build] dist/' + path.basename(namedFile));

if (doInstall) {
  console.log('[install] 打包工程目录: ' + BUILD_DIR);
  const targets = [
    path.join(BUILD_DIR, 'www', 'index.html'),
    path.join(BUILD_DIR, 'platforms', 'android', 'app', 'src', 'main', 'assets', 'www', 'index.html')
  ];
  for (const t of targets) {
    if (!fs.existsSync(path.dirname(t))) { console.log('[install] 跳过（目录不存在）: ' + t); continue; }
    fs.writeFileSync(t, html, 'utf8');
    console.log('[install] → ' + t);
  }

  const cfgPath = path.join(BUILD_DIR, 'config.xml');
  if (fs.existsSync(cfgPath)) {
    let cfg = fs.readFileSync(cfgPath, 'utf8');
    const before = cfg;
    cfg = cfg.replace(/(<widget[^>]*\sversion=")[^"]*(")/, '$1' + VERSION + '$2');
    if (cfg === before) console.log('[install] ⚠ config.xml 未找到 version 属性，请检查');
    else fs.writeFileSync(cfgPath, cfg, 'utf8');
    console.log('[install] config.xml version=' + VERSION);
  }

  const mfPath = path.join(BUILD_DIR, 'platforms', 'android', 'app', 'src', 'main', 'AndroidManifest.xml');
  if (fs.existsSync(mfPath)) {
    let mf = fs.readFileSync(mfPath, 'utf8');
    mf = mf.replace(/android:versionCode="[^"]*"/, 'android:versionCode="' + VERSION_CODE + '"')
           .replace(/android:versionName="[^"]*"/, 'android:versionName="' + VERSION + '"');
    fs.writeFileSync(mfPath, mf, 'utf8');
    console.log('[install] AndroidManifest versionCode=' + VERSION_CODE + ', versionName=' + VERSION);
  }

  // 原生侧：定位权限 + 备份 JS 桥
  const javaSrc = path.join(ROOT, 'android', 'MainActivity.java');
  const javaDst = path.join(BUILD_DIR, 'platforms', 'android', 'app', 'src', 'main', 'java', 'com', 'railway', 'workhours', 'MainActivity.java');
  if (fs.existsSync(javaSrc) && fs.existsSync(path.dirname(javaDst))) {
    fs.writeFileSync(javaDst, fs.readFileSync(javaSrc));
    console.log('[install] MainActivity.java 已同步（含备份桥）');
  }
}