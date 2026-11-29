import assert from 'node:assert/strict'
import test from 'node:test'
import {
  parseMacosHardwarePorts,
  parseMacosNetstatRoute,
  parseProcNetRoute,
} from '../src/backend/recommended-address.ts'

// 列顺序和编码来自 Linux 内核的 /proc/net/route：目标、网关、掩码是小端序十六进制，Flags 十六进制，Metric 十进制。
const PROC_NET_ROUTE = [
  'Iface\tDestination\tGateway \tFlags\tRefCnt\tUse\tMetric\tMask\t\tMTU\tWindow\tIRTT',
  'wlan0\t00000000\t0101A8C0\t0003\t0\t0\t600\t00000000\t0\t0\t0',
  'eth0\t00000000\t0102A8C0\t0003\t0\t0\t100\t00000000\t0\t0\t0',
  'eth0\t00000000\t0102A8C0\t0003\t0\t0\t300\t00000000\t0\t0\t0',
  'eth0\t0002A8C0\t00000000\t0001\t0\t0\t100\t00FFFFFF\t0\t0\t0',
  'docker0\t000011AC\t00000000\t0001\t0\t0\t0\t0000FFFF\t0\t0\t0',
  'tun0\t00000000\t00000000\t0000\t0\t0\t50\t00000000\t0\t0\t0',
].join('\n')

test('/proc/net/route 按网卡取默认路由和全部路由的最小 metric，跳过未启用的路由', () => {
  const { defaultRoutes, interfaceRoutes } = parseProcNetRoute(PROC_NET_ROUTE)
  assert.deepEqual(
    defaultRoutes,
    new Map([
      ['wlan0', 600],
      ['eth0', 100],
    ]),
  )
  assert.deepEqual(
    interfaceRoutes,
    new Map([
      ['wlan0', 600],
      ['eth0', 100],
      ['docker0', 0],
    ]),
  )
})

const MACOS_NETSTAT = [
  'Routing tables',
  '',
  'Internet:',
  'Destination        Gateway            Flags               Netif Expire',
  'default            192.168.1.1        UGScIg                en3',
  'default            10.0.0.1           UGScg                 en0',
  '10.0/16            link#11            UCS                   en0      !',
  '192.168.1/24       link#12            UC                    en3      !',
  '10.8.0.1           10.8.0.2           UH                    utun3',
  '192.168.50/24      link#20            UcI                   bridge0',
  '172.16.0/24        172.16.0.1         GSc                   en4',
  '',
  'Internet6:',
  'Destination                             Gateway                         Flags         Netif Expire',
  'default                                 fe80::1%en0                     UGcIg           en0',
].join('\n')

test('macOS netstat 路由解析让主默认路由优先于接口限定默认路由，并忽略非活动路由和 IPv6 段', () => {
  const { defaultRoutes, interfaceRoutes } = parseMacosNetstatRoute(MACOS_NETSTAT)
  assert.ok((defaultRoutes.get('en0') ?? Infinity) < (defaultRoutes.get('en3') ?? -1))
  assert.equal(defaultRoutes.has('utun3'), false)
  assert.equal(interfaceRoutes.has('utun3'), true)
  assert.equal(interfaceRoutes.has('en4'), false)
})

const MACOS_HARDWARE_PORTS = [
  'Hardware Port: Ethernet Adapter (en3)',
  'Device: en3',
  'Ethernet Address: b6:02:28:02:f7:fd',
  '',
  'Hardware Port: Thunderbolt Bridge',
  'Device: bridge0',
  'Ethernet Address: 36:bb:c1:e2:6c:40',
  '',
  'Hardware Port: Wi-Fi',
  'Device: en0',
  'Ethernet Address: a0:78:17:5c:7a:27',
  '',
  'VLAN Configurations',
  '===================',
].join('\n')

test('macOS hardware ports 只保留非网桥的物理网卡设备名', () => {
  assert.deepEqual(parseMacosHardwarePorts(MACOS_HARDWARE_PORTS), new Set(['en3', 'en0']))
})
