# 正式发布说明

## 签名密钥

- 密钥类型：PKCS12（`.p12`）
- 密钥别名：`railway-release`
- 算法：RSA 2048
- 本地目录：`release-signing/`（已加入 `.gitignore`，不提交 Git）

`release-signing/` 内包含密钥库和本机签名属性文件。**密钥库与密码必须另行离线备份**；密钥丢失后将无法向同一应用包名发布可覆盖升级的新版本。

## 版本号规则

- 展示版本名取 `package.json` 的 `version`，允许 `1.0.0-release` 这类后缀。
- Android 内部 `versionCode` 取 `package.json` 的 `android.versionCode`，必须始终单调递增；版本名改为 `1.0.0` 时不能把 `versionCode` 回退为 `10000`。
- 也可临时覆盖：`node build.js --version 1.0.0-release --version-code 80000`。

## 构建前检查

```powershell
npm test
npm run install:apk
```

确认 `C:\railway-build\platforms\android\release-signing.properties` 存在，并指向有效的 `.p12` 文件。

## 构建 APK 与 AAB

```powershell
$env:JAVA_HOME='C:\Program Files\Microsoft\jdk-17.0.20.8-hotspot'
$env:ANDROID_HOME='C:\Android'
$env:ANDROID_SDK_ROOT='C:\Android'

Set-Location 'C:\railway-build\platforms\android'
& 'C:\Android\gradle-8.14.2\bin\gradle.bat' clean assembleRelease bundleRelease --console=plain
```

产物位置：

- APK：`app/build/outputs/apk/release/app-release.apk`
- AAB：`app/build/outputs/bundle/release/app-release.aab`

## 校验 APK 签名

```powershell
& 'C:\Android\build-tools\36.0.0\apksigner.bat' verify --verbose --print-certs `
  'C:\railway-build\platforms\android\app\build\outputs\apk\release\app-release.apk'
```

## 从 debug 测试版迁移到正式版

正式 release 包与此前 debug APK 使用不同签名，不能直接覆盖安装。请先在应用内导出备份，然后卸载 debug 版，再安装 release 包并恢复备份。
