// 按本机平台运行对应的打包脚本：Linux 产出 AppImage/deb，macOS 产出 .app/.dmg，Windows 产出安装包和便携 zip。
const script =
  process.platform === 'linux'
    ? './package-linux.mjs'
    : process.platform === 'darwin'
      ? './package-macos.mjs'
      : './package-windows.mjs'
await import(script)
