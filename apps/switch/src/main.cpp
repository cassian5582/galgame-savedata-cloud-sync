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
    account_ready_ = R_SUCCEEDED(::accountInitialize(AccountServiceType_Application));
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

 private:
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
  env.list_accounts = [&library]() { return library.ListAccounts(); };
  env.select_account = [&library]() { return library.SelectDefaultAccount(); };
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
