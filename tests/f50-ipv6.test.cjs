// Runs the actual defaults script against an isolated UCI substitute.
// No router, network services, Docker or firmware build are started.
// Run: node --test tests/f50-ipv6.test.cjs (POSIX shell or Git Bash required).
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { spawnSync } = require('node:child_process');

if (process.argv[2] === '--uci') {
  const file = process.env.F50_TEST_STATE;
  const state = JSON.parse(fs.readFileSync(file, 'utf8'));
  const args = process.argv.slice(3).filter(arg => arg !== '-q');
  const values = state.values;
  const resolve = key => key.replace(/^(\w+)\.@(\w+)\[(\d+)\]/, (_, pkg, type, index) => {
    const sections = Object.keys(values).filter(k => k.startsWith(`${pkg}.`) &&
      k.split('.').length === 2 && values[k] === type);
    return sections[Number(index)] || `${pkg}.__missing`;
  });
  const run = (command, arg) => {
    (state.commands ||= []).push(`${command} ${arg}`);
    const equals = arg?.indexOf('=') ?? -1;
    const key = resolve(equals < 0 ? arg : arg.slice(0, equals));
    let value = equals < 0 ? undefined : arg.slice(equals + 1);
    if (value?.startsWith("'") && value.endsWith("'")) value = value.slice(1, -1);
    const normalized = value === undefined ? arg : `${key}=${value}`;
    if (state.fail === `${command} ${normalized}`) return 1;
    if (command === 'get') {
      if (!(key in values)) return 1;
      process.stdout.write(`${Array.isArray(values[key]) ? values[key].join(' ') : values[key]}\n`);
    } else if (command === 'show') {
      for (const [k, v] of Object.entries(values)) {
        if (k.startsWith(`${arg}.`)) process.stdout.write(`${k}='${[].concat(v).join("' '")}'\n`);
      }
    } else if (command === 'set') {
      values[key] = value;
      state.writes++;
    } else if (command === 'add_list') {
      values[key] = key in values ? [].concat(values[key], value) : [value];
      state.writes++;
    } else if (command === 'delete') {
      if (!(key in values)) return 1;
      for (const name of Object.keys(values)) {
        if (name === key || name.startsWith(`${key}.`)) delete values[name];
      }
      state.writes++;
    } else if (command === 'commit') {
      state.commits.push(arg);
    } else {
      throw new Error(`Unexpected UCI command: ${command}`);
    }
    return 0;
  };
  let status = 0;
  if (args[0] === 'batch') {
    for (const line of fs.readFileSync(0, 'utf8').trim().split(/\r?\n/)) {
      const match = line.trim().match(/^(\w+)\s+(.+)$/);
      status |= run(match[1], match[2]);
    }
  } else {
    status = run(args[0], args[1]);
  }
  fs.writeFileSync(file, JSON.stringify(state));
  process.exit(status);
}

const test = require('node:test');
const assert = require('node:assert/strict');
const script = path.resolve(__dirname, '../files/etc/uci-defaults/99_f50_ipv6');
const lanScript = path.resolve(__dirname, '../files/etc/uci-defaults/99_lan_ipv6');
const shell = process.env.F50_TEST_SHELL ||
  (process.platform === 'win32' ? 'C:/Program Files/Git/bin/bash.exe' : 'sh');
const bootstrap = `
uci() { "$F50_TEST_NODE" "$F50_TEST_FILE" --uci "$@"; }
logger() { :; }
hexdump() {
  [ "$F50_TEST_HEX" != fail ] || return 1
  printf '%s' "$F50_TEST_HEX"
}
. "$F50_TEST_SCRIPT"
`;
const base = () => ({
  'network.lan': 'interface',
  'network.lan.device': 'br-lan',
  'network.lan.ipaddr': '192.168.6.1',
  'network.wan': 'interface',
  'network.wan.device': 'eth0',
  'network.globals': 'globals',
  'network.globals.ula_prefix': 'fd12:3456:789a::/48',
  'dhcp.lan': 'dhcp',
  'dhcp.lan.start': '100',
  'firewall.lan': 'zone',
  'firewall.lan.name': 'lan',
  'firewall.lan.network': ['lan'],
  'firewall.wan': 'zone',
  'firewall.wan.name': 'wan',
  'firewall.wan.network': ['wan', 'wan6'],
  'firewall.wan.input': 'REJECT',
  'firewall.wan.masq': '1',
  'firewall.forward': 'forwarding',
  'firewall.forward.src': 'lan',
  'firewall.forward.dest': 'wan',
});

function fixture(values = base(), fail) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'f50-ipv6-test-'));
  const file = path.join(dir, 'uci.json');
  fs.writeFileSync(file, JSON.stringify({ values, writes: 0, commits: [], fail }));
  return {
    run(hex = 'aabbccddee', scriptFile = script) {
      const result = spawnSync(shell, ['-c', bootstrap], {
        encoding: 'utf8',
        env: { ...process.env, F50_TEST_NODE: process.execPath.replaceAll('\\', '/'),
          F50_TEST_FILE: __filename.replaceAll('\\', '/'), F50_TEST_STATE: file,
          F50_TEST_SCRIPT: scriptFile.replaceAll('\\', '/'), F50_TEST_HEX: hex },
      });
      assert.ifError(result.error);
      assert.equal(result.stderr, '', 'Script must not emit shell/UCI errors');
      return { status: result.status, ...JSON.parse(fs.readFileSync(file, 'utf8')) };
    },
    update(fn) {
      const state = JSON.parse(fs.readFileSync(file, 'utf8'));
      fn(state.values);
      fs.writeFileSync(file, JSON.stringify(state));
    },
    dir,
    close() { fs.rmSync(dir, { recursive: true, force: true }); },
  };
}


const subset = (values, prefix) => Object.fromEntries(
  Object.entries(values).filter(([key]) => key === prefix || key.startsWith(`${prefix}.`)));
function unchangedFirewall(initial, result) {
  assert.deepEqual(subset(result.values, 'firewall'), subset(initial, 'firewall'));
  assert.ok(!result.commands.some(c => /^(set|delete|add_list|commit) firewall(?:[.= ]|$)/.test(c)),
    'No firewall writes or commits, including membership and existing NAT66');
}
function migratedFirewall(initial, result) {
  const expected = { ...initial };
  for (const key of Object.keys(expected)) {
    if (key === 'firewall.f50_nat6' || key.startsWith('firewall.f50_nat6.')) delete expected[key];
  }
  assert.deepEqual(subset(result.values, 'firewall'), subset(expected, 'firewall'));
  const writes = result.commands.filter(c => /^(set|delete|add_list|commit) firewall(?:[.= ]|$)/.test(c));
  assert.ok(writes.every(c => c === 'delete firewall.f50_nat6' || c === 'commit firewall'));
}
function checkLan(result) {
  assert.equal(result.status, 0);
  assert.equal(result.values['network.lan.ip6assign'], '64');
  assert.match(result.values['network.lan.ip6hint'], /^[0-9a-f]+$/i);
  assert.equal(result.values['network.lan.ip6class'], 'local');
  assert.equal(result.values['dhcp.lan.ra'], 'server');
  assert.equal(result.values['dhcp.lan.ra_slaac'], '1');
  assert.equal(result.values['dhcp.lan.ra_default'], '0');
  assert.equal(result.values['dhcp.lan.ra_lifetime'], '0');
  assert.equal(result.values['dhcp.lan.prefix_filter'], result.values['network.globals.ula_prefix']);
  assert.equal(result.values['dhcp.lan.ra_dns'], '0');
  assert.deepEqual(result.values['dhcp.lan.ra_flags'], ['none']);
  for (const option of ['dhcpv6', 'ndp']) {
    assert.equal(result.values[`dhcp.lan.${option}`], 'disabled');
  }
  assert.equal(result.values['network.lan.lan_ipv6_defaults'], 'ula-only-v2');
  assert.equal(result.values['firewall.f50_nat6'], undefined);
}

test('fresh image keeps router USB IPv6, advertises only ULA without a default router', () => {
  const initial = { ...base(), 'network.lan.ip6assign': '60',
    'dhcp.lan.ra': 'server', 'dhcp.lan.dhcpv6': 'server' };
  const f = fixture(initial);
  try {
    const usb = f.run();
    assert.equal(usb.status, 0);
    assert.equal(usb.values['network.USB.proto'], 'dhcp');
    assert.equal(usb.values['network.USB.device'], 'eth2');
    assert.equal(usb.values['network.USB6.proto'], 'dhcpv6');
    assert.equal(usb.values['network.USB6.reqaddress'], 'try');
    assert.equal(usb.values['network.USB6.reqprefix'], 'no');
    assert.equal(usb.values['network.USB6.delegate'], '0');
    assert.equal(usb.values['network.USB6.f50_ipv6_defaults'], 'router-uplink-v3');
    const result = f.run('unused', lanScript);
    checkLan(result);
    assert.equal(result.values['network.lan.ipaddr'], initial['network.lan.ipaddr']);
    assert.equal(result.values['dhcp.lan.start'], '100');
    assert.equal(result.values['network.globals.ula_prefix'], initial['network.globals.ula_prefix']);
    unchangedFirewall(initial, result);
  } finally { f.close(); }
});

for (const marker of ['nat6-v1', 'pd-usb-v2', 'router-uplink-v3']) {
  test(`upgrade from ${marker} applies ULA policy, preserves uplinks and removes only F50 NAT66`, () => {
    const initial = { ...base(),
      'network.USB': 'interface', 'network.USB.proto': 'static', 'network.USB.ipaddr': '192.168.0.5',
      'network.USB6': 'interface', 'network.USB6.f50_ipv6_defaults': marker,
      'network.USB6.proto': 'dhcpv6', 'network.USB6.reqprefix': 'no', 'network.USB6.metric': '700',
      'network.wan.ipv6': 'auto',
      'network.wan6': 'interface', 'network.wan6.proto': 'dhcpv6', 'network.wan6.reqprefix': 'auto',
      'network.lan.ip6assign': '64', 'network.lan.ip6hint': 'a', 'network.lan.ip6class': ['local'],
      'dhcp.lan.ra': 'server', 'dhcp.lan.dhcpv6': 'relay', 'dhcp.lan.ndp': 'relay',
      'dhcp.lan.master': '1', 'dhcp.lan.ndproxy_routing': '1', 'dhcp.lan.ra_slaac': '1',
      'dhcp.lan.ra_default': '1', 'dhcp.lan.ra_flags': ['none'],
      'firewall.f50_nat6': 'nat', 'firewall.f50_nat6.device': 'eth2',
      'firewall.f50_nat6.src_ip': 'fd12:3456:789a::/48',
      'firewall.f50_ipv6_forward': 'forwarding', 'firewall.f50_ipv6_forward.family': 'ipv6',
      'nikki.mixin.ipv6': '1', 'homeproxy.config.ipv6_support': '1',
      'tailscale.settings.port': '41641',
    };
    const f = fixture(initial);
    try {
      assert.equal(f.run().status, 0);
      const result = f.run('unused', lanScript);
      checkLan(result);
      for (const prefix of ['network.wan', 'network.wan6', 'network.USB',
        'nikki', 'homeproxy', 'tailscale']) {
        assert.deepEqual(subset(result.values, prefix), subset(initial, prefix));
      }
      assert.equal(result.values['network.USB6.metric'], '700');
      assert.equal(result.values['network.USB6.reqprefix'], 'no');
      for (const option of ['master', 'ndproxy_routing']) {
        assert.equal(result.values[`dhcp.lan.${option}`], undefined);
      }
      migratedFirewall(initial, result);
    } finally { f.close(); }
  });
}

test('LAN policy works without USB defaults and without a WAN firewall zone', () => {
  const initial = { ...base(), 'network.lan.ip6assign': '64' };
  delete initial['firewall.wan'];
  const f = fixture(initial);
  try {
    const result = f.run('unused', lanScript);
    checkLan(result);
    assert.equal(result.values['network.USB6'], undefined);
    unchangedFirewall(initial, result);
  } finally { f.close(); }
});

for (const location of ['network.wan.device', 'network.lan.device', 'network.bridge.ports']) {
  test(`USB board-port guard does not prevent LAN policy (${location})`, () => {
    const initial = { ...base(), 'network.lan.ip6assign': '64' };
    initial[location] = location.endsWith('ports') ? ['eth1', 'eth2'] : 'eth2';
    const f = fixture(initial);
    try {
      const usb = f.run();
      assert.equal(usb.status, 0);
      assert.equal(usb.writes, 0);
      const result = f.run('unused', lanScript);
      checkLan(result);
      assert.equal(result.values['network.USB6'], undefined);
      unchangedFirewall(initial, result);
    } finally { f.close(); }
  });
}

test('successful migration runs once; subsequent upgrades preserve manual edits', () => {
  const f = fixture();
  try {
    assert.equal(f.run().status, 0);
    const first = f.run('unused', lanScript);
    checkLan(first);
    f.update(v => { v['dhcp.lan.ra'] = 'disabled'; v['network.USB6.metric'] = '900'; });
    const usb = f.run();
    const again = f.run('unused', lanScript);
    assert.equal(usb.status, 0);
    assert.equal(again.status, 0);
    assert.equal(again.writes, first.writes);
    assert.deepEqual(again.commits, first.commits);
    assert.equal(again.values['dhcp.lan.ra'], 'disabled');
    assert.equal(again.values['network.USB6.metric'], '900');
  } finally { f.close(); }
});

for (const fail of ['set network.lan.ip6assign=64', 'set dhcp.lan.ra=server', 'commit dhcp', 'commit network']) {
  test(`failed LAN migration stays retryable (${fail})`, () => {
    const f = fixture({ ...base(), 'network.lan.ip6assign': '64' }, fail);
    try {
      const result = f.run('unused', lanScript);
      assert.equal(result.status, 1);
      assert.equal(result.values['network.lan.lan_ipv6_defaults'], undefined);
      unchangedFirewall(base(), result);
    } finally { f.close(); }
  });
}

for (const marker of [undefined, 'nat6-v1', 'pd-usb-v2']) {
  test(`failed USB network commit restores ${marker ?? 'missing'} marker`, () => {
    const initial = base();
    if (marker) {
      initial['network.USB6'] = 'interface';
      initial['network.USB6.f50_ipv6_defaults'] = marker;
    }
    const f = fixture(initial, 'commit network');
    try {
      const result = f.run();
      assert.equal(result.status, 1);
      assert.equal(result.values['network.USB6.f50_ipv6_defaults'], marker);
      unchangedFirewall(initial, result);
    } finally { f.close(); }
  });
}

test('build-time interface substitutions preserve custom existing uplink options', () => {
  const f = fixture({ ...base(), 'network.mobile6': 'interface',
    'network.mobile6.proto': 'dhcpv6', 'network.mobile6.device': 'usb0', 'network.mobile6.metric': '800' });
  try {
    const alternate = path.join(f.dir, 'defaults.sh');
    fs.writeFileSync(alternate, fs.readFileSync(script, 'utf8')
      .replace('USB_DEVICE="eth2"', 'USB_DEVICE="usb0"')
      .replace('USB_IPV4_IFACE="USB"', 'USB_IPV4_IFACE="mobile"')
      .replace('USB_IPV6_IFACE="USB6"', 'USB_IPV6_IFACE="mobile6"'));
    const result = f.run('unused', alternate);
    assert.equal(result.status, 0);
    assert.equal(result.values['network.mobile.device'], 'usb0');
    assert.equal(result.values['network.mobile6.metric'], '800');
    assert.equal(result.values['network.mobile6.device'], 'usb0');
    assert.equal(result.values['network.mobile6.f50_ipv6_defaults'], 'router-uplink-v3');
    unchangedFirewall(base(), result);
  } finally { f.close(); }
});

test('missing LAN is a no-op and missing DHCP LAN is initialized without touching other networks', () => {
  const initial = base(); delete initial['network.lan'];
  const f = fixture(initial);
  try {
    const result = f.run('unused', lanScript);
    assert.equal(result.status, 0);
    assert.equal(result.writes, 0);
  } finally { f.close(); }
  const g = fixture({ 'network.lan': 'interface', 'dhcp.guest': 'dhcp', 'dhcp.guest.ra': 'server' });
  try {
    const result = g.run('aabbccddee', lanScript);
    checkLan(result);
    assert.equal(result.values['dhcp.lan.interface'], 'lan');
    assert.equal(result.values['dhcp.guest.ra'], 'server');
  } finally { g.close(); }
});

test('overlay sync keeps LAN policy when USB defaults are disabled and strips stale USB script', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'ipv6-overlay-test-'));
  try {
    const root = path.resolve(__dirname, '..');
    const destination = path.join(dir, 'source/files/etc/uci-defaults');
    fs.mkdirSync(destination, { recursive: true });
    fs.writeFileSync(path.join(destination, '99_f50_ipv6'), 'old script');
    const result = spawnSync('bash', ['-c', 'source "$IPV6_TEST_COMMON"; sync_rootfs_overlay'], {
      encoding: 'utf8', env: { ...process.env, ENV_FILE: path.join(dir, 'no-env'),
        IPV6_TEST_COMMON: path.join(root, 'scripts/common.sh'),
        WORKSPACE: dir, SOURCE_DIR: path.join(dir, 'source'), ROOTFS_FILES_DIR: path.join(root, 'files'),
        USB_IPV6_ENABLE: '0', NIKKI_OPKG_REPO: 'https://nikkinikki.pages.dev', LAN_IPADDR: '192.168.6.1' },
    });
    assert.ifError(result.error);
    assert.equal(result.status, 0, result.stderr);
    assert.ok(!fs.existsSync(path.join(destination, '99_f50_ipv6')));
    assert.equal(fs.readFileSync(path.join(destination, '99_lan_ipv6'), 'utf8'),
      fs.readFileSync(lanScript, 'utf8'));
    assert.ok(fs.statSync(path.join(destination, '99_lan_ipv6')).mode & 0o111);
  } finally { fs.rmSync(dir, { recursive: true, force: true }); }
});

for (const initialPrefix of [undefined, 'auto', 'fd00::/48', 'fd12:3456:789a::/48']) {
  test(`ULA prefix ${initialPrefix ?? 'missing'} is generated once or preserved`, () => {
    const initial = base();
    if (initialPrefix === undefined) {
      delete initial['network.globals'];
      delete initial['network.globals.ula_prefix'];
    } else initial['network.globals.ula_prefix'] = initialPrefix;
    const f = fixture(initial);
    try {
      const result = f.run('1122334455', lanScript);
      checkLan(result);
      const prefix = initialPrefix && initialPrefix !== 'auto' ? initialPrefix : 'fd11:2233:4455::/48';
      assert.equal(result.values['network.globals.ula_prefix'], prefix);
      const again = f.run('aabbccddee', lanScript);
      assert.equal(again.status, 0);
      assert.equal(again.values['network.globals.ula_prefix'], prefix);
      assert.equal(again.writes, result.writes);
    } finally { f.close(); }
  });
}

test('random failure or public global prefix fails before any writes', () => {
  for (const prefix of ['auto', '240e:1234:5678::/48']) {
    const f = fixture({ ...base(), 'network.globals.ula_prefix': prefix });
    try {
      const result = f.run('fail', lanScript);
      assert.equal(result.status, 1);
      assert.equal(result.writes, 0);
    } finally { f.close(); }
  }
});

for (const failure of ['delete firewall.f50_nat6', 'commit firewall']) {
  test(`NAT66 cleanup failure does not mark the LAN migration complete (${failure})`, () => {
    const initial = { ...base(), 'network.lan.lan_ipv6_defaults': 'router-only-v1',
      'firewall.f50_nat6': 'nat', 'firewall.f50_nat6.family': 'ipv6',
      'firewall.f50_nat6.target': 'MASQUERADE' };
    const f = fixture(initial, failure);
    try {
      const result = f.run('unused', lanScript);
      assert.equal(result.status, 1);
      assert.equal(result.values['network.lan.lan_ipv6_defaults'], 'router-only-v1');
    } finally { f.close(); }
  });
}

test('previous router-only policy migrates to ULA even when USB migration is already done', () => {
  const initial = { ...base(), 'network.lan.lan_ipv6_defaults': 'router-only-v1',
    'dhcp.lan.ra': 'disabled', 'network.USB6': 'interface',
    'network.USB6.f50_ipv6_defaults': 'router-uplink-v3' };
  const f = fixture(initial);
  try {
    const result = f.run('unused', lanScript);
    checkLan(result);
    unchangedFirewall(initial, result);
  } finally { f.close(); }
});
