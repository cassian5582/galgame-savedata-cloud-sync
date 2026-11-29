<div align="center">

<img src="assets/app-logo.webp" alt="Galgame SaveData Sync" width="256">

# Galgame SaveData Sync

Windows・Linux・macOS・Android 向けの LAN・セルフホスト型クラウドセーブデータ同期ツール。Switch の Atmosphère 向けクラウド同期クライアントも提供します。

[![Release](https://img.shields.io/github/v/release/cassian5582/galgame-savedata-cloud-sync?style=flat-square&label=release)](https://github.com/cassian5582/galgame-savedata-cloud-sync/releases)
[![Downloads](https://img.shields.io/github/downloads/cassian5582/galgame-savedata-cloud-sync/total?style=flat-square&logo=github)](https://github.com/cassian5582/galgame-savedata-cloud-sync/releases)
[![License](https://img.shields.io/github/license/cassian5582/galgame-savedata-cloud-sync?style=flat-square)](LICENSE)

[中文](README.md) · [English](README.en.md) · 日本語

[主な機能](#主な機能) · [ダウンロード](#ダウンロード) · [クイックスタート](#クイックスタート) · [利用上の注意](#利用上の注意) · [よくある質問](#よくある質問) · [派生元と謝辞](#派生元と謝辞) · [開発ガイド](docs/development.md)

<img src="assets/screenshots/desktop-games.png" alt="macOS 版のゲームライブラリとクイック起動ボタン" width="900">

</div>

本プロジェクトは、Lambholl 氏が開発した Galgame SaveData Sync を基に、セルフホスト型クラウド同期、SaveBridge によるセーブデータ変換、Switch クライアントを追加した派生プロジェクトです。原作者のオープンソース公開に感謝いたします。[派生元プロジェクト](https://github.com/Lambholl/galgame-savedata-sync)

## 主な機能

### ゲームライブラリとクイック起動

ゲームとセーブフォルダーの管理、ポスターの検索、接続先からのゲーム取り込み、デスクトップ版でのゲーム起動設定に対応しています。ゲームメニューから設定、バックアップと復元、転送の詳細、クラウド同期を利用できます。Android では `.nomedia` を自動追加し、セーブデータのプレビュー画像がシステムのギャラリーに表示されるのを防げます。

<p align="center">
  <img src="assets/screenshots/desktop-game-actions.png" alt="ゲーム起動、設定、バックアップと復元、クラウド同期をまとめたデスクトップ版の操作メニュー" width="900">
</p>

### LAN 同期とバックアップ

同じ LAN 内でサービスを起動している端末を自動検出し、QR コードやアドレスの手動入力でも接続できます。アドレスが変わった場合は再接続します。転送前にファイルの差分、転送方向、転送先にのみ存在するファイルの扱いを確認できます。手動バックアップ、書き込み前のバックアップ、端末への復元にも対応しています。

<p align="center">
  <img src="assets/screenshots/devices.webp" alt="デスクトップ版とモバイル版の端末画面" width="900">
  <br />
  <img src="assets/screenshots/transfer.webp" alt="モバイル版のセーブデータ転送、転送の詳細、バックアップと復元画面" width="900">
</p>

### セルフホスト型クラウド同期とセーブデータ変換

自分で用意したクラウドサーバーへセーブデータをアップロード・ダウンロードし、差分を確認して同期方向を選べます。クラウドの過去のバックアップは端末に復元でき、クラウド上のデータを過去の状態に戻すこともできます。

対応する変換ツールがあるゲームでは、Windows と Switch のセーブデータ形式を相互変換できます。変換ツールの選択とオンライン更新にも対応しています。[SaveBridge](https://github.com/cassian5582/SaveBridge)

<p align="center">
  <img src="assets/screenshots/desktop-cloud-sync.png" alt="サーバー、クラウド上のゲーム、セーブデータ変換ツールを表示するデスクトップ版のクラウド同期画面" width="900">
</p>

## ダウンロード

インストール用パッケージは本リポジトリの Releases ページからダウンロードしてください。公開されているビルドとインストール条件は各リリースの説明をご確認ください。[GitHub Releases](https://github.com/cassian5582/galgame-savedata-cloud-sync/releases)

| OS・端末 | 動作要件 | ダウンロード |
| --- | --- | --- |
| Windows | Windows 10 以降、x64 | [インストーラー `.exe` / ポータブル版 `.zip`](https://github.com/cassian5582/galgame-savedata-cloud-sync/releases) |
| Linux | Ubuntu 22.04、Debian 12 以降、x64 | [AppImage / deb](https://github.com/cassian5582/galgame-savedata-cloud-sync/releases) |
| macOS | macOS 11 以降、Apple Silicon / Intel | [arm64 / x64 `.dmg`](https://github.com/cassian5582/galgame-savedata-cloud-sync/releases) |
| Android | Android 11 以降 | [全アーキテクチャ共通 APK](https://github.com/cassian5582/galgame-savedata-cloud-sync/releases) |
| Nintendo Switch | Atmosphère とセルフホスト型クラウドサーバー | [Switch build ワークフローの `.nro` 成果物](https://github.com/cassian5582/galgame-savedata-cloud-sync/actions/workflows/switch-build.yml) |

### Windows での実行

実行ファイルにはデジタル署名がありません。Windows SmartScreen が表示された場合は「詳細情報 → 実行」を選択してください。

Windows 11 には WebView2 ランタイムが付属しています。Windows 10 のインストーラーは、未導入の場合に自動でダウンロードします。ポータブル版が起動しない場合は、Microsoft Edge WebView2 ランタイムをインストールしてください。

### Linux での実行

AppImage はダウンロード後に実行権限を付与してください（`chmod +x SavedataSync-<version>-linux-amd64.AppImage`）。実行には FUSE 2 が必要です。

- Ubuntu 22.04 と Debian 12 では `sudo apt install libfuse2` を実行してください。新しいディストリビューションではパッケージ名が `libfuse2t64` の場合があります。
- FUSE 2 をインストールしていない場合は、環境変数 `APPIMAGE_EXTRACT_AND_RUN=1` を設定して実行することもできます。

deb パッケージは `sudo apt install ./SavedataSync-<version>-linux-amd64.deb` でインストールできます。必要なシステム依存パッケージも自動でインストールされます。

### macOS での実行

Apple Silicon では `macos-arm64.dmg`、Intel では `macos-x64.dmg` を選択してください。ディスクイメージを開き、`.app` をアプリケーションフォルダーへドラッグしてください。パッケージは未署名・未公証のため、開発元を確認できないという警告が表示される場合があります。

### Nintendo Switch（Atmosphère）での実行

Switch クライアントはセルフホスト型クラウドサーバーを介して他のクライアントと同期します。本リポジトリの Switch build ワークフローから `.nro` 成果物をダウンロードするか、開発ガイドに従ってビルドしてください。Atmosphère 実機での動作確認は未完了です。

- `galgame-cloud-sync.nro` と Mozilla の CA 証明書バンドル `cacert.pem` を `sdmc:/switch/galgame-cloud-sync/` に配置してください。
- [設定ファイルの例](apps/switch/config.example.json)を SD カードの `config/galgame-cloud-sync/config.json`（アプリ内では `sdmc:/config/galgame-cloud-sync/config.json`）にコピーし、`serverName`、`baseUrl`、`token` を変更してください。`baseUrl` には必要なポート番号を含むサーバーアドレスを `/api/v1` なしで、`token` にはサーバーのアクセストークンを指定します。`titleAliases` のキーをゲームの 16 桁の 16 進数 Title ID に、値をクラウド側のゲーム名に置き換えてください。別名が不要な場合は `{}` にします。
- Atmosphère の Homebrew Menu から起動してください。アルバム、または R ボタンを押しながらタイトルを起動する方法を利用できます。HOME メニューにショートカットを表示する場合は、自分の本体のキーを使い、`sdmc:/switch/galgame-cloud-sync/galgame-cloud-sync.nro` を指す Forwarder `.nsp` をローカルで作成してください。リポジトリと CI に本体のキーは含まれていません。
- ゲーム一覧では `A` で詳細、`L` でアカウント切り替え、`Y` で更新、`R` でログ表示、`+` で終了します。
- 詳細画面では `X` でアップロード、`Y` でダウンロードしてセーブデータを上書き、`L` で余分なファイルの削除を切り替え、`-` でアップロード前のバックアップを切り替えます。`ZL` で変換ツールを選択し、`ZR` で SD カードへ手動バックアップ、`R` でバックアップ一覧を開きます。
- ダウンロードや復元の前に、`sdmc:/config/galgame-cloud-sync/backups/<titleId>/<timestamp>/` に保護用バックアップを作成します。`config.json` の `localBackupKeepCount` で保持数を 1–4096 に設定できます。既定値は 10 です。

### ポータブルモード

Windows のポータブル版、Linux の AppImage、macOS の `.app` は、既定でシステムのユーザーデータフォルダーを使用します。

`SavedataSync.exe`、`.AppImage`、`.app` と同じフォルダーに `portable_data` フォルダーを作成してから起動すると、その中にデータを保存します。

既存のデータは自動で移行されません。ゲームと端末を追加し直してください。

### バージョン互換性と更新

`1.0.0` 以降は、更新後もゲーム設定、端末の関連付け、バックアップを保持します。バージョン番号ごとの互換性は次のとおりです。

| バージョン区分 | 変更内容 | 端末間の互換性 |
| --- | --- | --- |
| パッチ（`1.0.x`） | 不具合修正 | 同じマイナーバージョン内の異なるパッチバージョン間で接続可能 |
| マイナー（`1.x.0`） | 機能追加と保存形式の更新 | 同期プロトコルが変わった場合は両端末の更新が必要 |
| メジャー（`x.0.0`） | 自動移行できない互換性のない変更 | 各リリースの説明に従ってください |

## クイックスタート

### LAN 同期

1. 両端末を同じ Wi-Fi に接続するか、一方の端末でテザリングを有効にします。一方で「この端末のサービスを起動」を選択し、もう一方から近くの端末一覧、QR コード、アドレスの手動入力で接続します。各端末が同時に接続できる相手は 1 台です。
2. 両端末でゲームを追加してセーブフォルダーを選択し、「ゲーム設定」で相手の対応するゲームを関連付けます。
3. 実行中のゲームを終了して転送を開始します。プレビューで方向、ファイル差分、転送先にのみ存在するファイル、バックアップ設定を確認して実行してください。

### セルフホスト型クラウド同期

1. クラウドサーバーを構築し、HTTPS アドレスとアクセストークンを取得します。手順は[クラウド構築ガイド](docs/cloud-sync.md)（中国語）をご覧ください。
2. デスクトップ版または Android 版の「クラウド同期」画面でサーバーを追加し、アドレスとトークンを入力して接続テスト後に保存します。Switch は上記の設定ファイルで接続先を指定します。
3. ローカルのゲームをクラウドのゲームに関連付けるか、サーバー上にゲームを新規作成します。Windows と Switch のセーブデータを変換する場合は、対応する SaveBridge ツールを選択してください。
4. ゲームを終了し、アップロードまたはダウンロードを選択します。同期プレビューでファイル差分、転送先にのみ存在するファイル、バックアップ設定を確認して実行してください。

## 利用上の注意

LAN 転送では、転送先にのみ存在するファイルは既定で保持します。転送先を転送元と完全に一致させる場合は、転送プレビューで削除に切り替えてください。

LAN 転送の書き込み前バックアップは既定で無効です。転送計画画面で有効にするか、「バックアップと復元」から手動で作成してください。ゲームごとに既定で最大 10 個のバックアップを保持し、復元前には現在のセーブフォルダーをバックアップします。クラウド同期はプレビューに表示されるバックアップ設定に従います。

Android は既定でシステムのフォルダーアクセス許可を使って読み書きします。この方法では書き込み時に更新日時を保持できないため、次の比較でも転送したファイルが差分として表示されます。設定の「ファイルを直接読み書き」を有効にし、「全ファイルへのアクセス」を許可すると、大きなセーブデータの読み書きを高速化し、更新日時も保持できます。

Android の制限により、`Android/data` と `Android/obb` 内のフォルダーは選択できません。

セーブフォルダーに `.nomedia` を配置できます。転送とバックアップではこのファイルを除外します。Android では「.nomedia を自動で追加」を有効にできます。ゲーム内の他のフォルダーにも画像がある場合は、親フォルダーに配置してください。

LAN 内の端末間通信は、暗号化とペアリング用パスワードのない平文 HTTP を使用します。自宅などの信頼できるネットワークで利用し、使い終わったらこの端末のサービスを停止してください。

### データの保存場所とアンインストール

バックアップの既定の保存先は設定から変更できます。

| OS・モード | 保存場所 | アンインストール・削除時 |
| --- | --- | --- |
| Windows<br>（インストーラー版とポータブル版の既定） | 画面設定 `%APPDATA%\galgame-savedata-sync`<br>ゲームと端末 `%LOCALAPPDATA%\galgame-savedata-sync\data`<br>既定のバックアップ `%LOCALAPPDATA%\galgame-savedata-sync\backups` | データとバックアップを保持 |
| Linux<br>（deb と AppImage の既定） | 画面設定 `~/.config/galgame-savedata-sync`<br>ゲームと端末 `~/.local/share/galgame-savedata-sync/data`<br>既定のバックアップ `~/.local/share/galgame-savedata-sync/backups` | データとバックアップを保持 |
| macOS | 画面設定 `~/Library/Application Support/galgame-savedata-sync/config`<br>ゲームと端末 `~/Library/Application Support/galgame-savedata-sync/data`<br>既定のバックアップ `~/Library/Application Support/galgame-savedata-sync/backups` | データとバックアップを保持 |
| ポータブルモード<br>（`portable_data` 作成後） | 画面設定 `portable_data/config`<br>ゲームと端末 `portable_data/data`<br>既定のバックアップ `portable_data/backups` | `portable_data` フォルダー内に保持 |
| Android | 画面設定とデータ アプリの内部ストレージ<br>既定のバックアップ `Android/data/io.github.galgame.savedatasync/files/backups/` | **すべての設定とバックアップを削除** |

## よくある質問

**近くの端末が見つからない**

相手のサービスが起動しており、両端末が同じネットワークに接続されているか確認してください。ルーターのゲストネットワーク分離や「AP 分離」、ファイアウォールが端末間通信を妨げていないかも確認してください。QR コードやアドレスの手動入力でも接続できます。

**バージョンが異なると表示される**

両端末を同じマイナーバージョンに更新してください。例えば、両方を `1.0.x` にそろえます。

**1 回の転送上限を超えたと表示される**

1 回の転送は最大 1024 ファイル、1 ファイルあたり 256 MiB、合計 1 GiB までです。書き込み前バックアップを有効にする場合は、転送先のフォルダーも同じ上限内である必要があります。

**空き容量が不足している**

書き込むファイルと書き込み前バックアップの両方に空き容量が必要です。ストレージや古いバックアップを整理してから再試行してください。

**セーブフォルダーが無効になった**

フォルダーの移動、名前の変更、アクセス許可の取り消しがあった場合は、「ゲーム設定」でセーブフォルダーを選び直してください。

## ソースからのビルド

開発環境、ソースからのビルド、署名、リリース手順は[開発ガイド](docs/development.md)（中国語）をご覧ください。

## 派生元と謝辞

LAN セーブデータ同期、ゲームライブラリ、バックアップ機能の基盤となる Galgame SaveData Sync を公開してくださった原作者 Lambholl 氏に感謝いたします。本リポジトリはその基盤を引き継いで開発しており、セルフホスト型クラウド同期、macOS 対応、Switch クライアントについては本リポジトリのドキュメントで説明しています。[Lambholl](https://github.com/Lambholl) · [派生元リポジトリ](https://github.com/Lambholl/galgame-savedata-sync)

## ライセンス

本プロジェクトは [GNU AGPL v3.0](LICENSE) で公開されています。
