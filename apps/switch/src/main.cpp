#include <cstdio>
#include <iostream>
#include <memory>

#include "platform/curl_transport.hpp"
#include "platform/switch_library.hpp"
#include "platform/switch_save_fs.hpp"
#include "ui/app_controller.hpp"
#include "ui/sdl_ui.hpp"

#ifdef __SWITCH__
#include <curl/curl.h>
#include <switch.h>
#endif

namespace savedata_sync::sw {
namespace {

#ifdef __SWITCH__

/// RAII 管理 Horizon OS 系统服务、网络套接字与 `libcurl` 全局生命周期，按逆序退出。
class SwitchServicesGuard {
 public:
  SwitchServicesGuard() {
    socket_ready_ = R_SUCCEEDED(::socketInitializeDefault());
    curl_ready_ = (curl_global_init(CURL_GLOBAL_DEFAULT) == 0);
    // Homebrew 读取本机账号使用系统服务，避免 acc:u0 对当前应用身份的登记要求。
    account_result_ = ::accountInitialize(AccountServiceType_System);
    account_ready_ = R_SUCCEEDED(account_result_);
    ns_ready_ = R_SUCCEEDED(::nsInitialize());
    pl_ready_ = R_SUCCEEDED(::plInitialize(PlServiceType_User));
  }

  ~SwitchServicesGuard() {
    if (pl_ready_) {
      ::plExit();
    }
    if (ns_ready_) {
      ::nsExit();
    }
    if (account_ready_) {
      ::accountExit();
    }
    if (curl_ready_) {
      curl_global_cleanup();
    }
    if (socket_ready_) {
      ::socketExit();
    }
  }

  SwitchServicesGuard(const SwitchServicesGuard&) = delete;
  SwitchServicesGuard& operator=(const SwitchServicesGuard&) = delete;

  /** @brief 返回系统账号服务的初始化结果，失败时包含 Horizon 错误码。 */
  [[nodiscard]] Result<void> CheckAccountService() const {
    if (account_ready_) {
      return Result<void>::Ok();
    }
    char code[11] = {};
    std::snprintf(code, sizeof(code), "0x%08X", static_cast<unsigned int>(account_result_));
    return Result<void>::Err("ACCOUNT_ERROR", std::string("初始化账号服务 acc:u1 失败，Result=") + code);
  }

 private:
  ::Result account_result_ = 0;
  bool socket_ready_ = false;
  bool curl_ready_ = false;
  bool account_ready_ = false;
  bool ns_ready_ = false;
  bool pl_ready_ = false;
};

#endif

}  // namespace
}  // namespace savedata_sync::sw

int main() {
#ifdef __SWITCH__
  savedata_sync::sw::SwitchServicesGuard services_guard;
  savedata_sync::sw::SwitchLibrary library;

  savedata_sync::sw::AppEnvironment env;
  env.list_accounts = [&library, &services_guard]() {
    auto ready = services_guard.CheckAccountService();
    if (!ready.IsOk()) {
      return savedata_sync::sw::Result<std::vector<savedata_sync::sw::SwitchAccountInfo>>::Err(
          ready.Error());
    }
    return library.ListAccounts();
  };
  env.select_account = [&library, &services_guard]() {
    auto ready = services_guard.CheckAccountService();
    if (!ready.IsOk()) {
      return savedata_sync::sw::Result<savedata_sync::sw::SwitchAccountInfo>::Err(ready.Error());
    }
    return library.SelectDefaultAccount();
  };
  env.list_titles = [&library](const std::map<std::string, std::string>& aliases) {
    return library.ListInstalledTitles(aliases);
  };
  env.mount_save = [](std::uint64_t title_id, const std::array<std::uint64_t, 2>& uid) {
    return savedata_sync::sw::SaveMountGuard::MountSwitchSave(title_id, uid);
  };
  env.create_transport = [](const savedata_sync::sw::SwitchCloudConfig& cfg) {
    savedata_sync::sw::CurlTransportOptions opts;
    opts.ca_cert_path = cfg.ca_cert_path;
    return std::make_unique<savedata_sync::sw::CurlHttpTransport>(opts);
  };

  savedata_sync::sw::AppController controller(std::move(env));
  (void)controller.Initialize();

  savedata_sync::sw::SdlSwitchUi ui;
  (void)ui.Run(controller);
  return 0;
#else
  std::cout << "galgame-cloud-sync-switch: 请使用 devkitA64 + libnx 构建 .nro，"
               "或通过 `make -C apps/switch -f Makefile.host test` 运行宿主机测试。"
            << std::endl;
  return 0;
#endif
}
