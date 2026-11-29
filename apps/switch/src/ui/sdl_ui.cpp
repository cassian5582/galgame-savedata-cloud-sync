#include "ui/sdl_ui.hpp"

#include <algorithm>
#include <string>
#include <vector>

#if defined(__SWITCH__) || defined(SAVEDATA_SYNC_ENABLE_SDL2)
#include <SDL2/SDL.h>
#include <SDL2/SDL_ttf.h>
#endif

#ifdef __SWITCH__
#include <switch.h>
#endif

namespace savedata_sync::sw {

#if defined(__SWITCH__) || defined(SAVEDATA_SYNC_ENABLE_SDL2)

namespace {

constexpr int kScreenWidth = 1280;
constexpr int kScreenHeight = 720;

constexpr SDL_Color kColorBg{20, 23, 30, 255};
constexpr SDL_Color kColorPanel{31, 36, 46, 255};
constexpr SDL_Color kColorHighlight{47, 79, 130, 255};
constexpr SDL_Color kColorText{236, 240, 246, 255};
constexpr SDL_Color kColorMuted{160, 172, 190, 255};
constexpr SDL_Color kColorAccent{110, 196, 152, 255};
constexpr SDL_Color kColorWarning{240, 178, 84, 255};

class SdlSessionGuard {
 public:
  ~SdlSessionGuard() {
    if (ttf_ready_) {
      TTF_Quit();
    }
    if (sdl_ready_) {
      SDL_Quit();
    }
  }

  bool Init() {
    if (SDL_Init(SDL_INIT_VIDEO) != 0) {
      return false;
    }
    sdl_ready_ = true;
    if (TTF_Init() != 0) {
      return false;
    }
    ttf_ready_ = true;
    return true;
  }

 private:
  bool sdl_ready_ = false;
  bool ttf_ready_ = false;
};

struct SdlResources {
  SDL_Window* window = nullptr;
  SDL_Renderer* renderer = nullptr;
  TTF_Font* title_font = nullptr;
  TTF_Font* body_font = nullptr;

  ~SdlResources() {
    if (body_font != nullptr) {
      TTF_CloseFont(body_font);
    }
    if (title_font != nullptr) {
      TTF_CloseFont(title_font);
    }
    if (renderer != nullptr) {
      SDL_DestroyRenderer(renderer);
    }
    if (window != nullptr) {
      SDL_DestroyWindow(window);
    }
  }
};

void DrawRect(SDL_Renderer* renderer, int x, int y, int w, int h, SDL_Color color) {
  SDL_SetRenderDrawColor(renderer, color.r, color.g, color.b, color.a);
  SDL_Rect rect{x, y, w, h};
  SDL_RenderFillRect(renderer, &rect);
}

void DrawText(SDL_Renderer* renderer,
              TTF_Font* font,
              const std::string& text,
              int x,
              int y,
              SDL_Color color) {
  if (font == nullptr || text.empty()) {
    return;
  }
  SDL_Surface* surface = TTF_RenderUTF8_Blended(font, text.c_str(), color);
  if (surface == nullptr) {
    return;
  }
  SDL_Texture* texture = SDL_CreateTextureFromSurface(renderer, surface);
  if (texture != nullptr) {
    SDL_Rect dst{x, y, surface->w, surface->h};
    SDL_RenderCopy(renderer, texture, nullptr, &dst);
    SDL_DestroyTexture(texture);
  }
  SDL_FreeSurface(surface);
}

std::string FormatSyncStats(const SyncPlan& plan) {
  const std::size_t changes = plan.upload_files.size() + plan.download_files.size();
  return "待传输 " + std::to_string(changes) + " 项（" +
         std::to_string(plan.total_transfer_bytes / 1024ULL) + " KB），删除 " +
         std::to_string(plan.delete_files.size()) + " 项";
}

void RenderHeader(SDL_Renderer* renderer,
                  TTF_Font* title_font,
                  TTF_Font* body_font,
                  const AppController& controller) {
  DrawRect(renderer, 0, 0, kScreenWidth, 74, kColorPanel);
  DrawText(renderer, title_font, "Galgame Cloud Sync (Switch)", 36, 18, kColorText);

  std::string right_badge = controller.IsCloudConnected() ? "云端已连接" : "云端未连接";
  if (controller.Account().has_value()) {
    right_badge += " | 账号: " + controller.Account()->nickname;
    if (controller.Accounts().size() > 1) {
      right_badge += " (L切换)";
    }
  }
  DrawText(renderer, body_font, right_badge, 680, 24,
           controller.IsCloudConnected() ? kColorAccent : kColorWarning);
}

void RenderFooter(SDL_Renderer* renderer,
                  TTF_Font* body_font,
                  const AppController& controller,
                  const std::string& hints) {
  DrawRect(renderer, 0, kScreenHeight - 92, kScreenWidth, 92, kColorPanel);
  DrawText(renderer, body_font, "状态: " + controller.StatusMessage(), 36, kScreenHeight - 80,
           kColorText);
  DrawText(renderer, body_font, hints, 36, kScreenHeight - 44, kColorMuted);
}

void RenderGameList(SDL_Renderer* renderer,
                    TTF_Font* body_font,
                    const AppController& controller) {
  const auto& games = controller.MatchedGames();
  if (games.empty()) {
    DrawText(renderer, body_font,
             "未发现已安装游戏或尚未加载配置，请按 (+) 退出检查 sdmc:/config/galgame-cloud-sync/",
             48, 120, kColorWarning);
    return;
  }

  constexpr int kVisibleRows = 11;
  const std::size_t selected = controller.SelectedGameIndex();
  const std::size_t start =
      (selected >= kVisibleRows) ? (selected - kVisibleRows + 1) : 0;
  const std::size_t end = std::min(games.size(), start + kVisibleRows);

  int y = 96;
  for (std::size_t i = start; i < end; ++i) {
    const bool is_sel = (i == selected);
    if (is_sel) {
      DrawRect(renderer, 36, y - 4, kScreenWidth - 72, 42, kColorHighlight);
    }

    const auto& item = games[i];
    std::string tag;
    SDL_Color tag_color = kColorMuted;
    if (item.local_title.has_value() && item.cloud_game.has_value()) {
      tag = "双端已匹配 rev " + std::to_string(item.cloud_game->revision);
      tag_color = kColorAccent;
    } else if (item.local_title.has_value()) {
      tag = "仅本机（首次上传将在云端新建）";
      tag_color = kColorText;
    } else {
      tag = "仅云端 rev " + std::to_string(item.cloud_game->revision);
      tag_color = kColorWarning;
    }

    DrawText(renderer, body_font, item.display_name, 52, y, kColorText);
    DrawText(renderer, body_font, tag, 760, y, tag_color);
    y += 46;
  }
}

void RenderGameDetail(SDL_Renderer* renderer,
                      TTF_Font* body_font,
                      const AppController& controller) {
  const auto& games = controller.MatchedGames();
  const auto& insp = controller.Inspection();
  if (controller.SelectedGameIndex() >= games.size() || !insp.has_value()) {
    return;
  }
  const auto& item = games[controller.SelectedGameIndex()];

  DrawRect(renderer, 36, 96, kScreenWidth - 72, 510, kColorPanel);
  DrawText(renderer, body_font, "游戏名称: " + item.display_name, 56, 118, kColorText);
  if (item.local_title.has_value()) {
    DrawText(renderer, body_font,
             "Title ID: " + item.local_title->title_id_hex +
                 (item.is_alias_matched ? "（别名映射）" : ""),
             56, 156, kColorMuted);
  }
  DrawText(renderer, body_font,
           "本机条目数: " + std::to_string(insp->local_entries.size()) + " | SD 卡保护备份: " +
               std::to_string(insp->local_backups.size()) + " 份",
           56, 198, kColorText);

  if (item.cloud_game.has_value()) {
    DrawText(renderer, body_font,
             "云端版本: rev " + std::to_string(item.cloud_game->revision) + " | 云端备份: " +
                 std::to_string(insp->cloud_backups.size()) + " 份",
             56, 236, kColorAccent);
    const std::string conv_label = item.cloud_game->converter_id.has_value()
                                       ? ("[ZL] 存档转换: " + *item.cloud_game->converter_id)
                                       : "[ZL] 存档转换: 未启用";
    DrawText(renderer, body_font, conv_label, 56, 272,
             item.cloud_game->converter_id.has_value() ? kColorAccent : kColorMuted);
  } else {
    DrawText(renderer, body_font, "云端版本: 尚未创建目录", 56, 236, kColorWarning);
  }

  if (insp->upload_plan.has_value()) {
    DrawText(renderer, body_font, "[X] 上传到云端: " + FormatSyncStats(*insp->upload_plan), 56, 318,
             kColorText);
  }
  if (insp->download_plan.has_value()) {
    DrawText(renderer, body_font, "[Y] 下载并覆盖 save:/: " + FormatSyncStats(*insp->download_plan),
             56, 356, kColorText);
  }
  DrawText(renderer, body_font,
           std::string("[L] 删除目标多余文件: ") + (controller.ShouldDeleteExtras() ? "开启" : "关闭"),
           56, 404, kColorMuted);
  DrawText(renderer, body_font,
           std::string("[-] 上传前云端备份: ") +
               (controller.ShouldBackupOnUpload() ? "开启" : "关闭"),
           56, 440, kColorMuted);
  if (item.local_title.has_value()) {
    DrawText(renderer, body_font, "[ZR] 立即创建 SD 卡手动备份", 56, 476, kColorMuted);
  }
  DrawText(renderer, body_font, "[R] 浏览 SD 卡与云端备份列表", 56, 512, kColorMuted);
}

void RenderBackupDetail(SDL_Renderer* renderer,
                        TTF_Font* body_font,
                        const AppController& controller) {
  const auto& detail = controller.InspectedBackup();
  if (!detail.has_value()) {
    DrawText(renderer, body_font, "未加载备份文件清单", 48, 120, kColorWarning);
    return;
  }

  DrawRect(renderer, 36, 96, kScreenWidth - 72, 510, kColorPanel);
  DrawText(renderer, body_font,
           detail->title + " | ID: " + detail->backup_id + " (" +
               std::to_string(detail->files.size()) + " 文件 / " +
               std::to_string(detail->total_bytes / 1024ULL) + " KB)",
           56, 116, kColorAccent);

  if (detail->files.empty()) {
    DrawText(renderer, body_font, "该备份不包含文件", 56, 168, kColorMuted);
    return;
  }

  constexpr std::size_t kVisibleRows = 10;
  const std::size_t start = controller.BackupManifestScrollOffset();
  const std::size_t end = std::min(detail->files.size(), start + kVisibleRows);
  int y = 164;
  for (std::size_t i = start; i < end; ++i) {
    const auto& f = detail->files[i];
    std::string rel;
    for (std::size_t s = 0; s < f.path.size(); ++s) {
      if (s > 0) {
        rel += "/";
      }
      rel += f.path[s];
    }
    DrawText(renderer, body_font, rel, 56, y, kColorText);
    DrawText(renderer, body_font, std::to_string(f.size_bytes) + " B", 980, y, kColorMuted);
    y += 42;
  }
}

void RenderConverters(SDL_Renderer* renderer,
                      TTF_Font* body_font,
                      const AppController& controller) {
  DrawRect(renderer, 36, 96, kScreenWidth - 72, 510, kColorPanel);
  const auto& catalog = controller.ConverterCatalog();
  std::string header = "存档转换工具管理";
  if (catalog.has_value()) {
    header += " | 工具数: " + std::to_string(catalog->converters.size());
    if (catalog->git_commit.has_value()) {
      header += " | 提交: " + catalog->git_commit->substr(0, 7);
    }
  }
  DrawText(renderer, body_font, header, 56, 114, kColorAccent);

  const std::size_t total =
      1 + (catalog.has_value() ? catalog->converters.size() : static_cast<std::size_t>(0));
  constexpr std::size_t kVisibleRows = 9;
  const std::size_t selected = controller.SelectedConverterIndex();
  const std::size_t start = (selected >= kVisibleRows) ? (selected - kVisibleRows + 1) : 0;
  const std::size_t end = std::min(total, start + kVisibleRows);

  int y = 160;
  for (std::size_t i = start; i < end; ++i) {
    if (i == selected) {
      DrawRect(renderer, 50, y - 4, kScreenWidth - 100, 40, kColorHighlight);
    }
    if (i == 0) {
      DrawText(renderer, body_font, "关闭存档转换（仅按单平台原样同步）", 66, y, kColorText);
    } else {
      const auto& conv = catalog->converters[i - 1];
      std::string label = conv.name + " [" + conv.id + "]";
      if (conv.version.has_value()) {
        label += " v" + *conv.version;
      }
      DrawText(renderer, body_font, label, 66, y, kColorText);
    }
    y += 44;
  }
}

void RenderBackups(SDL_Renderer* renderer,
                   TTF_Font* body_font,
                   const AppController& controller) {
  const auto& insp = controller.Inspection();
  if (!insp.has_value()) {
    return;
  }

  const bool cloud = controller.IsViewingCloudBackups();
  DrawText(renderer, body_font,
           cloud ? "备份类型: [云端历史备份]   (L/R 或左右切换 SD 卡保护备份)"
                 : "备份类型: [SD 卡写前保护备份]   (L/R 或左右切换云端备份)",
           48, 96, kColorAccent);

  const std::size_t total = cloud ? insp->cloud_backups.size() : insp->local_backups.size();
  if (total == 0) {
    DrawText(renderer, body_font, "暂无可用备份记录", 48, 154, kColorMuted);
    return;
  }

  constexpr int kVisibleRows = 10;
  const std::size_t selected = controller.SelectedBackupIndex();
  const std::size_t start = (selected >= kVisibleRows) ? (selected - kVisibleRows + 1) : 0;
  const std::size_t end = std::min(total, start + kVisibleRows);

  int y = 146;
  for (std::size_t i = start; i < end; ++i) {
    if (i == selected) {
      DrawRect(renderer, 36, y - 4, kScreenWidth - 72, 40, kColorHighlight);
    }
    if (cloud) {
      const auto& b = insp->cloud_backups[i];
      DrawText(renderer, body_font,
               b.backup_id + "  |  " + b.reason + "  (" + std::to_string(b.file_count) + " 文件)",
               52, y, kColorText);
    } else {
      const auto& b = insp->local_backups[i];
      DrawText(renderer, body_font,
               b.backup_id + "  (" + std::to_string(b.file_count) + " 文件 / " +
                   std::to_string(b.total_bytes / 1024ULL) + " KB)",
               52, y, kColorText);
    }
    y += 44;
  }
}

void RenderConfirmModal(SDL_Renderer* renderer,
                        TTF_Font* title_font,
                        TTF_Font* body_font,
                        const AppController& controller) {
  DrawRect(renderer, 140, 210, kScreenWidth - 280, 250, kColorPanel);
  DrawText(renderer, title_font, "确认高风险写操作", 180, 240, kColorWarning);
  DrawText(renderer, body_font, controller.ConfirmPrompt(), 180, 310, kColorText);
  DrawText(renderer, body_font, "[A] 确认执行      [B] 取消返回", 180, 390, kColorAccent);
}

void RenderStatusLog(SDL_Renderer* renderer,
                     TTF_Font* body_font,
                     const AppController& controller) {
  DrawRect(renderer, 36, 96, kScreenWidth - 72, 510, kColorPanel);
  const auto& logs = controller.Logs();
  const std::size_t start = logs.size() > 11 ? logs.size() - 11 : 0;
  int y = 114;
  for (std::size_t i = start; i < logs.size(); ++i) {
    DrawText(renderer, body_font, logs[i], 52, y, kColorText);
    y += 42;
  }
}

void RenderFrame(const SdlResources& res, const AppController& controller) {
  SDL_SetRenderDrawColor(res.renderer, kColorBg.r, kColorBg.g, kColorBg.b, kColorBg.a);
  SDL_RenderClear(res.renderer);

  RenderHeader(res.renderer, res.title_font, res.body_font, controller);
  std::string hints;
  switch (controller.Screen()) {
    case UiScreen::kGameList:
      RenderGameList(res.renderer, res.body_font, controller);
      hints = "A 进入 | X 删云端游戏 | Y 刷新 | L 切账号 | R 日志 | (+) 退出";
      break;
    case UiScreen::kGameDetail:
      RenderGameDetail(res.renderer, res.body_font, controller);
      hints = "X 上传 | Y 下载 | L 删多余 | - 云备份 | ZL 转换器 | ZR 手动备份 | R 备份 | B 返回";
      break;
    case UiScreen::kBackups:
      RenderBackups(res.renderer, res.body_font, controller);
      hints = "左右/L/R 切类型 | A 恢复或回滚 | X 手动备份或云备份覆写本机 | Y 删除 | ZL 清单 | B 返回";
      break;
    case UiScreen::kBackupDetail:
      RenderBackupDetail(res.renderer, res.body_font, controller);
      hints = "上下滚动查看文件清单 | B 返回备份列表";
      break;
    case UiScreen::kConverters:
      RenderConverters(res.renderer, res.body_font, controller);
      hints = "A 应用转换器 | Y 在线更新工具库 | B 返回详情";
      break;
    case UiScreen::kConfirmAction:
      if (controller.ReturnScreen() == UiScreen::kGameList) {
        RenderGameList(res.renderer, res.body_font, controller);
      } else if (controller.ReturnScreen() == UiScreen::kBackups) {
        RenderBackups(res.renderer, res.body_font, controller);
      } else {
        RenderGameDetail(res.renderer, res.body_font, controller);
      }
      RenderConfirmModal(res.renderer, res.title_font, res.body_font, controller);
      hints = "A 确认执行 | B 取消";
      break;
    case UiScreen::kStatusLog:
      RenderStatusLog(res.renderer, res.body_font, controller);
      hints = "B / R 返回游戏列表 | (+) 退出";
      break;
  }
  RenderFooter(res.renderer, res.body_font, controller, hints);
  SDL_RenderPresent(res.renderer);
}

#ifdef __SWITCH__

bool LoadSwitchFonts(SdlResources& res) {
  ::PlFontData font_data{};
  if (R_FAILED(::plGetSharedFontByType(&font_data, PlSharedFontType_ChineseSimplified))) {
    if (R_FAILED(::plGetSharedFontByType(&font_data, PlSharedFontType_Standard))) {
      return false;
    }
  }
  SDL_RWops* rw_title = SDL_RWFromConstMem(font_data.address, static_cast<int>(font_data.size));
  SDL_RWops* rw_body = SDL_RWFromConstMem(font_data.address, static_cast<int>(font_data.size));
  if (rw_title == nullptr || rw_body == nullptr) {
    if (rw_title != nullptr) {
      SDL_RWclose(rw_title);
    }
    if (rw_body != nullptr) {
      SDL_RWclose(rw_body);
    }
    return false;
  }
  res.title_font = TTF_OpenFontRW(rw_title, 1, 26);
  res.body_font = TTF_OpenFontRW(rw_body, 1, 20);
  return res.title_font != nullptr && res.body_font != nullptr;
}

#endif

}  // namespace

Result<void> SdlSwitchUi::Run(AppController& controller) {
  SdlSessionGuard sdl_guard;
  if (!sdl_guard.Init()) {
    return Result<void>::Err("UI_INIT_FAILED", std::string("初始化 SDL2 失败: ") + SDL_GetError());
  }

  SdlResources res;
  res.window = SDL_CreateWindow("Galgame Cloud Sync", SDL_WINDOWPOS_CENTERED,
                                SDL_WINDOWPOS_CENTERED, kScreenWidth, kScreenHeight,
                                SDL_WINDOW_SHOWN);
  if (res.window == nullptr) {
    return Result<void>::Err("UI_INIT_FAILED", "创建 SDL 窗口失败");
  }
  res.renderer = SDL_CreateRenderer(
      res.window, -1, SDL_RENDERER_ACCELERATED | SDL_RENDERER_PRESENTVSYNC);
  if (res.renderer == nullptr) {
    return Result<void>::Err("UI_INIT_FAILED", "创建 SDL 渲染器失败");
  }

#ifdef __SWITCH__
  if (!LoadSwitchFonts(res)) {
    return Result<void>::Err("FONT_INIT_FAILED", "加载 Horizon OS 简体中文系统字体失败");
  }
  ::padConfigureInput(1, HidNpadStyleSet_NpadStandard);
  ::PadState pad{};
  ::padInitializeDefault(&pad);
#endif

  while (!controller.ShouldExit()) {
    SDL_Event ev;
    while (SDL_PollEvent(&ev) != 0) {
      if (ev.type == SDL_QUIT) {
        controller.HandleButton(UiButton::kPlus);
      } else if (ev.type == SDL_KEYDOWN) {
        switch (ev.key.keysym.sym) {
          case SDLK_UP:
            controller.HandleButton(UiButton::kUp);
            break;
          case SDLK_DOWN:
            controller.HandleButton(UiButton::kDown);
            break;
          case SDLK_LEFT:
            controller.HandleButton(UiButton::kLeft);
            break;
          case SDLK_RIGHT:
            controller.HandleButton(UiButton::kRight);
            break;
          case SDLK_RETURN:
            controller.HandleButton(UiButton::kConfirm);
            break;
          case SDLK_ESCAPE:
            controller.HandleButton(UiButton::kBack);
            break;
          case SDLK_x:
            controller.HandleButton(UiButton::kActionX);
            break;
          case SDLK_y:
            controller.HandleButton(UiButton::kActionY);
            break;
          case SDLK_l:
            controller.HandleButton(UiButton::kShoulderL);
            break;
          case SDLK_r:
            controller.HandleButton(UiButton::kShoulderR);
            break;
          case SDLK_q:
            controller.HandleButton(UiButton::kTriggerZL);
            break;
          case SDLK_e:
            controller.HandleButton(UiButton::kTriggerZR);
            break;
          case SDLK_MINUS:
            controller.HandleButton(UiButton::kMinus);
            break;
          default:
            break;
        }
      }
    }

#ifdef __SWITCH__
    if (!::appletMainLoop()) {
      break;
    }
    ::padUpdate(&pad);
    const u64 k_down = ::padGetButtonsDown(&pad);
    if ((k_down & HidNpadButton_Plus) != 0) {
      controller.HandleButton(UiButton::kPlus);
    } else if ((k_down & HidNpadButton_Minus) != 0) {
      controller.HandleButton(UiButton::kMinus);
    } else if ((k_down & HidNpadButton_AnyUp) != 0) {
      controller.HandleButton(UiButton::kUp);
    } else if ((k_down & HidNpadButton_AnyDown) != 0) {
      controller.HandleButton(UiButton::kDown);
    } else if ((k_down & HidNpadButton_AnyLeft) != 0) {
      controller.HandleButton(UiButton::kLeft);
    } else if ((k_down & HidNpadButton_AnyRight) != 0) {
      controller.HandleButton(UiButton::kRight);
    } else if ((k_down & HidNpadButton_A) != 0) {
      controller.HandleButton(UiButton::kConfirm);
    } else if ((k_down & HidNpadButton_B) != 0) {
      controller.HandleButton(UiButton::kBack);
    } else if ((k_down & HidNpadButton_X) != 0) {
      controller.HandleButton(UiButton::kActionX);
    } else if ((k_down & HidNpadButton_Y) != 0) {
      controller.HandleButton(UiButton::kActionY);
    } else if ((k_down & HidNpadButton_L) != 0) {
      controller.HandleButton(UiButton::kShoulderL);
    } else if ((k_down & HidNpadButton_R) != 0) {
      controller.HandleButton(UiButton::kShoulderR);
    } else if ((k_down & HidNpadButton_ZL) != 0) {
      controller.HandleButton(UiButton::kTriggerZL);
    } else if ((k_down & HidNpadButton_ZR) != 0) {
      controller.HandleButton(UiButton::kTriggerZR);
    }
#endif

    RenderFrame(res, controller);
    SDL_Delay(16);
  }

  return Result<void>::Ok();
}

#else

Result<void> SdlSwitchUi::Run(AppController&) {
  return Result<void>::Err("UI_UNAVAILABLE", "SDL2 界面仅在 Switch 或启用 SDL2 构建时可用");
}

#endif

}  // namespace savedata_sync::sw
