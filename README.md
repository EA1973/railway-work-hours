# 铁路工时管家

面向机车乘务员（司机/副司机）的单机离线安卓应用：记录出勤、工时、乘务费用与超劳，自动结算、自动定位出勤地点。数据只存在手机本地，不联网、不上传。

当前版本：**v7.1.0**

## 目录结构

```
工时/
├─ src/
│  ├─ index.head.html      页面骨架（含 @@VERSION@@ 与 /*__APP_CSS__*/ 占位符）
│  ├─ style.css            样式
│  ├─ vendor/jsqr.js       二维码识别库（扫码录入依赖，勿删）
│  ├─ calc.js              纯计算层：工时/计薪周期/发薪日/超劳/站点判定
│  ├─ storage.js           数据层：计薪年分键、迁移、备份结构
│  └─ app.js               UI 层：渲染、事件、扫码、定位交互
├─ tests/                  node --test 单元测试
├─ android/MainActivity.java  原生侧：定位权限 + 备份 JS 桥
├─ build.js                构建脚本
├─ dist/                   构建产物（gitignore）
├─ PRD.md                  需求与版本记录
└─ package.json            版本号唯一来源
```

## 开发命令

```powershell
npm test                 # 单元测试（纯计算 + 存储）
node build.js            # 构建 dist/index.html
node build.js --install   # 构建并同步到打包工程，同时写入 config.xml / AndroidManifest 版本号
```

版本号只改 `package.json` 的 `version`，构建时自动写入页面页脚、`config.xml`、`AndroidManifest.xml`。

## 打包 APK

本机没有 Cordova CLI，直接用 gradle：

```powershell
$env:JAVA_HOME = "C:\Program Files\Microsoft\jdk-17.0.20.8-hotspot"
$env:ANDROID_HOME = "C:\Android"
cd C:\railway-build\platforms\android
& "C:\Android\gradle-8.14.2\bin\gradle.bat" assembleDebug
```

产物：`C:\railway-build\platforms\android\app\build\outputs\apk\debug\app-debug.apk`（debug 签名）。

## 数据存储规则

- 工时按**计薪年**分键存储（`__railway_work_hours_y2026`），读写只碰当年数据，避免单键越滚越大。
- 计薪周期为上月 26 日至本月 25 日；12-26 及以后归下一计薪年，所以 12-26~01-25 的班次只落一个键。
- 旧版单键数据首次启动自动迁移，旧键保留 30 天；迁移期间读取会合并旧键并按 id 去重。
- 单条写入是崩溃安全的：先写新键成功，再从旧键剔除，最坏情况只是短暂重复，不会丢记录。
- 写入失败（空间满等）会直接提示，不再静默丢弃。

## 首页打卡

- 点击「出勤」后填写出勤车次和机车，确认时才记录出勤；两项均必填。
- 点击「退勤」会带出出勤时填写的车次、机车，可修改后确认；取消不会退勤，也不会生成工时。
- 退勤确认后自动结算工时，车次、机车、出勤地点和起退时间写入同一条工时记录。
- 工时列表展示机车，支持按机车搜索；手工补录和历史记录编辑也可填写机车。

## 出勤地点

只记录四个地点，定位就近归属：

| 地点 | 判定 |
|------|------|
| 西宁机务段 | 最近点归属 |
| 柯柯乘务公寓 | 东经 97°58′–98°30′、北纬 36°50′–37°06′ 矩形范围内直接判定，范围外按最近 |
| 格尔木机务段 | 最近点归属，与折返段相距 3km 内时统一归此处避免跳变 |
| 格尔木南折返段 | 最近点归属 |

离四地超过 50km 时，打卡卡片会标红提示「请确认」，防止 GPS 漂移误打卡。

## 备份

设置页「导出备份」：手机上写入 `Downloads/铁路工时管家备份/`（固定文件名覆盖，不产生副本）；浏览器环境自动降级为文件下载。设置页会显示上次备份时间，超过 7 天转黄、14 天转红。

## 版本归档

v4.0 ~ v6.4.0 的历史单文件已用 git tag 归档，仓库只保留 `src/` 一套主源码，`dist/` 由构建生成、不入库。