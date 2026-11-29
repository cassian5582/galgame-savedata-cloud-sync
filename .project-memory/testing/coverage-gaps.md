---
doc_type: coverage-gaps
status: active
updated: 2026-11-29
tags: [测试缺口]
---

# 测试覆盖缺口

只记录当前尚未验证的场景，或已通过 `coding-standards` 测试规范“长期测试测什么”门槛的高风险回归缺口；没有新增长期自动化测试本身不算缺口。只为覆盖边缘场景的未测项不登记。验证或闭环后删掉这一行。

| 缺口 | 风险 | 怎样补 | 状态 |
| --- | --- | --- | --- |
| Switch `.nro` GitHub Actions 产物检查与 Atmosphère 真机验收 | 本地 `devkitA64` 交叉编译与 NRO 校验已通过，但 `account` / `ns` 列表、`fsdevMountSaveData` / `fsdevCommitDevice`、`libcurl` + `cacert.pem` TLS 及 SDL2 中文共享字体真机渲染尚未运行验证 | 推送后检查 `.github/workflows/switch-build.yml` 产物，并在已破解 Atmosphère 真机实测读取、上传、写前备份与恢复 | open |
| Android 端云同步 Gradle Checkstyle、JUnit 单元、Android Lint、APK 构建与真机验收 | 本机缺少 Android SDK 与真机，已完成 `tsc`、ESLint、Prettier、Vite 构建及纯 JDK 类的 `javac` 校验与自检，尚未在真实 Android 构建链验证 `CloudSyncPlugin` / `CloudSyncRuntime` 编译、Checkstyle 规则与端到端云同步、云备份恢复和 `TransferService` 保活行为 | 在 CI 运行 Gradle Checkstyle、`pnpm android:unit` 与 `pnpm android:test` 调试/Release APK 构建，并在真机实测登录/绑定、双向云同步与云备份恢复 | open |
