#ifndef SAVEDATA_SYNC_SW_UI_SDL_UI_HPP_
#define SAVEDATA_SYNC_SW_UI_SDL_UI_HPP_

#include "core/cloud_models.hpp"
#include "ui/app_controller.hpp"

namespace savedata_sync::sw {

/**
 * @brief 基于 SDL2 + SDL2_ttf 的 Switch 1280x720 原生手柄菜单界面。
 *
 * 编译期未启用 `__SWITCH__` 或 `SAVEDATA_SYNC_ENABLE_SDL2` 时返回 `UI_UNAVAILABLE` 错误。
 */
class SdlSwitchUi {
 public:
  /** @brief 启动渲染与输入事件主循环，直到请求退出或发生图形初始化失败。 */
  [[nodiscard]] Result<void> Run(AppController& controller);
};

}  // namespace savedata_sync::sw

#endif
