<div align="center">

<img src="assets/app-logo.webp" alt="Galgame SaveData Sync" width="256">

# Galgame SaveData Sync

LAN and self-hosted cloud save sync for Windows, Linux, macOS, and Android, with a Switch Atmosphère cloud client

[![Release](https://img.shields.io/github/v/release/cassian5582/galgame-savedata-cloud-sync?style=flat-square&label=release)](https://github.com/cassian5582/galgame-savedata-cloud-sync/releases)
[![Downloads](https://img.shields.io/github/downloads/cassian5582/galgame-savedata-cloud-sync/total?style=flat-square&logo=github)](https://github.com/cassian5582/galgame-savedata-cloud-sync/releases)
[![License](https://img.shields.io/github/license/cassian5582/galgame-savedata-cloud-sync?style=flat-square)](LICENSE)

[中文](README.md) · English · [日本語](README.ja.md)

[Features](#features) · [Download](#download) · [Quick Start](#quick-start) · [Notes](#notes) · [FAQ](#faq) · [Origin & Acknowledgements](#origin--acknowledgements) · [Development](docs/development.md)

<img src="assets/screenshots/desktop-games.png" alt="macOS desktop game library with a quick-launch button" width="900">

</div>

This project builds on Galgame SaveData Sync by Lambholl, extending its LAN sync features with self-hosted cloud sync, SaveBridge conversion, and a Switch client. Thank you to the original author for making the project open source. [Upstream project](https://github.com/Lambholl/galgame-savedata-sync)

## Features

### Game Library and Quick Launch

Manage games and save folders, search for posters, import games from a peer, and configure desktop game shortcuts. The game menu brings together settings, backup and restore, transfer details, and cloud sync. Android can add `.nomedia` automatically to keep save preview images out of the system gallery.

<p align="center">
  <img src="assets/screenshots/desktop-game-actions.png" alt="Desktop game actions with launch, settings, backup and restore, and cloud sync controls" width="900">
</p>

### LAN Sync and Backups

Discover devices running the local service on the same LAN, connect by QR code or address, and reconnect after address changes. Preview file differences, choose the transfer direction, and decide whether to keep extra target files. Backups can be created manually or before writing, then restored to the device.

<p align="center">
  <img src="assets/screenshots/devices.webp" alt="Devices page on desktop and mobile" width="900">
  <br />
  <img src="assets/screenshots/transfer.webp" alt="Transfer saves, Transfer details, and Backup & restore pages on mobile" width="900">
</p>

### Self-hosted Cloud Sync and Save Conversion

Upload and download saves through a self-hosted cloud server, preview differences, and choose the direction manually. Restore historical cloud backups to a device or roll back the cloud copy.

Games with a matching converter can convert between Windows and Switch save formats, with tool selection and online updates. [SaveBridge](https://github.com/cassian5582/SaveBridge)

<p align="center">
  <img src="assets/screenshots/desktop-cloud-sync.png" alt="Desktop cloud sync page showing a server, cloud games, and a save converter" width="900">
</p>

## Download

Download packages from this repository's Releases page. Available builds and installation requirements are listed in each release. [GitHub Releases](https://github.com/cassian5582/galgame-savedata-cloud-sync/releases)

| Platform | Requirements | Download |
| --- | --- | --- |
| Windows | Windows 10 or later, x64 | [Installer `.exe` / portable `.zip`](https://github.com/cassian5582/galgame-savedata-cloud-sync/releases) |
| Linux | Ubuntu 22.04, Debian 12 or later, x64 | [AppImage / deb](https://github.com/cassian5582/galgame-savedata-cloud-sync/releases) |
| macOS | macOS 11 or later, Apple Silicon / Intel | [arm64 / x64 `.dmg`](https://github.com/cassian5582/galgame-savedata-cloud-sync/releases) |
| Android | Android 11 or later | [Universal APK](https://github.com/cassian5582/galgame-savedata-cloud-sync/releases) |
| Nintendo Switch | Atmosphère and a self-hosted cloud server | [Switch build workflow `.nro` artifact](https://github.com/cassian5582/galgame-savedata-cloud-sync/actions/workflows/switch-build.yml) |

### Windows Notes

**SmartScreen**: The executable is not digitally signed. If Windows SmartScreen appears, click **More info → Run anyway**.

**WebView2 Runtime**: Pre-installed on Windows 11. The Windows 10 installer downloads it automatically if missing; if the portable build fails to open, install the Microsoft Edge WebView2 Runtime first.

### Linux Notes

**AppImage**: Make the file executable (`chmod +x SavedataSync-<version>-linux-amd64.AppImage`) before running. Requires FUSE 2:

- On Ubuntu 22.04 and Debian 12, run `sudo apt install libfuse2` (on newer distributions, the package is `libfuse2t64`).
- Without FUSE 2, run with `APPIMAGE_EXTRACT_AND_RUN=1`.

**deb package**: Install with `sudo apt install ./SavedataSync-<version>-linux-amd64.deb`, which installs the required system dependencies automatically.

### macOS Notes

Choose `macos-arm64.dmg` for Apple Silicon or `macos-x64.dmg` for Intel. Open the disk image and drag the `.app` into Applications. Packages are unsigned and unnotarized, so macOS may display an unidentified-developer warning.

### Nintendo Switch (Atmosphère) Notes

The Switch client syncs saves with other clients through the self-hosted cloud server. Download the `.nro` from this repository's Switch build workflow artifact or follow the development guide to build it locally. Validation on real Atmosphère hardware is pending.

- **Binary and CA certificates**: Place `galgame-cloud-sync.nro` and a Mozilla `cacert.pem` bundle inside `sdmc:/switch/galgame-cloud-sync/`.
- **Server and title aliases**: Copy the [example configuration](apps/switch/config.example.json) to `config/galgame-cloud-sync/config.json` on the SD card (`sdmc:/config/galgame-cloud-sync/config.json` in the app). Set `serverName`, `baseUrl`, and `token`. Use the server address with its port, if needed, without `/api/v1`, and the server's access token. Replace the sample `titleAliases` key with the game's 16-digit hexadecimal Title ID and its value with the cloud game name, or use `{}` when no aliases are needed.
- **Launch & optional Forwarder `.nsp`**: Launch from the Homebrew Menu in Atmosphère (Album or title-override). If you want a Home Menu shortcut icon, wrap a local Forwarder `.nsp` pointing to `sdmc:/switch/galgame-cloud-sync/galgame-cloud-sync.nro` using your own console keys (no proprietary keys are stored in this repository or CI).
- On the game list, press `A` for details, `L` to switch accounts, `Y` to refresh, `R` for logs, and `+` to exit.
- On the details page, press `X` to upload, `Y` to download and overwrite saves, `L` to toggle deleting extra files, `-` to toggle upload backups, `ZL` to select a converter, `ZR` for a manual SD card backup, and `R` to browse backups.
- A protective backup is saved under `sdmc:/config/galgame-cloud-sync/backups/<titleId>/<timestamp>/` before downloads or restores. Set `localBackupKeepCount` in `config.json` to keep between 1 and 4096 backups, with a default of 10.

### Portable Mode

The Windows portable build, Linux AppImage, and macOS `.app` use the system user data directory by default.

Create a `portable_data` folder next to `SavedataSync.exe`, the `.AppImage`, or the `.app` before launching to store data in that folder.

**Data migration**: Enabling portable mode does not move existing data; add your games and devices again.

### Version Compatibility & Upgrades

Starting from `1.0.0`, upgrading keeps your game settings, device links, and backups. Compatibility across version segments:

| Version segment | Changes | Cross-device compatibility |
| --- | --- | --- |
| Patch (`1.0.x`) | Bug fixes | Different patch versions within the same minor version can connect |
| Minor (`1.x.0`) | New features and storage format upgrades | If the sync protocol changed, update both devices to connect |
| Major (`x.0.0`) | Breaking changes that cannot be migrated automatically | Follow the release notes for that version |

## Quick Start

### LAN Sync

1. Connect both devices to the same Wi-Fi network or use a mobile hotspot from one device. Start the local service on one device, then connect from the other using nearby discovery, QR code scan, or manual address entry. Each device connects to one peer at a time.
2. Add the game and choose its save folder on both devices, then link the matching game on the other device in **Game settings**.
3. Quit the game and start a transfer. Review the direction, file differences, extra target files, and backup options in the preview, then begin.

### Self-hosted Cloud Sync

1. Deploy the cloud server and obtain its HTTPS address and access token. Follow the [cloud deployment guide](docs/cloud-sync.md) (in Chinese).
2. Add the server on the desktop or Android **Cloud sync** page, enter its address and token, test the connection, and save. Configure the Switch client using the file described above.
3. Link a local game to its cloud game or create one on the server. Select a matching SaveBridge tool when converting between Windows and Switch saves.
4. Quit the game, choose upload or download, and review the file differences, extra target files, and backup options in the sync preview, then begin.

## Notes

LAN transfers keep extra files in the target folder by default. Switch to delete on the transfer preview screen to make the target match the source.

LAN transfers have backup before writing turned off by default. Enable it on the transfer plan screen or create a manual backup under **Backup & restore**. Up to 10 backups are kept per game by default, and restoring a backup first backs up the current save folder. Cloud sync follows the backup options shown in its preview.

**Android direct file access**: By default, Android accesses folders through system folder authorization, which cannot preserve file modified dates on write and causes written files to still appear as different in the next comparison. Turn on **Direct file access** in Settings and grant **All files access** to speed up large save transfers and preserve modified dates.

**Restricted Android system folders**: Android does not allow selecting folders inside `Android/data` or `Android/obb`.

**`.nomedia`**: You can place `.nomedia` anywhere in save folders; transfers and backups skip it automatically. On Android, you can enable **Add .nomedia automatically** in Settings. Because other folders inside a game directory may also hold images, placing `.nomedia` in a parent folder is recommended.

**Unencrypted LAN traffic**: Devices communicate over plain HTTP **without encryption or pairing passwords**. Use only on trusted networks such as a home LAN, and stop the local service when finished.

### Data Locations & Uninstalling

Default backup locations can be changed in **Settings**.

| Platform / Mode | Paths | On uninstall or deletion |
| --- | --- | --- |
| Windows<br>(installer & portable default) | UI settings: `%APPDATA%\galgame-savedata-sync`<br>Games & devices: `%LOCALAPPDATA%\galgame-savedata-sync\data`<br>Default backups: `%LOCALAPPDATA%\galgame-savedata-sync\backups` | Keeps data and backups |
| Linux<br>(deb & AppImage default) | UI settings: `~/.config/galgame-savedata-sync`<br>Games & devices: `~/.local/share/galgame-savedata-sync/data`<br>Default backups: `~/.local/share/galgame-savedata-sync/backups` | Keeps data and backups |
| macOS | UI settings: `~/Library/Application Support/galgame-savedata-sync/config`<br>Games & devices: `~/Library/Application Support/galgame-savedata-sync/data`<br>Default backups: `~/Library/Application Support/galgame-savedata-sync/backups` | Keeps data and backups |
| Portable mode<br>(with `portable_data`) | UI settings: `portable_data/config`<br>Games & devices: `portable_data/data`<br>Default backups: `portable_data/backups` | Kept (inside `portable_data`) |
| Android | UI settings & data: App private directory<br>Default backups: `Android/data/io.github.galgame.savedatasync/files/backups/` | **Deletes all settings and backups** |

## FAQ

**Nearby device discovery finds nothing**  
Make sure the other device has the local service running and both devices are on the same network. Check whether your router has guest network isolation ("AP isolation") enabled or a firewall is blocking traffic between devices. You can also connect by scanning the QR code or entering the address manually.

**Version mismatch error**  
Update both devices to the same minor version (for example, both on `1.0.x`).

**Single-transfer limit exceeded**  
A single transfer is limited to 1024 files, 256 MiB per file, and 1 GiB total. When **Back up before writing** is enabled, the target folder must also stay within these limits.

**Insufficient storage space**  
Required space covers both incoming files and pre-write backups. Free up storage space or delete old backups and try again.

**Save folder is no longer valid**  
If the folder was moved, renamed, or had its system permission revoked, choose the save folder again in **Game settings**.

## Build from Source

See the [Development Guide](docs/development.md) (in Chinese) for environment setup, source builds, signing, and releases.

## Origin & Acknowledgements

Thank you to Lambholl for open-sourcing Galgame SaveData Sync and providing the foundation for LAN save sync, game library management, and backups. This repository continues development on that foundation. Its documentation covers self-hosted cloud sync, macOS support, and the Switch client. [Lambholl](https://github.com/Lambholl) · [Upstream repository](https://github.com/Lambholl/galgame-savedata-sync)

## License

Licensed under [GNU AGPL v3.0](LICENSE).
