#!/usr/bin/env bash
# 自托管云同步服务端 Docker Compose 一键部署脚本。
#
# 用途：
#   在服务端仓库生成或更新 apps/cloud-server/.env，准备持久化数据目录，
#   通过 Docker Compose 构建并启动云同步服务，并轮询健康检查接口。
#
# 环境变量：
#   CLOUD_API_TOKEN          访问令牌；未设置且 .env 无有效值时自动生成 64 位十六进制随机串。
#   CLOUD_SERVER_NAME        服务端显示名称，默认 Galgame Cloud Sync。
#   CLOUD_BACKUP_KEEP_COUNT  每款游戏保留的云端历史备份份数，默认 10。
#   CLOUD_BIND_HOST          宿主机监听地址，默认 127.0.0.1。
#   CLOUD_HOST_PORT          宿主机映射端口，默认 8787。
#   CLOUD_HOST_DATA_DIR      宿主机持久化数据目录，默认 ./cloud-data。
#   CLOUD_HOST_CONVERTERS_DIR 宿主机 SaveBridge 转换工具目录，默认 ./savebridge。
#
# 输出与退出码：
#   stdout 输出中文部署进度、预览命令与连接摘要（不打印令牌原文）；
#   stderr 输出参数校验或运行错误说明。
#   0 表示成功；非 0 表示参数错误、缺少 Docker 环境、容器启动或健康检查失败。
#
# 副作用：
#   非 --dry-run 模式下会写入 .env（权限 0600）、创建数据目录并启动 Docker Compose 服务。

set -euo pipefail

readonly MIN_BACKUP_KEEP_COUNT=1
readonly MAX_BACKUP_KEEP_COUNT=4096
readonly MAX_SERVER_NAME_LENGTH=128
readonly MAX_TOKEN_LENGTH=512
readonly MAX_PORT=65535
readonly CONTAINER_NODE_UID=1000
readonly CONTAINER_NODE_GID=1000
readonly HEALTH_TIMEOUT_SECONDS=30
readonly TOKEN_PLACEHOLDER='<REPLACE_WITH_RANDOM_TOKEN>'

readonly DEFAULT_BIND_HOST='127.0.0.1'
readonly DEFAULT_HOST_PORT='8787'
readonly DEFAULT_SERVER_NAME='Galgame Cloud Sync'
readonly DEFAULT_BACKUP_KEEP_COUNT='10'
readonly DEFAULT_DATA_DIR='./cloud-data'
readonly DEFAULT_CONVERTERS_DIR='./savebridge'

readonly SCRIPT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
readonly COMPOSE_FILE="${SCRIPT_DIR}/docker-compose.yml"
readonly ENV_FILE="${SCRIPT_DIR}/.env"

# 记录当前创建的临时文件，供 EXIT 清理函数回收。
TMP_ENV_FILE=''

# 清理尚未原子替换的临时 .env 文件。
cleanup() {
  if [[ -n "$TMP_ENV_FILE" && -f "$TMP_ENV_FILE" ]]; then
    rm -f -- "$TMP_ENV_FILE"
  fi
}

trap cleanup EXIT

# 向 stderr 打印错误信息并终止脚本。
#
# Args:
#   $*: 错误提示文本。
die() {
  printf '错误：%s\n' "$*" >&2
  exit 1
}

# 打印命令行帮助信息。
print_usage() {
  cat <<'EOF'
用法：
  ./apps/cloud-server/deploy.sh [选项]

常用选项：
  -h, --help                显示本帮助信息并退出
      --dry-run             仅预览即将生成的配置与命令，不修改文件或启动容器
      --name <名称>         设置服务端名称（默认 Galgame Cloud Sync）
      --keep-count <份数>   设置每个游戏保留的云端历史备份份数（1-4096，默认 10）
      --bind-host <地址>    设置宿主机监听地址（默认 127.0.0.1）
      --port <端口>         设置宿主机映射端口（1-65535，默认 8787）
      --data-dir <目录>     设置宿主机数据目录（默认 ./cloud-data）
      --token <令牌>        显式指定访问令牌；省略时复用 .env 或自动生成随机令牌
      --rotate-token        即使 .env 已有令牌也重新生成新的随机令牌
      --no-build            跳过镜像构建，直接复用已有镜像启动
      --skip-health-check   容器启动后跳过 /api/v1/health 健康检查轮询

示例：
  # 使用默认回环监听与自动生成的随机令牌一键部署
  ./apps/cloud-server/deploy.sh

  # 预览实际写入与执行动作
  ./apps/cloud-server/deploy.sh --dry-run --port 9000 --name "我的云端存档库"
EOF
}

# 去除字符串首尾空白与 CR 字符。
#
# Args:
#   $1: 原始字符串。
# Outputs:
#   stdout 输出处理后的字符串。
trim_text() {
  local value="${1%$'\r'}"
  value="${value#"${value%%[![:space:]]*}"}"
  value="${value%"${value##*[![:space:]]}"}"
  printf '%s' "$value"
}

# 检查文本是否包含换行或回车。
#
# Args:
#   $1: 参数名（用于错误提示）。
#   $2: 待校验字符串。
assert_single_line() {
  local label="$1"
  local value="$2"
  case "$value" in
    *$'\n'* | *$'\r'*)
      die "${label} 不能包含换行符。"
      ;;
  esac
}

# 校验闭区间正整数，合法后正常返回，否则终止脚本。
#
# Args:
#   $1: 参数名。
#   $2: 待校验字符串。
#   $3: 最小值。
#   $4: 最大值。
validate_int_range() {
  local label="$1"
  local value="$2"
  local min_val="$3"
  local max_val="$4"
  if [[ ! "$value" =~ ^[0-9]+$ ]]; then
    die "${label} 必须是整数，当前值为：${value}"
  fi
  local num=$((10#$value))
  if (( num < min_val || num > max_val )); then
    die "${label} 必须位于 ${min_val} 到 ${max_val} 之间，当前值为：${value}"
  fi
}

# 校验访问令牌长度和字符约束。
#
# Args:
#   $1: 待校验令牌。
validate_token() {
  local token="$1"
  assert_single_line 'CLOUD_API_TOKEN' "$token"
  local trimmed
  trimmed="$(trim_text "$token")"
  if [[ -z "$trimmed" || "$trimmed" != "$token" ]]; then
    die 'CLOUD_API_TOKEN 不能为空且首尾不能包含空白字符。'
  fi
  if [[ "$token" == "$TOKEN_PLACEHOLDER" ]]; then
    die 'CLOUD_API_TOKEN 不能使用示例占位符。'
  fi
  if (( ${#token} > MAX_TOKEN_LENGTH )); then
    die "CLOUD_API_TOKEN 长度不能超过 ${MAX_TOKEN_LENGTH} 个字符。"
  fi
}

# 校验监听地址，不允许为空或包含空白字符。
#
# Args:
#   $1: 待校验监听地址。
validate_bind_host() {
  local bind_host="$1"
  assert_single_line 'CLOUD_BIND_HOST' "$bind_host"
  if [[ -z "$bind_host" || "$bind_host" =~ [[:space:]] ]]; then
    die 'CLOUD_BIND_HOST 不能为空或包含空白字符。'
  fi
}

# 校验服务器名称非空且不超过 MAX_SERVER_NAME_LENGTH。
#
# Args:
#   $1: 待校验服务器名称。
validate_server_name() {
  local server_name="$1"
  assert_single_line 'CLOUD_SERVER_NAME' "$server_name"
  local trimmed
  trimmed="$(trim_text "$server_name")"
  if [[ -z "$trimmed" ]]; then
    die 'CLOUD_SERVER_NAME 不能为空。'
  fi
  if (( ${#trimmed} > MAX_SERVER_NAME_LENGTH )); then
    die "CLOUD_SERVER_NAME 长度不能超过 ${MAX_SERVER_NAME_LENGTH} 个字符。"
  fi
}

# 校验宿主机数据或工具目录路径非空且不含换行。
#
# Args:
#   $1: 环境变量名称（用于错误提示）。
#   $2: 待校验目录路径。
validate_host_dir() {
  local label="$1"
  local dir_path="$2"
  assert_single_line "$label" "$dir_path"
  local trimmed
  trimmed="$(trim_text "$dir_path")"
  if [[ -z "$trimmed" ]]; then
    die "${label} 不能为空。"
  fi
}

# 去除 .env 中单个值外层成对的单引号或双引号。
#
# Args:
#   $1: 原始值字符串。
# Outputs:
#   stdout 输出去引号后的值。
unquote_env_value() {
  local val="$1"
  if (( ${#val} >= 2 )); then
    local first="${val:0:1}"
    local last="${val: -1}"
    if [[ ( "$first" == '"' && "$last" == '"' ) || ( "$first" == "'" && "$last" == "'" ) ]]; then
      printf '%s' "${val:1:${#val}-2}"
      return
    fi
  fi
  printf '%s' "$val"
}

# 安全读取现有 .env（不执行 source）中的配置键与额外自定义行。
#
# Args:
#   $1: .env 文件路径。
# Outputs:
#   设置调用方作用域变量：
#   existing_token, existing_name, existing_keep_count, existing_bind_host,
#   existing_host_port, existing_data_dir, existing_extra_lines。
read_existing_env() {
  local env_path="$1"
  if [[ ! -f "$env_path" ]]; then
    return
  fi

  local raw_line line key raw_val val
  while IFS= read -r raw_line || [[ -n "$raw_line" ]]; do
    line="${raw_line%$'\r'}"
    local stripped
    stripped="$(trim_text "$line")"
    if [[ -z "$stripped" || "${stripped:0:1}" == '#' ]]; then
      continue
    fi
    if [[ "$line" != *=* ]]; then
      continue
    fi
    key="$(trim_text "${line%%=*}")"
    raw_val="$(trim_text "${line#*=}")"
    val="$(unquote_env_value "$raw_val")"
    case "$key" in
      CLOUD_API_TOKEN)
        existing_token="$val"
        ;;
      CLOUD_SERVER_NAME)
        existing_name="$val"
        ;;
      CLOUD_BACKUP_KEEP_COUNT)
        existing_keep_count="$val"
        ;;
      CLOUD_BIND_HOST)
        existing_bind_host="$val"
        ;;
      CLOUD_HOST_PORT)
        existing_host_port="$val"
        ;;
      CLOUD_HOST_DATA_DIR)
        existing_data_dir="$val"
        ;;
      CLOUD_HOST_CONVERTERS_DIR)
        existing_converters_dir="$val"
        ;;
      *)
        if [[ "$key" =~ ^[A-Za-z_][A-Za-z0-9_]*$ ]]; then
          existing_extra_lines+=("${key}=${raw_val}")
        fi
        ;;
    esac
  done < "$env_path"
}

# 生成 64 位十六进制高强度随机访问令牌。
#
# Outputs:
#   stdout 输出生成的随机令牌；全部可用随机数工具缺失时报错退出。
generate_random_token() {
  if command -v openssl >/dev/null 2>&1; then
    openssl rand -hex 32
    return
  fi
  if command -v python3 >/dev/null 2>&1; then
    python3 -c 'import secrets; print(secrets.token_hex(32))'
    return
  fi
  if command -v node >/dev/null 2>&1; then
    node -e "process.stdout.write(require('node:crypto').randomBytes(32).toString('hex') + '\n')"
    return
  fi
  if [[ -r /dev/urandom ]]; then
    od -An -N32 -tx1 /dev/urandom | tr -d ' \n'
    printf '\n'
    return
  fi
  die '无法生成随机令牌：缺少 openssl、python3、node 或可读 /dev/urandom，请通过 --token 显式传入。'
}

# 按宿主机相对规则解析数据目录绝对路径。
#
# Args:
#   $1: 配置的 CLOUD_HOST_DATA_DIR（相对路径以 SCRIPT_DIR 为基准）。
# Outputs:
#   stdout 输出解析后的物理/规范路径。
resolve_host_data_dir() {
  local raw_dir="$1"
  local candidate
  if [[ "$raw_dir" == /* ]]; then
    candidate="$raw_dir"
  elif [[ "$raw_dir" == '.' ]]; then
    candidate="$SCRIPT_DIR"
  elif [[ "$raw_dir" == ./* ]]; then
    candidate="${SCRIPT_DIR}/${raw_dir#./}"
  else
    candidate="${SCRIPT_DIR}/${raw_dir}"
  fi
  # 如果目录尚不存在，保留规范拼接路径供首次创建。
  if [[ -d "$candidate" ]]; then
    (cd "$candidate" && pwd)
  else
    printf '%s' "$candidate"
  fi
}

# 以 0600 权限原子写入 .env 文件，不向标准输出打印敏感令牌。
#
# Args:
#   $1: 目标 .env 路径。
#   $2..$8: 7 项核心配置值。
#   $@ (剩余): 保留的额外自定义配置行。
write_env_atomic() {
  local env_path="$1"
  local token="$2"
  local server_name="$3"
  local keep_count="$4"
  local bind_host="$5"
  local host_port="$6"
  local data_dir="$7"
  local converters_dir="$8"
  shift 8

  TMP_ENV_FILE="$(mktemp "${SCRIPT_DIR}/.env.tmp.XXXXXX")"
  chmod 600 "$TMP_ENV_FILE"

  {
    printf '# 由 deploy.sh 自动生成并管理，请妥善保管访问令牌。\n'
    printf 'CLOUD_API_TOKEN=%s\n' "$token"
    printf 'CLOUD_SERVER_NAME=%s\n' "$server_name"
    printf 'CLOUD_BACKUP_KEEP_COUNT=%s\n' "$keep_count"
    printf 'CLOUD_BIND_HOST=%s\n' "$bind_host"
    printf 'CLOUD_HOST_PORT=%s\n' "$host_port"
    printf 'CLOUD_HOST_DATA_DIR=%s\n' "$data_dir"
    printf 'CLOUD_HOST_CONVERTERS_DIR=%s\n' "$converters_dir"
    if (( $# > 0 )); then
      printf '\n# 保留的自定义环境变量\n'
      local extra_line
      for extra_line in "$@"; do
        printf '%s\n' "$extra_line"
      done
    fi
  } > "$TMP_ENV_FILE"

  mv -f -- "$TMP_ENV_FILE" "$env_path"
  TMP_ENV_FILE=''
}

# 探测本机可用的 Docker Compose 命令形式。
#
# Sets:
#   COMPOSE_CMD 数组（例如 ('docker' 'compose') 或 ('docker-compose')）；
#   未检测到时设为空。
detect_compose_cmd() {
  COMPOSE_CMD=()
  if command -v docker >/dev/null 2>&1 && docker compose version >/dev/null 2>&1; then
    COMPOSE_CMD=('docker' 'compose')
    return
  fi
  if command -v docker-compose >/dev/null 2>&1; then
    COMPOSE_CMD=('docker-compose')
    return
  fi
}

# 在非 dry-run 模式下确认 Docker 服务正在运行。
verify_docker_ready() {
  if [[ -z "${COMPOSE_CMD+x}" ]]; then
    die '未检测到 docker compose 或 docker-compose，请先安装 Docker Compose v2。'
  fi
  if command -v docker >/dev/null 2>&1; then
    if ! docker info >/dev/null 2>&1; then
      die 'Docker 守护进程未运行或当前用户无访问权限。'
    fi
  fi
}

# 准备宿主机持久化目录，并在 root 下设置容器 node 用户属主。
#
# Args:
#   $1: 解析后的宿主机数据目录绝对路径。
prepare_data_dir() {
  local resolved_dir="$1"
  mkdir -p -- "$resolved_dir"

  local current_uid
  current_uid="$(id -u)"
  if (( current_uid == 0 )); then
    chown -R "${CONTAINER_NODE_UID}:${CONTAINER_NODE_GID}" -- "$resolved_dir"
  elif (( current_uid != CONTAINER_NODE_UID )); then
    printf '提示：当前用户 UID=%s（容器内 node 用户默认 UID=%s）。如容器启动报权限不足，请执行：\n' \
      "$current_uid" "$CONTAINER_NODE_UID"
    printf '  sudo chown -R %s:%s %q\n' "$CONTAINER_NODE_UID" "$CONTAINER_NODE_GID" "$resolved_dir"
  fi
}

# 轮询云服务端 /api/v1/health 直到就绪或超时。
#
# Args:
#   $1: 探测用主机地址。
#   $2: 宿主机端口。
wait_for_health() {
  local probe_host="$1"
  local host_port="$2"
  local health_url="http://${probe_host}:${host_port}/api/v1/health"

  local probe_tool=''
  if command -v curl >/dev/null 2>&1; then
    probe_tool='curl'
  elif command -v wget >/dev/null 2>&1; then
    probe_tool='wget'
  else
    printf '提示：宿主机缺少 curl 与 wget，已跳过健康检查轮询（可手动访问 %s）。\n' "$health_url"
    return 0
  fi

  printf '正在等待云同步服务端健康检查就绪（最长 %ss）：%s\n' \
    "$HEALTH_TIMEOUT_SECONDS" "$health_url"

  local elapsed=0
  while (( elapsed < HEALTH_TIMEOUT_SECONDS )); do
    if [[ "$probe_tool" == 'curl' ]]; then
      if curl -fsS --max-time 2 "$health_url" >/dev/null 2>&1; then
        printf '健康检查通过：%s\n' "$health_url"
        return 0
      fi
    else
      if wget -qO- --timeout=2 "$health_url" >/dev/null 2>&1; then
        printf '健康检查通过：%s\n' "$health_url"
        return 0
      fi
    fi
    sleep 1
    elapsed=$((elapsed + 1))
  done

  printf '错误：等待 %ss 后健康检查仍未通过：%s\n' "$HEALTH_TIMEOUT_SECONDS" "$health_url" >&2
  printf '请查看容器日志排查：\n  %s -f %q --env-file %q logs --tail 50\n' \
    "${COMPOSE_CMD[*]}" "$COMPOSE_FILE" "$ENV_FILE" >&2
  exit 1
}

# 主入口：解析参数、合并配置、预览或执行一键部署。
main() {
  local is_dry_run=0
  local is_rotate_token=0
  local is_no_build=0
  local is_skip_health=0

  local arg_token=''
  local is_token_from_cli=0
  local arg_name=''
  local arg_keep_count=''
  local arg_bind_host=''
  local arg_host_port=''
  local arg_data_dir=''

  while (( $# > 0 )); do
    case "$1" in
      -h | --help)
        print_usage
        exit 0
        ;;
      --dry-run)
        is_dry_run=1
        shift
        ;;
      --rotate-token)
        is_rotate_token=1
        shift
        ;;
      --no-build)
        is_no_build=1
        shift
        ;;
      --skip-health-check)
        is_skip_health=1
        shift
        ;;
      --name)
        (( $# >= 2 )) || die '--name 需要传入参数值。'
        arg_name="$2"
        shift 2
        ;;
      --keep-count)
        (( $# >= 2 )) || die '--keep-count 需要传入整数值。'
        arg_keep_count="$2"
        shift 2
        ;;
      --bind-host)
        (( $# >= 2 )) || die '--bind-host 需要传入监听地址。'
        arg_bind_host="$2"
        shift 2
        ;;
      --port)
        (( $# >= 2 )) || die '--port 需要传入端口号。'
        arg_host_port="$2"
        shift 2
        ;;
      --data-dir)
        (( $# >= 2 )) || die '--data-dir 需要传入目录路径。'
        arg_data_dir="$2"
        shift 2
        ;;
      --token)
        (( $# >= 2 )) || die '--token 需要传入访问令牌。'
        arg_token="$2"
        is_token_from_cli=1
        shift 2
        ;;
      *)
        die "未知选项：$1（运行 --help 查看可用参数）"
        ;;
    esac
  done

  if [[ ! -f "$COMPOSE_FILE" ]]; then
    die "缺少编排文件：${COMPOSE_FILE}"
  fi

  local existing_token=''
  local existing_name=''
  local existing_keep_count=''
  local existing_bind_host=''
  local existing_host_port=''
  local existing_data_dir=''
  local existing_converters_dir=''
  local existing_extra_lines=()

  read_existing_env "$ENV_FILE"

  local final_name="${arg_name:-${CLOUD_SERVER_NAME:-${existing_name:-$DEFAULT_SERVER_NAME}}}"
  final_name="$(trim_text "$final_name")"
  validate_server_name "$final_name"

  local final_keep_count="${arg_keep_count:-${CLOUD_BACKUP_KEEP_COUNT:-${existing_keep_count:-$DEFAULT_BACKUP_KEEP_COUNT}}}"
  final_keep_count="$(trim_text "$final_keep_count")"
  validate_int_range 'CLOUD_BACKUP_KEEP_COUNT' "$final_keep_count" "$MIN_BACKUP_KEEP_COUNT" "$MAX_BACKUP_KEEP_COUNT"

  local final_bind_host="${arg_bind_host:-${CLOUD_BIND_HOST:-${existing_bind_host:-$DEFAULT_BIND_HOST}}}"
  final_bind_host="$(trim_text "$final_bind_host")"
  validate_bind_host "$final_bind_host"

  local final_host_port="${arg_host_port:-${CLOUD_HOST_PORT:-${existing_host_port:-$DEFAULT_HOST_PORT}}}"
  final_host_port="$(trim_text "$final_host_port")"
  validate_int_range 'CLOUD_HOST_PORT' "$final_host_port" 1 "$MAX_PORT"

  local final_data_dir="${arg_data_dir:-${CLOUD_HOST_DATA_DIR:-${existing_data_dir:-$DEFAULT_DATA_DIR}}}"
  final_data_dir="$(trim_text "$final_data_dir")"
  validate_host_dir 'CLOUD_HOST_DATA_DIR' "$final_data_dir"

  local final_converters_dir="${CLOUD_HOST_CONVERTERS_DIR:-${existing_converters_dir:-$DEFAULT_CONVERTERS_DIR}}"
  final_converters_dir="$(trim_text "$final_converters_dir")"
  validate_host_dir 'CLOUD_HOST_CONVERTERS_DIR' "$final_converters_dir"

  local resolved_data_dir
  resolved_data_dir="$(resolve_host_data_dir "$final_data_dir")"
  local resolved_converters_dir
  resolved_converters_dir="$(resolve_host_data_dir "$final_converters_dir")"

  local token_source=''
  local final_token=''
  if (( is_token_from_cli == 1 )); then
    validate_token "$arg_token"
    final_token="$arg_token"
    token_source='命令行 --token 参数'
  elif (( is_rotate_token == 1 )); then
    token_source='重新生成随机令牌（--rotate-token）'
  elif [[ -n "${CLOUD_API_TOKEN:-}" && "${CLOUD_API_TOKEN}" != "$TOKEN_PLACEHOLDER" ]]; then
    validate_token "$CLOUD_API_TOKEN"
    final_token="$CLOUD_API_TOKEN"
    token_source='当前进程环境变量 CLOUD_API_TOKEN'
  elif [[ -n "$existing_token" && "$existing_token" != "$TOKEN_PLACEHOLDER" ]]; then
    validate_token "$existing_token"
    final_token="$existing_token"
    token_source='复用既有 .env 访问令牌'
  else
    token_source='自动生成 64 位十六进制随机令牌'
  fi

  detect_compose_cmd
  local is_docker_missing=0
  if [[ -z "${COMPOSE_CMD+x}" ]]; then
    is_docker_missing=1
  fi

  local up_args=(-f "$COMPOSE_FILE" --env-file "$ENV_FILE" up -d)
  if (( is_no_build == 0 )); then
    up_args+=(--build)
  fi

  if (( is_dry_run == 1 )); then
    local preview_compose=('docker' 'compose')
    if (( is_docker_missing == 0 )); then
      preview_compose=("${COMPOSE_CMD[@]}")
    fi
    printf '[dry-run] 仅预览操作，未修改任何文件或启动容器。\n'
    if (( is_docker_missing == 1 )); then
      printf '[dry-run] 提示：当前机器未检测到 docker compose，下方以 docker compose 展示计划命令。\n'
    fi
    printf '计划写入配置：%s（权限 0600）\n' "$ENV_FILE"
    printf '  CLOUD_API_TOKEN=%s\n' "$token_source"
    printf '  CLOUD_SERVER_NAME=%s\n' "$final_name"
    printf '  CLOUD_BACKUP_KEEP_COUNT=%s\n' "$final_keep_count"
    printf '  CLOUD_BIND_HOST=%s\n' "$final_bind_host"
    printf '  CLOUD_HOST_PORT=%s\n' "$final_host_port"
    printf '  CLOUD_HOST_DATA_DIR=%s\n' "$final_data_dir"
    printf '  CLOUD_HOST_CONVERTERS_DIR=%s\n' "$final_converters_dir"
    printf '计划准备数据目录：%s\n' "$resolved_data_dir"
    printf '计划准备转换工具目录：%s\n' "$resolved_converters_dir"
    printf '计划执行命令：'
    printf '%q ' "${preview_compose[@]}" "${up_args[@]}"
    printf '\n'
    exit 0
  fi

  verify_docker_ready

  if [[ -z "$final_token" ]]; then
    final_token="$(generate_random_token)"
    validate_token "$final_token"
  fi

  if [[ -n "${existing_extra_lines+x}" ]]; then
    write_env_atomic \
      "$ENV_FILE" \
      "$final_token" \
      "$final_name" \
      "$final_keep_count" \
      "$final_bind_host" \
      "$final_host_port" \
      "$final_data_dir" \
      "$final_converters_dir" \
      "${existing_extra_lines[@]}"
  else
    write_env_atomic \
      "$ENV_FILE" \
      "$final_token" \
      "$final_name" \
      "$final_keep_count" \
      "$final_bind_host" \
      "$final_host_port" \
      "$final_data_dir" \
      "$final_converters_dir"
  fi

  prepare_data_dir "$resolved_data_dir"
  prepare_data_dir "$resolved_converters_dir"

  printf '正在启动云同步服务端容器...\n'
  "${COMPOSE_CMD[@]}" "${up_args[@]}"

  local probe_host="$final_bind_host"
  if [[ "$probe_host" == '0.0.0.0' || "$probe_host" == '::' || "$probe_host" == '[::]' ]]; then
    probe_host='127.0.0.1'
  fi

  if (( is_skip_health == 0 )); then
    wait_for_health "$probe_host" "$final_host_port"
  fi

  printf '\n部署完成：\n'
  printf '  本机监听地址：http://%s:%s\n' "$final_bind_host" "$final_host_port"
  printf '  数据目录：%s\n' "$resolved_data_dir"
  printf '  配置文件：%s（令牌来源：%s）\n' "$ENV_FILE" "$token_source"
  printf '  查看访问令牌：grep '\''^CLOUD_API_TOKEN='\'' %q\n' "$ENV_FILE"
  printf '  公网使用提示：请在前端配置 Caddy、Nginx 或 Traefik 提供 HTTPS 反向代理。\n'
  printf '  常用运维命令：\n'
  printf '    查看日志：%s -f %q --env-file %q logs -f\n' "${COMPOSE_CMD[*]}" "$COMPOSE_FILE" "$ENV_FILE"
  printf '    重启服务：%s -f %q --env-file %q restart\n' "${COMPOSE_CMD[*]}" "$COMPOSE_FILE" "$ENV_FILE"
  printf '    停止服务：%s -f %q --env-file %q down\n' "${COMPOSE_CMD[*]}" "$COMPOSE_FILE" "$ENV_FILE"
}

main "$@"
